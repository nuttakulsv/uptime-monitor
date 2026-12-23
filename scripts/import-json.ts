import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { loadEnvConfig } from '@next/env';
import type { PoolClient } from 'pg';
import { getPool, migrate } from '../src/lib/postgres';
import type { Check, Incident, Monitor, NotificationEvent } from '../src/lib/types';

type RecordValue = Record<string, unknown>;
type Validator = (value: unknown) => boolean;
type Delivery = { event: NotificationEvent; attempts: number; nextAttemptAt: string };

const isRecord = (value: unknown): value is RecordValue =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isText: Validator = value => typeof value === 'string' && !value.includes('\0');
const nonempty: Validator = value => isText(value) && (value as string).trim().length > 0;
const integer = (min: number, max = 2_147_483_647): Validator =>
  value => typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
const timestamp: Validator = value => typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(value) &&
  Number.isFinite(Date.parse(value));
const nullable = (validate: Validator): Validator => value => value === null || validate(value);
const boolean: Validator = value => typeof value === 'boolean';
const oneOf = (...values: string[]): Validator => value => typeof value === 'string' && values.includes(value);
const url: Validator = value => {
  if (!nonempty(value)) return false;
  try {
    const parsed = new URL(value as string);
    return ['http:', 'https:'].includes(parsed.protocol) && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
};

function object(value: unknown, name: string): RecordValue {
  if (!isRecord(value)) throw new Error(`${name} must be an object.`);
  return value;
}

function validateFields<T>(value: unknown, label: string, fields: Record<string, Validator>): T {
  const row = object(value, label);
  for (const [field, validate] of Object.entries(fields)) {
    if (!validate(row[field])) throw new Error(`${label}.${field} is invalid.`);
  }
  return row as T;
}

function rows<T>(value: unknown, label: string, parse: (value: unknown, label: string) => T): T[] {
  if (!Array.isArray(value)) throw new Error(`${label} must be an array.`);
  return value.map((row, index) => parse(row, `${label}[${index}]`));
}

const notificationFields = {
  id: nonempty, monitorId: nonempty, monitorName: nonempty,
  type: oneOf('down', 'recovered'), createdAt: timestamp, message: isText,
};

function uniqueById<T extends { id: string }>(items: T[], label: string) {
  const index = new Map<string, T>();
  for (const item of items) {
    if (index.has(item.id)) throw new Error(`Duplicate ID in ${label}: ${item.id}`);
    index.set(item.id, item);
  }
  return index;
}

function parseState(value: unknown) {
  const source = object(value, 'state');
  const monitors = rows(source.monitors, 'monitors', (row, label) => validateFields<Monitor>(row, label, {
    id: nonempty, name: nonempty, url, client: isText,
    intervalSec: integer(10, 86_400), timeoutMs: integer(1000, 30_000),
    failureThreshold: integer(1, 5), paused: boolean, createdAt: timestamp,
    status: oneOf('unknown', 'up', 'down'), consecutiveFailures: integer(0),
    lastCheckedAt: nullable(timestamp), nextCheckAt: nullable(timestamp),
    lastLatencyMs: nullable(integer(0)), lastStatusCode: nullable(integer(0)),
    lastError: nullable(isText), sslExpiresAt: nullable(timestamp),
  }));
  const checks = rows(source.checks, 'checks', (row, label) => validateFields<Check>(row, label, {
    id: nonempty, monitorId: nonempty, checkedAt: timestamp, ok: boolean,
    statusCode: nullable(integer(0)), latencyMs: nullable(integer(0)),
    error: nullable(isText), sslExpiresAt: nullable(timestamp),
  }));
  const incidents = rows(source.incidents, 'incidents', (row, label) => validateFields<Incident>(row, label, {
    id: nonempty, monitorId: nonempty, monitorName: nonempty, startedAt: timestamp,
    resolvedAt: nullable(timestamp), reason: isText,
  }));
  const notifications = rows(source.notifications, 'notifications', (row, label) =>
    validateFields<NotificationEvent>(row, label, notificationFields));
  const webhookOutbox = rows(source.webhookOutbox ?? [], 'webhookOutbox', (row, label) =>
    validateFields<Delivery>(row, label, {
      event: event => Boolean(validateFields<NotificationEvent>(event, `${label}.event`, notificationFields)),
      attempts: integer(0, 3), nextAttemptAt: timestamp,
    }));
  const revisions = object(source.revisions ?? {}, 'revisions');
  for (const [id, revision] of Object.entries(revisions)) {
    if (!nonempty(revision)) throw new Error(`Invalid revision for monitor ${id}.`);
  }

  const monitorIndex = uniqueById(monitors, 'monitors');
  uniqueById(checks, 'checks');
  uniqueById(incidents, 'incidents');
  const eventIndex = uniqueById(notifications, 'notifications');
  uniqueById(webhookOutbox.map(delivery => delivery.event), 'webhookOutbox');

  for (const check of checks) {
    if (!monitorIndex.has(check.monitorId)) throw new Error(`Check ${check.id} references an unknown monitor.`);
  }
  const openMonitors = new Set<string>();
  for (const incident of incidents) {
    if (incident.resolvedAt !== null) continue;
    if (!monitorIndex.has(incident.monitorId)) throw new Error(`Open incident ${incident.id} references an unknown monitor.`);
    if (openMonitors.has(incident.monitorId)) throw new Error(`Multiple open incidents for monitor ${incident.monitorId}.`);
    openMonitors.add(incident.monitorId);
  }

  for (const delivery of webhookOutbox) {
    const event = eventIndex.get(delivery.event.id);
    if (!event || Object.keys(notificationFields).some(key =>
      event[key as keyof NotificationEvent] !== delivery.event[key as keyof NotificationEvent])) {
      throw new Error(`Outbox event ${delivery.event.id} does not match a notification.`);
    }
  }

  return { monitors, checks, incidents, notifications, revisions, webhookOutbox };
}

// Names are fixed by this script. PostgreSQL receives all imported data as query parameters.
async function insertRows(client: PoolClient, table: string, columns: string[], records: RecordValue[]) {
  const names = columns.join(', ');
  for (let offset = 0; offset < records.length; offset += 1000) {
    const batch = records.slice(offset, offset + 1000);
    await client.query(
      `INSERT INTO ${table} (${names}) SELECT ${names} FROM jsonb_populate_recordset(NULL::${table}, $1::jsonb)`,
      [JSON.stringify(batch)],
    );
  }
}

function snakeCase(row: object): RecordValue {
  return Object.fromEntries(Object.entries(row).map(([name, value]) => [
    name.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`), value,
  ]));
}

async function importSnapshot(client: PoolClient, source: ReturnType<typeof parseState>, digest: string) {
  await client.query('BEGIN');
  try {
    await client.query('SELECT pg_advisory_xact_lock(81493, 55202)');
    await client.query('LOCK TABLE clients, json_imports, monitors, checks, incidents, notifications, notification_outbox IN SHARE ROW EXCLUSIVE MODE');
    const previous = await client.query('SELECT digest FROM json_imports');
    if (previous.rows.some(row => row.digest === digest)) {
      await client.query('COMMIT');
      return false;
    }
    const { rows: [{ populated }] } = await client.query(`
      SELECT EXISTS(SELECT 1 FROM monitors)
        OR EXISTS(SELECT 1 FROM checks)
        OR EXISTS(SELECT 1 FROM incidents)
        OR EXISTS(SELECT 1 FROM notifications)
        OR EXISTS(SELECT 1 FROM notification_outbox) AS populated
    `);
    if (previous.rowCount || populated) {
      throw new Error('Import requires an empty PostgreSQL database with no prior JSON import. A different snapshot cannot be merged.');
    }
    // Map legacy labels to client IDs before importing monitor and event snapshots.
    const labels = [...new Set(source.monitors.map(monitor => monitor.client).filter(label => label.trim()))];
    const { rows: existingClients } = await client.query<{ id: string; name: string }>('SELECT id, name FROM clients');
    const clientsByLabel = new Map(existingClients.map(client => [client.name, client.id]));
    const defaultId = 'unassigned';
    const defaultClient = existingClients.find(client => client.id === defaultId);
    const hasBlankLabels = source.monitors.some(monitor => !monitor.client.trim());
    if (!defaultClient || (hasBlankLabels && labels.includes(defaultClient.name))) {
      // Blank and explicitly named legacy clients must remain distinct.
      let name = 'Unassigned';
      let suffix = 1;
      while (clientsByLabel.has(name) || labels.includes(name)) name = `Unassigned (${++suffix})`;
      if (defaultClient) {
        await client.query('UPDATE clients SET name=$1 WHERE id=$2', [name, defaultId]);
        clientsByLabel.delete(defaultClient.name);
      } else {
        await client.query('INSERT INTO clients (id,name) VALUES ($1,$2)', [defaultId, name]);
      }
      clientsByLabel.set(name, defaultId);
    }
    for (const label of labels) {
      if (clientsByLabel.has(label)) continue;
      const id = randomUUID();
      await client.query('INSERT INTO clients (id,name) VALUES ($1,$2)', [id,label]);
      clientsByLabel.set(label,id);
    }
    const monitorClients = new Map(source.monitors.map(monitor => [
      monitor.id, monitor.client.trim() ? clientsByLabel.get(monitor.client)! : defaultId,
    ]));
    await insertRows(client, 'monitors', [
      'id', 'name', 'url', 'client', 'interval_sec', 'timeout_ms', 'failure_threshold',
      'paused', 'created_at', 'status', 'consecutive_failures', 'last_checked_at',
      'next_check_at', 'last_latency_ms', 'last_status_code', 'last_error', 'ssl_expires_at', 'revision', 'client_id',
    ], source.monitors.map(monitor => ({
      ...snakeCase(monitor),
      client_id: monitorClients.get(monitor.id),
      revision: Object.hasOwn(source.revisions, monitor.id) ? source.revisions[monitor.id] : randomUUID(),
    })));
    await insertRows(client, 'checks', [
      'id', 'monitor_id', 'checked_at', 'ok', 'status_code', 'latency_ms', 'error', 'ssl_expires_at',
    ], source.checks.map(snakeCase));
    await client.query(`INSERT INTO daily_uptime (monitor_id, day, samples, successes)
      SELECT monitor_id, (checked_at AT TIME ZONE 'UTC')::date, count(*), count(*) FILTER (WHERE ok)
      FROM checks GROUP BY 1, 2`);
    await insertRows(client, 'incidents', [
      'id', 'monitor_id', 'monitor_name', 'started_at', 'resolved_at', 'reason', 'client_id',
    ], source.incidents.map(incident => ({ ...snakeCase(incident), client_id: monitorClients.get(incident.monitorId) ?? null })));
    await insertRows(client, 'notifications', [
      'id', 'monitor_id', 'monitor_name', 'type', 'created_at', 'message', 'client_id',
    ], source.notifications.map(event => ({ ...snakeCase(event), client_id: monitorClients.get(event.monitorId) ?? null })));
    await insertRows(client, 'notification_outbox', ['notification_id', 'attempts', 'next_attempt_at'],
      source.webhookOutbox.map(delivery => ({
        notification_id: delivery.event.id,
        attempts: delivery.attempts,
        next_attempt_at: delivery.nextAttemptAt,
      })));
    await client.query('INSERT INTO json_imports(digest) VALUES ($1)', [digest]);
    await client.query('COMMIT');
    return true;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}

async function main() {
  loadEnvConfig(process.cwd());
  if (process.argv.length > 3) throw new Error('Usage: npm run db:import -- [path/to/state.json]');
  const file = path.resolve(process.argv[2] ?? path.join(process.env.MONITOR_DATA_DIR || 'data', 'state.json'));
  const contents = await readFile(file);
  const source = parseState(JSON.parse(contents.toString('utf8')));
  const digest = createHash('sha256').update(contents).digest('hex');
  const pool = getPool();
  try {
    await migrate(pool);
    const client = await pool.connect();
    try {
      const imported = await importSnapshot(client, source, digest);
      console.log(imported
        ? `Imported ${source.monitors.length} monitors, ${source.checks.length} checks, ${source.incidents.length} incidents, ${source.notifications.length} notifications and ${source.webhookOutbox.length} pending webhook events.`
        : 'This JSON snapshot has already been imported. No data changed.');
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
}

main().catch(error => {
  console.error('Import failed:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
