import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import EmbeddedPostgres from 'embedded-postgres';
import type { Monitor } from '../src/lib/types';

// A real PostgreSQL on its own port and folder. It never touches data/postgres.
const port = Number(process.env.TEST_POSTGRES_PORT ?? 54391);
process.env.DATABASE_URL = `postgresql://test:test@127.0.0.1:${port}/test`;
process.env.PULSEWATCH_ALLOW_LOCAL_SETUP = 'true';

let databaseDir: string;
let server: EmbeddedPostgres;
type Libs = typeof import('../src/lib/auth') & typeof import('../src/lib/admin') & typeof import('../src/lib/postgres')
  & typeof import('../src/lib/store') & typeof import('../src/lib/slo') & typeof import('../src/lib/reports');
let lib: Libs;
let adminToken: string;

const request = (token?: string, url = 'http://localhost:3000/api') =>
  new Request(url, { headers: { host: 'localhost:3000', ...(token && { cookie: `pulsewatch_session=${token}` }) } });
const status = (expected: number) => (error: unknown) => (error as { status?: number }).status === expected;
const password = 'correct horse battery';

before(async () => {
  databaseDir = await mkdtemp(path.join(tmpdir(), 'pulsewatch-test-'));
  server = new EmbeddedPostgres({
    databaseDir, user: 'test', password: 'test', port, persistent: false, autoRehydrateSymlinks: true,
    initdbFlags: ['--locale=C', '--encoding=UTF8'], postgresFlags: ['-h', '127.0.0.1'], onLog: () => {},
  } as ConstructorParameters<typeof EmbeddedPostgres>[0]);
  await server.initialise();
  await server.start();
  await server.createDatabase('test');
  // Imported here because the store picks its backend from DATABASE_URL when it loads.
  lib = Object.assign({}, ...await Promise.all([
    import('../src/lib/auth'), import('../src/lib/admin'), import('../src/lib/postgres'),
    import('../src/lib/store'), import('../src/lib/slo'), import('../src/lib/reports'),
  ]));
  await Promise.all([lib.migrate(), lib.migrate()]); // two processes starting together
  adminToken = (await lib.setupAccount(request(), { email: 'Admin@Example.com', password })).token;
});

after(async () => {
  await lib?.getPool().end();
  await server?.stop();
  await rm(databaseDir, { recursive: true, force: true });
});

async function newMonitor(clientId: string, over: Partial<Monitor> = {}) {
  const now = new Date().toISOString();
  return lib.store.createMonitor({
    id: randomUUID(), name: 'Shop', url: 'https://example.com/', client: '', clientId, intervalSec: 60, timeoutMs: 1000,
    failureThreshold: 1, paused: false, createdAt: now, status: 'unknown', consecutiveFailures: 0, lastCheckedAt: null,
    nextCheckAt: now, lastLatencyMs: null, lastStatusCode: null, lastError: null, sslExpiresAt: null, ...over,
  }, randomUUID());
}

async function check(id: string, ok: boolean) {
  const claim = await lib.store.claimCheck(id, true);
  assert.ok(claim);
  await lib.store.finishCheck(claim, {
    id: randomUUID(), monitorId: id, checkedAt: new Date().toISOString(), ok, statusCode: ok ? 200 : 500,
    latencyMs: 5, error: ok ? null : 'HTTP 500', sslExpiresAt: null,
  }, false);
}

test('the first administrator can be created only once, and only from localhost', async () => {
  await assert.rejects(lib.setupAccount(request(), { email: 'b@example.com', password }), status(409));
  const remote = new Request('http://evil.example/api', { headers: { host: 'evil.example' } });
  await assert.rejects(lib.setupAccount(remote, { email: 'b@example.com', password }), status(403));
});

test('sessions: login, wrong password, logout', async () => {
  const { token } = await lib.login({ email: 'admin@example.com', password });
  assert.equal((await lib.requireActor(request(token), 'admin')).email, 'admin@example.com');
  await assert.rejects(lib.login({ email: 'admin@example.com', password: 'wrong password!' }), status(401));
  await assert.rejects(lib.login({ email: 'nobody@example.com', password }), status(401));
  await lib.logout(request(token));
  await assert.rejects(lib.requireActor(request(token)), status(401));
  await assert.rejects(lib.requireActor(request('f'.repeat(64))), status(401));
});

test('an account locks after five wrong passwords, even for the right one', async () => {
  const client = await lib.createClient(request(adminToken), { name: 'Lock', slaTarget: 99 });
  await lib.createUser(request(adminToken), { email: 'lock@example.com', role: 'viewer', clientIds: [client.id], password });
  for (let i = 0; i < 5; i++) await assert.rejects(lib.login({ email: 'lock@example.com', password: 'wrong password!' }), status(401));
  await assert.rejects(lib.login({ email: 'lock@example.com', password }), status(429));
});

test('a user sees only their own clients and cannot use admin functions', async () => {
  const mine = await lib.createClient(request(adminToken), { name: 'Mine', slaTarget: 99.9 });
  const other = await lib.createClient(request(adminToken), { name: 'Other', slaTarget: 99.9 });
  const [visible, hidden] = [await newMonitor(mine.id), await newMonitor(other.id)];
  const user = await lib.createUser(request(adminToken), { email: 'op@example.com', role: 'operator', clientIds: [mine.id], password });
  const { token } = await lib.login({ email: 'op@example.com', password });

  await assert.rejects(lib.listUsers(request(token)), status(403));
  await assert.rejects(lib.createClient(request(token), { name: 'X', slaTarget: 1 }), status(403));
  const scope = lib.scopeFor(await lib.requireActor(request(token)));
  assert.deepEqual((await lib.store.listMonitors(scope)).map(m => m.id), [visible.id]);
  assert.deepEqual((await lib.store.dashboard(scope)).monitors.map(m => m.id), [visible.id]);
  assert.equal(await lib.store.getMonitor(hidden.id, scope), null);
  for (const call of [
    () => lib.store.history(hidden.id, 1, scope),
    () => lib.store.deleteMonitor(hidden.id, new Date().toISOString(), scope),
    () => lib.store.claimCheck(hidden.id, true, scope),
    () => lib.getReport(request(token, `http://localhost:3000/api/reports?clientId=${other.id}`)),
  ]) await assert.rejects(call(), status(404));

  await lib.updateUser(request(adminToken), user.id, { enabled: false });
  await assert.rejects(lib.requireActor(request(token)), status(401));
});

test('the last administrator cannot be demoted', async () => {
  const [admin] = (await lib.listUsers(request(adminToken))).filter(user => user.role === 'admin');
  await assert.rejects(lib.updateUser(request(adminToken), admin.id, { role: 'viewer' }), status(409));
});

test('two workers never run the same check', async () => {
  const client = await lib.createClient(request(adminToken), { name: 'Race', slaTarget: 99 });
  const { id } = await newMonitor(client.id);
  const claims = await Promise.all(Array.from({ length: 8 }, () => lib.store.claimCheck(id, true)));
  assert.equal(claims.filter(Boolean).length, 1);
});

test('uptime history outlives the raw checks', async () => {
  const client = await lib.createClient(request(adminToken), { name: 'Slo', slaTarget: 90 });
  const { id } = await newMonitor(client.id);
  for (const ok of [true, false, true, true]) await check(id, ok);
  const pool = lib.getPool();
  await pool.query("INSERT INTO daily_uptime VALUES ($1, current_date - 60, 96, 96), ($1, current_date - 500, 9, 0)", [id]);
  await pool.query("UPDATE checks SET checked_at=now() - interval '8 days' WHERE monitor_id=$1", [id]);
  await lib.store.prune();
  assert.equal((await pool.query('SELECT 1 FROM checks WHERE monitor_id=$1', [id])).rowCount, 0);
  assert.equal((await pool.query('SELECT 1 FROM daily_uptime WHERE monitor_id=$1', [id])).rowCount, 2);

  const row = (await lib.sloReport(pool, 90)).find(r => r.client === 'Slo')!;
  assert.deepEqual([row.samples, row.failures, row.uptime, Math.round(row.budgetUsed), row.incidents, row.days], [100, 1, 99, 10, 1, 2]);
  assert.equal((await lib.sloReport(pool, 7)).find(r => r.client === 'Slo')!.samples, 4);
  assert.match(lib.sloMarkdown([{ ...row, uptime: 99.8999 }], 90), /99\.899%/);
});
