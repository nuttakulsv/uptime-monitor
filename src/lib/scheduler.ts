import { randomUUID } from 'node:crypto';
import { probe } from './probe';
import { store } from './store';
import { ApiError } from './monitors';
import type { Check, NotificationEvent } from './types';

const MAX_CONCURRENT = 5;
interface SchedulerState {
  running: Map<string, Promise<Check>>;
  timer?: ReturnType<typeof setInterval>;
  ticking: boolean;
  delivering: boolean;
}

const globals = globalThis as typeof globalThis & { uptimeMonitorScheduler?: SchedulerState };
const scheduler: SchedulerState = globals.uptimeMonitorScheduler ??= { running: new Map(), ticking: false, delivering: false };

async function sendWebhook(event: NotificationEvent): Promise<'success' | 'retry' | 'failure'> {
  const webhook = process.env.MONITOR_WEBHOOK_URL;
  if (!webhook) return 'failure';
  try {
    const response = await fetch(webhook, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': event.id },
      body: JSON.stringify(event),
      signal: AbortSignal.timeout(5000),
      redirect: 'error',
    });
    await response.body?.cancel();
    if (response.ok) return 'success';
    return response.status >= 500 || response.status === 429 ? 'retry' : 'failure';
  } catch {
    return 'retry';
  }
}

async function deliverWebhooks() {
  if (scheduler.delivering) return;
  scheduler.delivering = true;
  try {
    const state = await store.read();
    for (const pending of state.webhookOutbox) {
      if (Date.parse(pending.nextAttemptAt) > Date.now()) continue;
      const delivery = await store.update(draft => {
        const current = draft.webhookOutbox.find(item => item.event.id === pending.event.id);
        if (!current) return null;
        if (!process.env.MONITOR_WEBHOOK_URL || current.attempts >= 3) {
          draft.webhookOutbox = draft.webhookOutbox.filter(item => item.event.id !== pending.event.id);
          return null;
        }
        current.attempts++;
        current.nextAttemptAt = new Date(Date.now() + 5000 * 2 ** current.attempts).toISOString();
        return current;
      });
      if (!delivery) continue;
      const result = await sendWebhook(delivery.event);
      if (result === 'retry' && delivery.attempts < 3) continue;
      await store.update(draft => {
        draft.webhookOutbox = draft.webhookOutbox.filter(item => item.event.id !== delivery.event.id);
      });
      if (result !== 'success') console.error('Webhook delivery failed for event', delivery.event.id);
    }
  } catch (error) {
    console.error('Webhook queue failed', error);
  } finally {
    scheduler.delivering = false;
  }
}

async function execute(id: string, manual: boolean): Promise<Check> {
  const state = await store.read();
  const monitor = state.monitors.find(item => item.id === id);
  if (!monitor) throw new ApiError('Monitor not found.', 404);
  if (!manual && monitor.paused) throw new ApiError('Monitor paused.', 409);
  const revision = state.revisions[id];
  const result = await probe(monitor);
  const check: Check = { ...result, id: randomUUID(), monitorId: id, checkedAt: new Date().toISOString() };
  let notification: NotificationEvent | null = null;

  await store.update(draft => {
    const current = draft.monitors.find(item => item.id === id);
    if (!current || draft.revisions[id] !== revision) throw new ApiError('Monitor changed during check. Try again.', 409);
    draft.checks.push(check);
    current.lastCheckedAt = check.checkedAt;
    current.nextCheckAt = current.paused ? null : new Date(Date.parse(check.checkedAt) + current.intervalSec * 1000).toISOString();
    current.lastStatusCode = check.statusCode;
    current.lastLatencyMs = check.latencyMs;
    current.lastError = check.error;
    if (check.ok || check.sslExpiresAt) current.sslExpiresAt = check.sslExpiresAt;

    if (check.ok) {
      current.consecutiveFailures = 0;
      if (current.status === 'down') {
        for (const incident of draft.incidents) {
          if (incident.monitorId === id && !incident.resolvedAt) incident.resolvedAt = check.checkedAt;
        }
        notification = {
          id: randomUUID(), monitorId: id, monitorName: current.name, type: 'recovered',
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
        let remainingFailures = current.consecutiveFailures;
        for (let index = draft.checks.length - 1; index >= 0 && remainingFailures > 0; index--) {
          const previous = draft.checks[index];
          if (previous.monitorId !== id) continue;
          if (previous.ok) break;
          startedAt = previous.checkedAt;
          remainingFailures--;
        }
        draft.incidents.push({
          id: randomUUID(), monitorId: id, monitorName: current.name, startedAt,
          resolvedAt: null, reason,
        });
        notification = {
          id: randomUUID(), monitorId: id, monitorName: current.name, type: 'down',
          createdAt: check.checkedAt, message: `${current.name} is down: ${reason}`,
        };
      }
    }
    if (notification) {
      draft.notifications.push(notification);
      if (process.env.MONITOR_WEBHOOK_URL) {
        draft.webhookOutbox.push({ event: notification, attempts: 0, nextAttemptAt: check.checkedAt });
      }
    }
  });

  if (notification) void deliverWebhooks();
  return check;
}

export function runCheck(id: string, manual = true): Promise<Check> {
  const existing = scheduler.running.get(id);
  if (existing) return existing;
  if (scheduler.running.size >= MAX_CONCURRENT) {
    return Promise.reject(new ApiError('All check slots are busy. Try again shortly.', 429));
  }
  const operation = execute(id, manual).finally(() => scheduler.running.delete(id));
  scheduler.running.set(id, operation);
  return operation;
}

async function tick() {
  if (scheduler.ticking) return;
  scheduler.ticking = true;
  void deliverWebhooks();
  try {
    const state = await store.read();
    const due = state.monitors
      .filter(monitor => !monitor.paused && !scheduler.running.has(monitor.id) && (!monitor.nextCheckAt || Date.parse(monitor.nextCheckAt) <= Date.now()))
      .sort((a, b) => Date.parse(a.nextCheckAt ?? a.createdAt) - Date.parse(b.nextCheckAt ?? b.createdAt));
    for (const monitor of due.slice(0, MAX_CONCURRENT - scheduler.running.size)) {
      void runCheck(monitor.id, false).catch(error => {
        if (!(error instanceof ApiError)) console.error('Monitor check failed', error);
      });
    }
  } catch (error) {
    console.error('Monitor scheduler failed', error);
  } finally {
    scheduler.ticking = false;
  }
}

export function startScheduler() {
  if (scheduler.timer) return;
  scheduler.timer = setInterval(() => void tick(), 5000);
  scheduler.timer.unref();
  void tick();
}
