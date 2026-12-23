import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { getPool, migrate, transaction } from './postgres';
import { StoreError, type MonitorStore, type CheckClaim, type DeliveryClaim, type DeliveryResult, type DashboardSnapshot, type VersionedMonitor, type ClientScope } from './store-contract';
import { applyMonitorUpdate, applyCheck } from './transitions';
import { enqueueAlertDeliveries, pruneAlertDeliveries } from './notification-store';
import type { Check, Incident, Monitor, MonitorInput, NotificationEvent } from './types';

type DatabaseDates<T> = { [K in keyof T]: K extends `${string}At` ? Date | (null extends T[K] ? null : never) : T[K] };
type MonitorRow = DatabaseDates<Monitor> & { revision: string; token: string | null };
type CheckRow = DatabaseDates<Check>;
type IncidentRow = DatabaseDates<Incident>;
type NotificationRow = DatabaseDates<NotificationEvent>;

const monitorColumns = `id, name, url, (SELECT name FROM clients WHERE id=monitors.client_id) AS client, client_id AS "clientId", interval_sec AS "intervalSec", timeout_ms AS "timeoutMs",
  failure_threshold AS "failureThreshold", paused, created_at AS "createdAt", status,
  consecutive_failures AS "consecutiveFailures", last_checked_at AS "lastCheckedAt", next_check_at AS "nextCheckAt",
  last_latency_ms AS "lastLatencyMs", last_status_code AS "lastStatusCode", last_error AS "lastError",
  ssl_expires_at AS "sslExpiresAt", revision, check_lease_token AS token`;
const checkColumns = `id, monitor_id AS "monitorId", checked_at AS "checkedAt", ok,
  status_code AS "statusCode", latency_ms AS "latencyMs", error, ssl_expires_at AS "sslExpiresAt"`;
const incidentColumns = `id, monitor_id AS "monitorId", monitor_name AS "monitorName", client_id AS "clientId", started_at AS "startedAt",
  resolved_at AS "resolvedAt", reason`;
const notificationColumns = `id, monitor_id AS "monitorId", monitor_name AS "monitorName", client_id AS "clientId", type,
  created_at AS "createdAt", message`;

function monitorFromRow({ revision: _revision, token: _token, ...row }: MonitorRow): Monitor {
  return {
    ...row, createdAt: row.createdAt.toISOString(), lastCheckedAt: row.lastCheckedAt?.toISOString() ?? null,
    nextCheckAt: row.nextCheckAt?.toISOString() ?? null, sslExpiresAt: row.sslExpiresAt?.toISOString() ?? null,
  };
}

function checkFromRow(row: CheckRow): Check {
  return { ...row, checkedAt: row.checkedAt.toISOString(), sslExpiresAt: row.sslExpiresAt?.toISOString() ?? null };
}

function incidentFromRow(row: IncidentRow): Incident {
  return { ...row, startedAt: row.startedAt.toISOString(), resolvedAt: row.resolvedAt?.toISOString() ?? null };
}

function notificationFromRow(row: NotificationRow): NotificationEvent {
  return { ...row, createdAt: row.createdAt.toISOString() };
}

function monitorValues(monitor: Monitor, revision: string) {
  return [monitor.id, monitor.name, monitor.url, monitor.client, monitor.intervalSec, monitor.timeoutMs,
    monitor.failureThreshold, monitor.paused, monitor.createdAt, monitor.status, monitor.consecutiveFailures,
    monitor.lastCheckedAt, monitor.nextCheckAt, monitor.lastLatencyMs, monitor.lastStatusCode, monitor.lastError,
    monitor.sslExpiresAt, revision];
}

async function writeMonitor(client: PoolClient, monitor: Monitor, revision: string) {
  await client.query(`UPDATE monitors SET name=$2, url=$3, client=$4, interval_sec=$5, timeout_ms=$6,
    failure_threshold=$7, paused=$8, created_at=$9, status=$10, consecutive_failures=$11, last_checked_at=$12,
    next_check_at=$13, last_latency_ms=$14, last_status_code=$15, last_error=$16, ssl_expires_at=$17, revision=$18,
    check_lease_token=NULL, check_lease_until=NULL WHERE id=$1`, monitorValues(monitor, revision));
}

async function resolveIncident(client: PoolClient, id: string, now: string) {
  await client.query('UPDATE incidents SET resolved_at=$2 WHERE monitor_id=$1 AND resolved_at IS NULL', [id, now]);
}

async function limitChecks(client: PoolClient, id: string) {
  await client.query(`DELETE FROM checks WHERE monitor_id=$1 AND (checked_at, id) <= (
    SELECT checked_at, id FROM checks WHERE monitor_id=$1 ORDER BY checked_at DESC, id DESC OFFSET 60480 LIMIT 1
  )`, [id]);
}

export class PostgresStore implements MonitorStore {
  readonly backend = 'postgres' as const;
  private initialization?: Promise<void>;
  private get pool() { return getPool(); }

  initialize(): Promise<void> {
    this.initialization ??= migrate(this.pool).catch(error => {
      this.initialization = undefined;
      throw error;
    });
    return this.initialization;
  }

  async listMonitors(scope: ClientScope = null): Promise<Monitor[]> {
    const { rows } = await this.pool.query<MonitorRow>(`SELECT ${monitorColumns} FROM monitors WHERE ($1::text[] IS NULL OR client_id=ANY($1)) ORDER BY created_at, id`, [scope]);
    return rows.map(monitorFromRow);
  }

  async getMonitor(id: string, scope: ClientScope = null): Promise<VersionedMonitor | null> {
    const { rows: [row] } = await this.pool.query<MonitorRow>(`SELECT ${monitorColumns} FROM monitors WHERE id=$1 AND ($2::text[] IS NULL OR client_id=ANY($2))`, [id, scope]);
    return row ? { monitor: monitorFromRow(row), revision: row.revision } : null;
  }

  async createMonitor(monitor: Monitor, revision: string, scope: ClientScope = null): Promise<Monitor> {
    if (!monitor.clientId) throw new StoreError('Client is required.', 400);
    return transaction(this.pool, async client => {
      const { rows: [owner] } = await client.query<{ name: string }>(`SELECT name FROM clients WHERE id=$1
        AND ($2::text[] IS NULL OR id=ANY($2)) FOR KEY SHARE`, [monitor.clientId, scope]);
      if (!owner) throw new StoreError('Client not found.', 404);
      const ownedMonitor = { ...monitor, client: owner.name };
      await client.query(`INSERT INTO monitors (id, name, url, client, interval_sec, timeout_ms,
        failure_threshold, paused, created_at, status, consecutive_failures, last_checked_at, next_check_at,
        last_latency_ms, last_status_code, last_error, ssl_expires_at, revision, client_id)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`, [...monitorValues(ownedMonitor, revision), monitor.clientId]);
      return ownedMonitor;
    });
  }

  async updateMonitor(id: string, expectedRevision: string, input: MonitorInput, newRevision: string, now: string, scope: ClientScope = null): Promise<Monitor> {
    return transaction(this.pool, async client => {
      const { rows: [row] } = await client.query<MonitorRow>(`SELECT ${monitorColumns} FROM monitors WHERE id=$1 AND ($2::text[] IS NULL OR client_id=ANY($2)) FOR UPDATE`, [id, scope]);
      if (!row) throw new StoreError('Monitor not found.', 404);
      if (row.revision !== expectedRevision) throw new StoreError('Monitor changed. Refresh and try again.', 409);
      if (input.clientId !== undefined && input.clientId !== row.clientId) throw new StoreError('Monitor client ownership cannot change.', 400);
      const { monitor, targetChanged } = applyMonitorUpdate(monitorFromRow(row), { ...input, clientId: row.clientId, client: row.client }, now);
      await writeMonitor(client, monitor, newRevision);
      if (targetChanged) {
        await client.query('UPDATE monitors SET url_changed_at=$2 WHERE id=$1', [id, now]);
        await client.query('DELETE FROM checks WHERE monitor_id=$1', [id]);
        await client.query('DELETE FROM daily_uptime WHERE monitor_id=$1', [id]);
        await resolveIncident(client, id, now);
      }
      return monitor;
    });
  }

  async deleteMonitor(id: string, now: string, scope: ClientScope = null): Promise<void> {
    await transaction(this.pool, async client => {
      const result = await client.query('DELETE FROM monitors WHERE id=$1 AND ($2::text[] IS NULL OR client_id=ANY($2))', [id, scope]);
      if (!result.rowCount) throw new StoreError('Monitor not found.', 404);
      await resolveIncident(client, id, now);
    });
  }

  async dashboard(scope: ClientScope = null): Promise<DashboardSnapshot> {
    return transaction(this.pool, async client => {
      const monitors = await client.query<MonitorRow>(`SELECT ${monitorColumns} FROM monitors WHERE ($1::text[] IS NULL OR client_id=ANY($1)) ORDER BY created_at, id`, [scope]);
      const checks = await client.query<CheckRow>(`SELECT ${checkColumns} FROM checks WHERE checked_at >= now() - interval '24 hours' AND ($1::text[] IS NULL OR monitor_id IN (SELECT id FROM monitors WHERE client_id=ANY($1))) ORDER BY checked_at, id`, [scope]);
      const incidents = await client.query<IncidentRow>(`SELECT ${incidentColumns} FROM incidents WHERE (resolved_at IS NULL OR resolved_at >= now() - interval '7 days') AND ($1::text[] IS NULL OR client_id=ANY($1)) ORDER BY started_at, id`, [scope]);
      const notifications = await client.query<NotificationRow>(`SELECT ${notificationColumns} FROM notifications WHERE created_at >= now() - interval '7 days' AND ($1::text[] IS NULL OR client_id=ANY($1)) ORDER BY created_at, id`, [scope]);
      return {
        monitors: monitors.rows.map(monitorFromRow), checks: checks.rows.map(checkFromRow),
        incidents: incidents.rows.map(incidentFromRow), notifications: notifications.rows.map(notificationFromRow),
      };
    }, 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  }

  async history(id: string, hours: number, scope: ClientScope = null): Promise<Check[]> {
    return transaction(this.pool, async client => {
      const monitor = await client.query('SELECT id FROM monitors WHERE id=$1 AND ($2::text[] IS NULL OR client_id=ANY($2))', [id, scope]);
      if (!monitor.rowCount) throw new StoreError('Monitor not found.', 404);
      const { rows } = await client.query<CheckRow>(`SELECT ${checkColumns} FROM checks WHERE monitor_id=$1
        AND checked_at >= now() - $2 * interval '1 hour' ORDER BY checked_at, id`, [id, hours]);
      return rows.map(checkFromRow);
    }, 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  }

  async listDueMonitorIds(limit: number): Promise<string[]> {
    const { rows } = await this.pool.query<{ id: string }>(`SELECT id FROM monitors WHERE NOT paused
      AND (next_check_at IS NULL OR next_check_at <= now()) AND (check_lease_until IS NULL OR check_lease_until <= now())
      ORDER BY COALESCE(next_check_at, created_at), id LIMIT $1`, [limit]);
    return rows.map(row => row.id);
  }

  async claimCheck(id: string, manual: boolean, scope: ClientScope = null): Promise<CheckClaim | null> {
    const token = randomUUID();
    const { rows: [row] } = await this.pool.query<MonitorRow>(`UPDATE monitors SET check_lease_token=$3,
      check_lease_until=now() + interval '60 seconds' WHERE id IN (
        SELECT id FROM monitors WHERE id=$1 AND ($4::text[] IS NULL OR client_id=ANY($4)) AND (check_lease_until IS NULL OR check_lease_until <= now())
        AND ($2 OR (NOT paused AND (next_check_at IS NULL OR next_check_at <= now()))) FOR UPDATE SKIP LOCKED
      ) RETURNING ${monitorColumns}`, [id, manual, token, scope]);
    if (!row) {
      const existing = await this.getMonitor(id, scope);
      if (!existing) throw new StoreError('Monitor not found.', 404);
      return null;
    }
    return { monitor: monitorFromRow(row), revision: row.revision, token };
  }

  async finishCheck(claim: CheckClaim, check: Check, webhookConfigured: boolean): Promise<Check> {
    return transaction(this.pool, async client => {
      const { rows: [row] } = await client.query<MonitorRow>(`SELECT ${monitorColumns} FROM monitors WHERE id=$1
        AND revision=$2 AND check_lease_token=$3 AND check_lease_until > now() FOR UPDATE`,
      [claim.monitor.id, claim.revision, claim.token]);
      if (!row || check.monitorId !== claim.monitor.id) throw new StoreError('Monitor changed during check. Try again.', 409);
      const monitor = monitorFromRow(row);
      const recent = await client.query<CheckRow>(`SELECT ${checkColumns} FROM checks WHERE monitor_id=$1
        AND checked_at >= now() - interval '7 days' ORDER BY checked_at DESC, id DESC LIMIT $2`, [monitor.id, monitor.failureThreshold]);
      const result = applyCheck(monitor, check, recent.rows.reverse().map(checkFromRow));
      await client.query(`INSERT INTO checks (id, monitor_id, checked_at, ok, status_code, latency_ms, error, ssl_expires_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [check.id, check.monitorId, check.checkedAt, check.ok, check.statusCode, check.latencyMs, check.error, check.sslExpiresAt]);
      await client.query(`INSERT INTO daily_uptime (monitor_id, day, samples, successes)
        VALUES ($1, ($2::timestamptz AT TIME ZONE 'UTC')::date, 1, $3) ON CONFLICT (monitor_id, day)
        DO UPDATE SET samples=daily_uptime.samples+1, successes=daily_uptime.successes+excluded.successes`,
      [check.monitorId, check.checkedAt, check.ok ? 1 : 0]);
      await writeMonitor(client, result.monitor, claim.revision);
      if (result.resolveIncident) await resolveIncident(client, monitor.id, check.checkedAt);
      if (result.incident) {
        const incident = result.incident;
        await client.query(`INSERT INTO incidents (id, monitor_id, monitor_name, started_at, resolved_at, reason, client_id)
          VALUES ($1,$2,$3,$4,$5,$6,$7)`, [incident.id, incident.monitorId, incident.monitorName, incident.startedAt, incident.resolvedAt, incident.reason, monitor.clientId]);
      }
      if (result.notification) {
        const event = result.notification;
        await client.query(`INSERT INTO notifications (id, monitor_id, monitor_name, type, created_at, message, client_id)
          VALUES ($1,$2,$3,$4,$5,$6,$7)`, [event.id, event.monitorId, event.monitorName, event.type, event.createdAt, event.message, monitor.clientId]);
        if (monitor.clientId) await enqueueAlertDeliveries(client, event, monitor.clientId);
        if (webhookConfigured) await client.query('INSERT INTO notification_outbox (notification_id) VALUES ($1)', [event.id]);
      }
      await limitChecks(client, monitor.id);
      return check;
    });
  }

  async claimDelivery(): Promise<DeliveryClaim | null> {
    const token = randomUUID();
    return transaction(this.pool, async client => {
      // An abandoned final attempt is exhausted when its lease expires.
      await client.query(`DELETE FROM notification_outbox WHERE attempts >= 3 AND (lease_until IS NULL OR lease_until <= now())`);
      const { rows: [delivery] } = await client.query<{ notification_id: string; attempts: number; next_attempt_at: Date }>(
        `UPDATE notification_outbox SET lease_token=$1, lease_until=now() + interval '15 seconds', attempts=attempts+1,
        next_attempt_at=now() + (5 * power(2, attempts+1)) * interval '1 second'
        WHERE notification_id IN (SELECT o.notification_id FROM notification_outbox o
          JOIN notifications n ON n.id=o.notification_id
          WHERE o.attempts < 3 AND n.created_at >= now() - interval '7 days'
          AND o.next_attempt_at <= now() AND (o.lease_until IS NULL OR o.lease_until <= now())
          ORDER BY o.next_attempt_at, o.notification_id LIMIT 1 FOR UPDATE OF o SKIP LOCKED)
        RETURNING notification_id, attempts, next_attempt_at`, [token]);
      if (!delivery) return null;
      const { rows: [event] } = await client.query<NotificationRow>(`SELECT ${notificationColumns} FROM notifications WHERE id=$1`, [delivery.notification_id]);
      return { event: notificationFromRow(event), attempts: delivery.attempts, nextAttemptAt: delivery.next_attempt_at.toISOString(), token };
    });
  }

  async finishDelivery(claim: DeliveryClaim, result: DeliveryResult): Promise<void> {
    const completed = result === 'retry' && claim.attempts < 3
      ? await this.pool.query(`UPDATE notification_outbox SET lease_token=NULL, lease_until=NULL
          WHERE notification_id=$1 AND lease_token=$2 AND lease_until > now()`, [claim.event.id, claim.token])
      : await this.pool.query('DELETE FROM notification_outbox WHERE notification_id=$1 AND lease_token=$2 AND lease_until > now()', [claim.event.id, claim.token]);
    if (!completed.rowCount) throw new StoreError('Webhook delivery claim expired.', 409);
  }

  async prune(): Promise<void> {
    await transaction(this.pool, async client => {
      await pruneAlertDeliveries(client);
      await client.query("DELETE FROM checks WHERE checked_at < now() - interval '7 days'");
      await client.query("DELETE FROM incidents WHERE resolved_at < now() - interval '400 days'");
      await client.query("DELETE FROM daily_uptime WHERE day <= (now() AT TIME ZONE 'UTC')::date - 400");
      await client.query("DELETE FROM notifications WHERE created_at < now() - interval '7 days'");
      await client.query("DELETE FROM notification_outbox WHERE attempts >= 3 AND (lease_until IS NULL OR lease_until <= now())");
      await client.query(`DELETE FROM checks c USING (
        SELECT m.id AS monitor_id, boundary.checked_at, boundary.id FROM monitors m
        CROSS JOIN LATERAL (SELECT checked_at, id FROM checks WHERE monitor_id=m.id
          ORDER BY checked_at DESC, id DESC OFFSET 60480 LIMIT 1) boundary
      ) old WHERE c.monitor_id=old.monitor_id AND (c.checked_at, c.id) <= (old.checked_at, old.id)`);
    });
  }
}
