import assert from 'node:assert/strict';
import { createServer, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, test } from 'node:test';
import { probe, resolveAddresses, validateTarget } from '../src/lib/probe';
import { applyCheck } from '../src/lib/transitions';
import type { Check, Monitor } from '../src/lib/types';

afterEach(() => { delete process.env.MONITOR_ALLOW_PRIVATE; });

const monitor = (over: Partial<Monitor> = {}): Monitor => ({
  id: 'm', name: 'Shop', url: 'http://127.0.0.1/', client: '', intervalSec: 60, timeoutMs: 1000, failureThreshold: 2,
  paused: false, createdAt: '2026-01-01T00:00:00.000Z', status: 'unknown', consecutiveFailures: 0, lastCheckedAt: null,
  nextCheckAt: null, lastLatencyMs: null, lastStatusCode: null, lastError: null, sslExpiresAt: null, ...over,
});

async function serve(listener: RequestListener, run: (base: string) => Promise<void>) {
  const server = createServer(listener).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  try {
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}

test('private, loopback and metadata addresses are refused, however they are written', async () => {
  const blocked = ['127.0.0.1', '10.0.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '2130706433', '0x7f.1',
    '[::1]', '[::ffff:127.0.0.1]', '[fd00::1]', '[fe80::1]', '[64:ff9b::7f00:1]'];
  for (const host of blocked) {
    await assert.rejects(validateTarget(`http://${host}/`), /blocked/, host);
    await assert.rejects(resolveAddresses(new URL(`http://${host}/`)), /blocked/, host);
  }
  await assert.rejects(resolveAddresses(new URL('http://localhost/')), /blocked/);
  assert.equal(await validateTarget('https://1.1.1.1/x'), 'https://1.1.1.1/x');
});

test('only plain http and https URLs are accepted', async () => {
  for (const url of ['file:///etc/passwd', 'ftp://example.com', 'https://user:pw@example.com', 'nonsense']) {
    await assert.rejects(validateTarget(url), url);
  }
});

test('a probe refuses a private target even if it was stored earlier', async () => {
  let hits = 0;
  await serve((_req, res) => { hits++; res.end('secret'); }, async base => {
    const result = await probe(monitor({ url: base }));
    assert.equal(result.ok, false);
    assert.match(result.error!, /blocked/);
  });
  assert.equal(hits, 0);
});

test('status codes, redirects, loops and timeouts', async () => {
  process.env.MONITOR_ALLOW_PRIVATE = 'true';
  await serve((req, res) => {
    if (req.url === '/ok') res.end('ok');
    else if (req.url === '/moved') res.writeHead(302, { location: '/ok' }).end();
    else if (req.url === '/loop') res.writeHead(302, { location: '/loop' }).end();
    else if (req.url === '/broken') res.writeHead(503).end();
    // anything else never answers
  }, async base => {
    const run = (path: string) => probe(monitor({ url: base + path, timeoutMs: 300 }));
    assert.equal((await run('/ok')).ok, true);
    assert.equal((await run('/moved')).statusCode, 200);
    assert.match((await run('/loop')).error!, /Too many redirects/);
    assert.equal((await run('/broken')).error, 'HTTP 503');
    assert.match((await run('/hang')).error!, /timed out/);
  });
});

test('an incident opens at the threshold, starts at the first failure and closes once', () => {
  const at = (minute: number, ok: boolean): Check => ({
    id: String(minute), monitorId: 'm', checkedAt: new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString(), ok,
    statusCode: ok ? 200 : 500, latencyMs: 1, error: ok ? null : 'HTTP 500', sslExpiresAt: null,
  });
  const checks = [at(0, true), at(1, false), at(2, false), at(3, false), at(4, true), at(5, true)];
  let current = monitor();
  const seen: string[] = [];
  checks.forEach((check, index) => {
    const result = applyCheck(current, check, checks.slice(0, index));
    current = result.monitor;
    if (result.incident) seen.push(`open ${result.incident.startedAt.slice(14, 16)}`);
    if (result.resolveIncident) seen.push(`close ${check.checkedAt.slice(14, 16)}`);
  });
  assert.deepEqual(seen, ['open 01', 'close 04']);
});
