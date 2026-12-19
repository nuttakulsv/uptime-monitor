import { randomUUID } from 'node:crypto';
import { store, DAY_MS } from './store';
import { validateTarget } from './probe';
import type { Monitor, MonitorInput } from './types';

export class ApiError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

function string(value: unknown, label: string, max: number, required = true) {
  if (typeof value !== 'string' || value.trim().length > max || (required && !value.trim())) {
    throw new ApiError(`${label} must be ${required ? 'a nonempty ' : 'a ' }string of up to ${max} characters.`);
  }
  return value.trim();
}

function number(value: unknown, label: string, min: number, max: number) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new ApiError(`${label} must be a whole number between ${min} and ${max}.`);
  }
  return value;
}

const defaults: MonitorInput = {
  name: '', url: '', client: '', intervalSec: 60, timeoutMs: 10000, failureThreshold: 2, paused: false,
};

async function validate(value: unknown, base: MonitorInput = defaults): Promise<MonitorInput> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ApiError('Enter a valid monitor object.');
  const input = { ...base, ...value } as MonitorInput;
  let url: string;
  try {
    url = input.url === base.url && base.url ? base.url : await validateTarget(string(input.url, 'URL', 2048));
  } catch (error) {
    throw new ApiError(error instanceof Error ? error.message : 'Invalid URL.');
  }
  if (typeof input.paused !== 'boolean') throw new ApiError('Paused must be a boolean.');
  return {
    name: string(input.name, 'Name', 120),
    url,
    client: string(input.client, 'Client', 120, false),
    intervalSec: number(input.intervalSec, 'Interval', 10, 86400),
    timeoutMs: number(input.timeoutMs, 'Timeout', 1000, 30000),
    failureThreshold: number(input.failureThreshold, 'Failure threshold', 1, 5),
    paused: input.paused,
  };
}

export async function getMonitor(id: string) {
  const { monitors } = await store.read();
  const monitor = monitors.find(item => item.id === id);
  if (!monitor) throw new ApiError('Monitor not found.', 404);
  return monitor;
}

export async function createMonitor(value: unknown) {
  const input = await validate(value);
  return store.update(state => {
    const now = new Date().toISOString();
    const monitor: Monitor = {
      ...input, id: randomUUID(), createdAt: now, status: 'unknown', consecutiveFailures: 0,
      lastCheckedAt: null, nextCheckAt: input.paused ? null : now, lastLatencyMs: null,
      lastStatusCode: null, lastError: null, sslExpiresAt: null,
    };
    state.monitors.push(monitor);
    state.revisions[monitor.id] = randomUUID();
    return monitor;
  });
}

export async function updateMonitor(id: string, value: unknown) {
  const snapshot = await store.read();
  const base = snapshot.monitors.find(item => item.id === id);
  if (!base) throw new ApiError('Monitor not found.', 404);
  const revision = snapshot.revisions[id];
  const input = await validate(value, base);
  return store.update(state => {
    const monitor = state.monitors.find(item => item.id === id);
    if (!monitor) throw new ApiError('Monitor not found.', 404);
    if (state.revisions[id] !== revision) throw new ApiError('Monitor changed. Refresh and try again.', 409);
    const targetChanged = monitor.url !== input.url;
    Object.assign(monitor, input);
    if (targetChanged) {
      // A changed URL represents a new target, so discard the old target's health.
      Object.assign(monitor, { status: 'unknown', consecutiveFailures: 0, lastCheckedAt: null, lastLatencyMs: null, lastStatusCode: null, lastError: null, sslExpiresAt: null });
      state.checks = state.checks.filter(item => item.monitorId !== id);
      for (const incident of state.incidents) {
        if (incident.monitorId === id && !incident.resolvedAt) incident.resolvedAt = new Date().toISOString();
      }
    }
    monitor.nextCheckAt = monitor.paused ? null : new Date().toISOString();
    state.revisions[id] = randomUUID();
    return monitor;
  });
}

export async function deleteMonitor(id: string) {
  await store.update(state => {
    if (!state.monitors.some(monitor => monitor.id === id)) throw new ApiError('Monitor not found.', 404);
    state.monitors = state.monitors.filter(item => item.id !== id);
    state.checks = state.checks.filter(item => item.monitorId !== id);
    for (const incident of state.incidents) {
      if (incident.monitorId === id && !incident.resolvedAt) incident.resolvedAt = new Date().toISOString();
    }
    delete state.revisions[id];
  });
}

export async function history(id: string, hours: number) {
  await getMonitor(id);
  if (!Number.isFinite(hours) || hours < 1 || hours > 168) throw new ApiError('Hours must be between 1 and 168.');
  const cutoff = Date.now() - hours / 24 * DAY_MS;
  return (await store.read()).checks.filter(item => item.monitorId === id && Date.parse(item.checkedAt) >= cutoff);
}
