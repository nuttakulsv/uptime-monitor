import { randomUUID } from 'node:crypto';
import type { Check, Incident, Monitor, MonitorInput, NotificationEvent } from './types';

export function applyMonitorUpdate(monitor: Monitor, input: MonitorInput, now: string): { monitor: Monitor; targetChanged: boolean } {
  const targetChanged = monitor.url !== input.url;
  const updated: Monitor = { ...monitor, ...input, nextCheckAt: input.paused ? null : now };
  if (targetChanged) {
    Object.assign(updated, {
      status: 'unknown', consecutiveFailures: 0, lastCheckedAt: null, lastLatencyMs: null,
      lastStatusCode: null, lastError: null, sslExpiresAt: null,
    });
  }
  return { monitor: updated, targetChanged };
}

export function applyCheck(monitor: Monitor, check: Check, previousChecks: Check[]): {
  monitor: Monitor; incident: Incident | null; resolveIncident: boolean; notification: NotificationEvent | null;
} {
  const current: Monitor = {
    ...monitor,
    lastCheckedAt: check.checkedAt,
    nextCheckAt: monitor.paused ? null : new Date(Date.parse(check.checkedAt) + monitor.intervalSec * 1000).toISOString(),
    lastStatusCode: check.statusCode,
    lastLatencyMs: check.latencyMs,
    lastError: check.error,
  };
  if (check.ok || check.sslExpiresAt) current.sslExpiresAt = check.sslExpiresAt;
  let incident: Incident | null = null;
  let resolveIncident = false;
  let notification: NotificationEvent | null = null;
  if (check.ok) {
    current.consecutiveFailures = 0;
    if (current.status === 'down') {
      resolveIncident = true;
      notification = {
        id: randomUUID(), monitorId: current.id, monitorName: current.name, type: 'recovered',
        createdAt: check.checkedAt, message: `${current.name} recovered.`,
      };
    }
    current.status = 'up';
  } else {
    current.consecutiveFailures++;
    if (current.consecutiveFailures >= current.failureThreshold && current.status !== 'down') {
      current.status = 'down';
      const reason = check.error ?? 'Check failed.';
      let startedAt = check.checkedAt;
      let remainingFailures = current.consecutiveFailures - 1;
      for (let index = previousChecks.length - 1; index >= 0 && remainingFailures > 0; index--) {
        const previous = previousChecks[index];
        if (previous.monitorId !== current.id) continue;
        if (previous.ok) break;
        startedAt = previous.checkedAt;
        remainingFailures--;
      }
      incident = {
        id: randomUUID(), monitorId: current.id, monitorName: current.name, startedAt,
        resolvedAt: null, reason,
      };
      notification = {
        id: randomUUID(), monitorId: current.id, monitorName: current.name, type: 'down',
        createdAt: check.checkedAt, message: `${current.name} is down: ${reason}`,
      };
    }
  }
  return { monitor: current, incident, resolveIncident, notification };
}
