import { randomUUID } from 'node:crypto';
import { store } from './store';
import { StoreError, type ClientScope } from './store-contract';
import { validateTarget } from './probe';
import type { Monitor, MonitorInput } from './types';

export class ApiError extends StoreError {}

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
  if (input.clientId !== undefined && (typeof input.clientId !== 'string' || !input.clientId.trim() || input.clientId.length > 256)) throw new ApiError('Client ID is invalid.');
  if (typeof input.paused !== 'boolean') throw new ApiError('Paused must be a boolean.');
  return {
    name: string(input.name, 'Name', 120),
    url,
    client: store.backend === 'postgres' ? base.client : string(input.client, 'Client', 120, false),
    clientId: input.clientId,
    intervalSec: number(input.intervalSec, 'Interval', 10, 86400),
    timeoutMs: number(input.timeoutMs, 'Timeout', 1000, 30000),
    failureThreshold: number(input.failureThreshold, 'Failure threshold', 1, 5),
    paused: input.paused,
  };
}

export async function getMonitor(id: string, scope: ClientScope = null) {
  const result = await store.getMonitor(id, scope);
  if (!result) throw new ApiError('Monitor not found.', 404);
  return result.monitor;
}

export async function createMonitor(value: unknown, scope: ClientScope = null) {
  const input = await validate(value);
  const now = new Date().toISOString();
  const monitor: Monitor = {
    ...input, id: randomUUID(), createdAt: now, status: 'unknown', consecutiveFailures: 0,
    lastCheckedAt: null, nextCheckAt: input.paused ? null : now, lastLatencyMs: null,
    lastStatusCode: null, lastError: null, sslExpiresAt: null,
  };
  return store.createMonitor(monitor, randomUUID(), scope);
}

export async function updateMonitor(id: string, value: unknown, scope: ClientScope = null) {
  const snapshot = await store.getMonitor(id, scope);
  if (!snapshot) throw new ApiError('Monitor not found.', 404);
  const input = await validate(value, snapshot.monitor);
  return store.updateMonitor(id, snapshot.revision, input, randomUUID(), new Date().toISOString(), scope);
}

export async function deleteMonitor(id: string, scope: ClientScope = null) {
  await store.deleteMonitor(id, new Date().toISOString(), scope);
}

export async function history(id: string, hours: number, scope: ClientScope = null) {
  await getMonitor(id, scope);
  if (!Number.isFinite(hours) || hours < 1 || hours > 168) throw new ApiError('Hours must be between 1 and 168.');
  return store.history(id, hours, scope);
}
