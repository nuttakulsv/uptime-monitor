import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { lockAdminChanges, object, requireActor, requireDatabase } from './auth';
import { getPool, transaction } from './postgres';
import { StoreError, type ClientScope } from './store-contract';
import { encryptChannelConfig, notificationKeyConfigured, validateChannelConfig } from './notification-security';
import type { AlertChannel, AlertClaim, AlertDelivery, AlertEventType, AlertMessage, AlertOutcome, AlertProvider, ChannelConfig } from './notification-types';
import type { NotificationEvent } from './types';

type DatabaseDates<T> = {
  [K in keyof T]: K extends `${string}At` ? Date | (null extends T[K] ? null : never) : T[K]
};
type ChannelSnapshot = DatabaseDates<AlertChannel> & { revision: string };
type ChannelRow = ChannelSnapshot & { encryptedConfig: string };
type DeliveryRow = DatabaseDates<AlertDelivery>;

const channelColumns = `c.id, c.client_id AS "clientId", cl.name AS "clientName",
  c.name, c.provider, c.enabled, c.on_down AS "onDown", c.on_recovered AS "onRecovered",
  c.created_at AS "createdAt", c.updated_at AS "updatedAt"`;
const channelPrivateColumns = channelColumns + ', c.revision, c.encrypted_config AS "encryptedConfig"';
const deliveryColumns = `id, client_id AS "clientId", client_name AS "clientName",
  channel_id AS "channelId", channel_name AS "channelName", provider, event_type AS "eventType",
  payload->>'monitorName' AS "monitorName", status, attempts, next_attempt_at AS "nextAttemptAt",
  created_at AS "createdAt", last_attempt_at AS "lastAttemptAt", finished_at AS "finishedAt",
  http_status AS "httpStatus", error`;

function publicChannel(row: DatabaseDates<AlertChannel>): AlertChannel {
  // Explicit projection keeps private columns out of every response.
  return {
    id: row.id, clientId: row.clientId, clientName: row.clientName, name: row.name,
    provider: row.provider, enabled: row.enabled, onDown: row.onDown, onRecovered: row.onRecovered,
    createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString(),
  };
}

function publicDelivery(row: DeliveryRow): AlertDelivery {
  return {
    ...row, createdAt: row.createdAt.toISOString(),
    nextAttemptAt: row.nextAttemptAt?.toISOString() ?? null,
    lastAttemptAt: row.lastAttemptAt?.toISOString() ?? null,
    finishedAt: row.finishedAt?.toISOString() ?? null,
  };
}

async function verifyAlertFilters(scope: ClientScope, clientId: string | null, channelId: string | null = null) {
  const db = requireDatabase();
  if (clientId !== null) {
    const { rowCount } = await db.query('SELECT id FROM clients WHERE id=$1 AND ($2::text[] IS NULL OR id=ANY($2))', [clientId, scope]);
    if (!rowCount) throw new StoreError('Client not found.', 404);
  }
  if (channelId !== null) {
    const { rowCount } = await db.query(`SELECT id FROM notification_channels WHERE id=$1
      AND ($2::text[] IS NULL OR client_id=ANY($2)) AND ($3::text IS NULL OR client_id=$3)`, [channelId, scope, clientId]);
    if (!rowCount) throw new StoreError('Notification channel not found.', 404);
  }
}

export async function listAlertChannels(scope: ClientScope, clientId: string | null = null): Promise<AlertChannel[]> {
  await verifyAlertFilters(scope, clientId);
  const { rows } = await requireDatabase().query<DatabaseDates<AlertChannel>>(`SELECT ${channelColumns}
    FROM notification_channels c JOIN clients cl ON cl.id=c.client_id
    WHERE c.deleted_at IS NULL AND ($1::text[] IS NULL OR c.client_id=ANY($1))
    AND ($2::text IS NULL OR c.client_id=$2) ORDER BY cl.name,c.name,c.id`, [scope, clientId]);
  return rows.map(publicChannel);
}

export async function listAlertDeliveries(scope: ClientScope, clientId: string | null = null, channelId: string | null = null, limit = 100): Promise<AlertDelivery[]> {
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new StoreError('Limit must be between 1 and 200.');
  await verifyAlertFilters(scope, clientId, channelId);
  const { rows } = await requireDatabase().query<DeliveryRow>(`SELECT ${deliveryColumns} FROM channel_deliveries
    WHERE created_at >= now() - interval '7 days' AND ($1::text[] IS NULL OR client_id=ANY($1))
    AND ($2::text IS NULL OR client_id=$2) AND ($3::text IS NULL OR channel_id=$3)
    ORDER BY created_at DESC,id DESC LIMIT $4`, [scope, clientId, channelId, limit]);
  return rows.map(publicDelivery);
}

function validName(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 120 || value.includes('\0')) {
    throw new StoreError('Channel name must contain 1–120 characters.');
  }
  return value.trim();
}

function validProvider(value: unknown): AlertProvider {
  if (value !== 'webhook' && value !== 'slack' && value !== 'discord' && value !== 'line') {
    throw new StoreError('Invalid notification provider.');
  }
  return value;
}

function flag(value: unknown, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') throw new StoreError('Channel settings must be booleans.');
  return value;
}

async function adminTransaction<T>(request: Request, run: (db: PoolClient) => Promise<T>): Promise<T> {
  await requireActor(request, 'admin');
  try {
    return await transaction(requireDatabase(), async db => {
      await lockAdminChanges(db);
      await requireActor(request, 'admin', db);
      return run(db);
    });
  } catch (error) {
    const code = (error as { code?: string })?.code;
    if (code === '23505') throw new StoreError('A channel with that name already exists for this client.', 409);
    if (code === '23503') throw new StoreError('Client not found.', 404);
    throw error;
  }
}

async function getChannel(db: Pick<PoolClient, 'query'>, id: string, lock = false): Promise<ChannelRow> {
  const { rows: [row] } = await db.query<ChannelRow>(`SELECT ${channelPrivateColumns}
    FROM notification_channels c JOIN clients cl ON cl.id=c.client_id
    WHERE c.id=$1 AND c.deleted_at IS NULL ${lock ? 'FOR UPDATE OF c' : ''}`, [id]);
  if (!row) throw new StoreError('Notification channel not found.', 404);
  return row;
}

export async function createAlertChannel(request: Request, value: unknown): Promise<AlertChannel> {
  await requireActor(request, 'admin');
  const input = object(value);
  const { clientId } = input;
  if (typeof clientId !== 'string' || !clientId || clientId.length > 256) throw new StoreError('Client is required.');
  const name = validName(input.name);
  const provider = validProvider(input.provider);
  const enabled = flag(input.enabled, true);
  const onDown = flag(input.onDown, true);
  const onRecovered = flag(input.onRecovered, true);
  if (!notificationKeyConfigured()) throw new StoreError('Notification encryption key is not configured.', 503);
  const config = await validateChannelConfig(provider, input.config);
  const id = randomUUID();
  const encrypted = encryptChannelConfig(config, id, clientId, provider);
  return adminTransaction(request, async db => {
    const owner = await db.query('SELECT id FROM clients WHERE id=$1 FOR KEY SHARE', [clientId]);
    if (!owner.rowCount) throw new StoreError('Client not found.', 404);
    await db.query(`INSERT INTO notification_channels(id,client_id,name,provider,enabled,on_down,on_recovered,revision,encrypted_config)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [id, clientId, name, provider, enabled, onDown, onRecovered, randomUUID(), encrypted]);
    return publicChannel(await getChannel(db, id));
  });
}

async function cancelDeliveries(db: PoolClient, id: string, types: AlertEventType[] | null = null) {
  await db.query(`UPDATE channel_deliveries SET status='cancelled', next_attempt_at=NULL, lease_token=NULL,
    lease_until=NULL, finished_at=now(), error='Channel settings changed.'
    WHERE channel_id=$1 AND status IN ('queued','retry','sending')
    AND ($2::text[] IS NULL OR event_type=ANY($2))`, [id, types]);
}

export async function updateAlertChannel(request: Request, id: string, value: unknown): Promise<AlertChannel> {
  await requireActor(request, 'admin');
  const input = object(value);
  const initial = await getChannel(requireDatabase(), id);
  if ((input.provider !== undefined && input.provider !== initial.provider) ||
      (input.clientId !== undefined && input.clientId !== initial.clientId)) throw new StoreError('Channel client and provider cannot change.');
  let replacement: ChannelConfig | undefined;
  if (input.config !== undefined && Object.keys(object(input.config)).length) {
    if (!notificationKeyConfigured()) throw new StoreError('Notification encryption key is not configured.', 503);
    replacement = await validateChannelConfig(initial.provider, input.config);
  }
  const encrypted = replacement ? encryptChannelConfig(replacement, id, initial.clientId, initial.provider) : undefined;
  return adminTransaction(request, async db => {
    const channel = await getChannel(db, id, true);
    const name = input.name === undefined ? channel.name : validName(input.name);
    const enabled = flag(input.enabled, channel.enabled);
    const onDown = flag(input.onDown, channel.onDown);
    const onRecovered = flag(input.onRecovered, channel.onRecovered);
    const rotate = encrypted !== undefined || enabled !== channel.enabled;
    await db.query(`UPDATE notification_channels SET name=$2, enabled=$3, on_down=$4, on_recovered=$5,
      revision=$6, encrypted_config=$7, updated_at=now() WHERE id=$1`,
    [id, name, enabled, onDown, onRecovered, rotate ? randomUUID() : channel.revision, encrypted ?? channel.encryptedConfig]);
    if (rotate) await cancelDeliveries(db, id);
    else {
      const removed: AlertEventType[] = [];
      if (channel.onDown && !onDown) removed.push('down');
      if (channel.onRecovered && !onRecovered) removed.push('recovered');
      if (removed.length) await cancelDeliveries(db, id, removed);
    }
    return publicChannel(await getChannel(db, id));
  });
}

export async function deleteAlertChannel(request: Request, id: string): Promise<void> {
  await adminTransaction(request, async db => {
    await getChannel(db, id, true);
    await db.query(`UPDATE notification_channels SET enabled=false, deleted_at=now(), updated_at=now(),
      revision=$2, encrypted_config=NULL WHERE id=$1`, [id, randomUUID()]);
    await cancelDeliveries(db, id);
    await db.query(`DELETE FROM notification_channels c WHERE c.id=$1 AND c.deleted_at IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM channel_deliveries d WHERE d.channel_id=c.id)`, [id]);
  });
}

async function queueDelivery(db: PoolClient, channel: ChannelSnapshot, payload: AlertMessage, notificationId: string | null): Promise<AlertDelivery> {
  const { rows: [row] } = await db.query<DeliveryRow>(`INSERT INTO channel_deliveries
    (id,channel_id,client_id,client_name,channel_name,provider,revision,notification_id,event_type,payload,status,next_attempt_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,'queued',now()) RETURNING ${deliveryColumns}`,
  [randomUUID(), channel.id, channel.clientId, channel.clientName, channel.name, channel.provider,
    channel.revision, notificationId, payload.type, JSON.stringify(payload)]);
  return publicDelivery(row);
}

export async function queueAlertTest(request: Request, id: string): Promise<AlertDelivery> {
  return adminTransaction(request, async db => {
    const channel = await getChannel(db, id, true);
    if (!channel.enabled) throw new StoreError('Enable this channel before testing.', 409);
    if (!notificationKeyConfigured()) throw new StoreError('Notification encryption key is not configured.', 503);
    const recent = await db.query(`SELECT id FROM channel_deliveries WHERE channel_id=$1
      AND event_type='test' AND created_at>now()-interval '30 seconds' LIMIT 1`, [id]);
    if (recent.rowCount) throw new StoreError('Wait 30 seconds before testing this channel again.', 429);
    const payload: AlertMessage = {
      eventId: randomUUID(), clientId: channel.clientId, clientName: channel.clientName,
      monitorId: null, monitorName: null, type: 'test', createdAt: new Date().toISOString(),
      message: 'PulseWatch notification channel test.',
    };
    return queueDelivery(db, channel, payload, null);
  });
}

export async function enqueueAlertDeliveries(db: PoolClient, event: NotificationEvent, clientId: string): Promise<void> {
  const { rows: channels } = await db.query<ChannelSnapshot>(`SELECT ${channelColumns},c.revision
    FROM notification_channels c JOIN clients cl ON cl.id=c.client_id
    WHERE c.client_id=$1 AND c.enabled AND c.deleted_at IS NULL
    AND (($2='down' AND c.on_down) OR ($2='recovered' AND c.on_recovered))
    ORDER BY c.id FOR SHARE OF c`, [clientId, event.type]);
  for (const channel of channels) {
    const payload: AlertMessage = {
      eventId: event.id, clientId, clientName: channel.clientName, monitorId: event.monitorId,
      monitorName: event.monitorName, type: event.type, createdAt: event.createdAt, message: event.message,
    };
    await queueDelivery(db, channel, payload, event.id);
  }
}

const currentChannel = `c.enabled AND c.deleted_at IS NULL AND c.revision=d.revision
  AND (d.event_type='test' OR (d.event_type='down' AND c.on_down) OR (d.event_type='recovered' AND c.on_recovered))`;

export async function claimAlertDelivery(): Promise<AlertClaim | null> {
  const token = randomUUID();
  return transaction(getPool(), async db => {
    await db.query(`UPDATE channel_deliveries SET status='failed', finished_at=now(), next_attempt_at=NULL,
      lease_token=NULL, lease_until=NULL, error='Delivery attempts exhausted.'
      WHERE status='sending' AND attempts>=3 AND lease_until<=now()`);
    const { rows: [row] } = await db.query<Omit<AlertClaim, 'token'>>(`WITH candidate AS (
      SELECT d.id FROM channel_deliveries d JOIN notification_channels c ON c.id=d.channel_id
      WHERE d.attempts<3 AND d.created_at>=now()-interval '7 days'
      AND d.status IN ('queued','retry','sending') AND d.next_attempt_at<=now()
      AND (d.lease_until IS NULL OR d.lease_until<=now()) AND ${currentChannel}
      ORDER BY d.next_attempt_at,d.id LIMIT 1 FOR UPDATE OF d SKIP LOCKED
    )
    UPDATE channel_deliveries d SET status='sending', attempts=d.attempts+1, last_attempt_at=now(),
      lease_token=$1, lease_until=now()+interval '30 seconds',
      next_attempt_at=now()+(5*power(2,d.attempts+1))*interval '1 second'
    FROM candidate, notification_channels c WHERE d.id=candidate.id AND c.id=d.channel_id
    RETURNING d.id,d.attempts,d.channel_id AS "channelId",d.client_id AS "clientId",
      d.provider,d.revision,c.encrypted_config AS "encryptedConfig",d.payload`, [token]);
    return row ? { ...row, token } : null;
  });
}

export async function isAlertClaimCurrent(claim: AlertClaim): Promise<boolean> {
  const { rowCount } = await getPool().query(`SELECT d.id FROM channel_deliveries d
    JOIN notification_channels c ON c.id=d.channel_id
    WHERE d.id=$1 AND d.lease_token=$2 AND d.revision=$3 AND d.lease_until>now()
    AND d.status='sending' AND ${currentChannel}`, [claim.id, claim.token, claim.revision]);
  return Boolean(rowCount);
}

export async function finishAlertDelivery(claim: AlertClaim, outcome: AlertOutcome): Promise<void> {
  const retry = outcome.result === 'retry' && claim.attempts < 3;
  const status = outcome.result === 'success' ? 'accepted' : retry ? 'retry' : 'failed';
  const httpStatus = Number.isInteger(outcome.httpStatus) && outcome.httpStatus! >= 100 && outcome.httpStatus! <= 599 ? outcome.httpStatus : null;
  const retryAfter = Number.isFinite(outcome.retryAfterSec) ? Math.max(0, Math.min(3600, Math.ceil(outcome.retryAfterSec!))) : 0;
  // Store fixed descriptions rather than destination URLs, response bodies, or raw network errors.
  const safeErrors = [
    'Channel configuration is unavailable.', 'Destination is not allowed.',
    'Delivery timed out.', 'Network error.', 'Provider temporarily unavailable.',
    'Provider rejected the request.',
  ];
  const error = outcome.result === 'success' ? null
    : outcome.error && safeErrors.includes(outcome.error) ? outcome.error
    : 'Notification delivery failed.';
  await getPool().query(`UPDATE channel_deliveries d SET status=$4, http_status=$5, error=$6,
    next_attempt_at=CASE WHEN $4='retry' THEN greatest(d.next_attempt_at,now()+$7*interval '1 second') ELSE NULL END,
    finished_at=CASE WHEN $4='retry' THEN NULL ELSE now() END, lease_token=NULL, lease_until=NULL
    FROM notification_channels c WHERE c.id=d.channel_id AND d.id=$1 AND d.lease_token=$2
    AND d.revision=$3 AND d.lease_until>now() AND d.status='sending' AND ${currentChannel}`,
  [claim.id, claim.token, claim.revision, status, httpStatus, error, retryAfter]);
}

export async function pruneAlertDeliveries(db: PoolClient): Promise<void> {
  await db.query(`DELETE FROM channel_deliveries WHERE created_at < now()-interval '7 days'`);
  await db.query(`DELETE FROM notification_channels c WHERE c.deleted_at IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM channel_deliveries d WHERE d.channel_id=c.id)`);
}
