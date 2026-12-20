import { randomUUID } from 'node:crypto';
import { probe } from './probe';
import { store } from './store';
import { ApiError } from './monitors';
import { isStoreError, type ClientScope } from './store-contract';
import type { Check, NotificationEvent } from './types';
import { notificationKeyConfigured } from './notification-security';
import { claimAlertDelivery, isAlertClaimCurrent, finishAlertDelivery } from './notification-store';
import { sendAlert } from './notification-transport';

const MAX_CONCURRENT = 5;
interface SchedulerState {
  running: Map<string, Promise<Check>>;
  timer?: ReturnType<typeof setInterval>;
  ticking?: Promise<void>;
  delivering?: Promise<void>;
  deliveringAlerts?: Promise<void>;
  stopping?: boolean;
  lastPruneAt?: number;
}

const globals = globalThis as typeof globalThis & { uptimeMonitorScheduler?: SchedulerState };
const scheduler: SchedulerState = globals.uptimeMonitorScheduler ??= { running: new Map() };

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

function deliverWebhooks() {
  if (scheduler.delivering || scheduler.stopping || !process.env.MONITOR_WEBHOOK_URL) return;
  scheduler.delivering = drainWebhooks().finally(() => { scheduler.delivering = undefined; });
}

async function drainWebhooks() {
  try {
    while (!scheduler.stopping && process.env.MONITOR_WEBHOOK_URL) {
      const delivery = await store.claimDelivery();
      if (!delivery) break;
      const result = await sendWebhook(delivery.event);
      await store.finishDelivery(delivery, result);
      if (result === 'failure' || (result === 'retry' && delivery.attempts >= 3)) {
        console.error('Webhook delivery failed for event', delivery.event.id);
      }
    }
  } catch (error) {
    console.error('Webhook queue failed', error);
  }
}

function deliverAlerts() {
  if (scheduler.deliveringAlerts || scheduler.stopping || store.backend !== 'postgres' || !notificationKeyConfigured()) return;
  scheduler.deliveringAlerts = drainAlerts().finally(() => { scheduler.deliveringAlerts = undefined; });
}

async function drainAlerts() {
  try {
    while (!scheduler.stopping && notificationKeyConfigured()) {
      const claim = await claimAlertDelivery();
      if (!claim) break;
      if (!await isAlertClaimCurrent(claim)) continue;
      const outcome = await sendAlert(claim);
      await finishAlertDelivery(claim, outcome);
    }
  } catch {
    console.error('Client alert queue failed.');
  }
}

async function execute(id: string, manual: boolean, scope: ClientScope): Promise<Check> {
  const claim = await store.claimCheck(id, manual, scope);
  if (!claim) throw new ApiError('Monitor is busy or no longer due. Try again shortly.', 409);
  const result = await probe(claim.monitor);
  const check: Check = { ...result, id: randomUUID(), monitorId: id, checkedAt: new Date().toISOString() };
  await store.finishCheck(claim, check, Boolean(process.env.MONITOR_WEBHOOK_URL));
  if (scheduler.timer) { deliverWebhooks(); deliverAlerts(); }
  return check;
}

export function runCheck(id: string, manual = true, scope: ClientScope = null): Promise<Check> {
  if (scheduler.stopping) return Promise.reject(new ApiError('Scheduler is stopping. Try again shortly.', 503));
  const existing = scheduler.running.get(id);
  if (existing) return existing;
  if (scheduler.running.size >= MAX_CONCURRENT) {
    return Promise.reject(new ApiError('All check slots are busy. Try again shortly.', 429));
  }
  const operation = execute(id, manual, scope).finally(() => scheduler.running.delete(id));
  scheduler.running.set(id, operation);
  return operation;
}

function tick() {
  if (scheduler.ticking || scheduler.stopping) return;
  scheduler.ticking = scheduleChecks().finally(() => { scheduler.ticking = undefined; });
}

async function scheduleChecks() {
  deliverWebhooks();
  deliverAlerts();
  try {
    if (Date.now() - (scheduler.lastPruneAt ?? 0) >= 300_000) {
      await store.prune();
      scheduler.lastPruneAt = Date.now();
    }
    const slots = MAX_CONCURRENT - scheduler.running.size;
    if (slots <= 0) return;
    const due = await store.listDueMonitorIds(slots);
    for (const id of due) {
      if (scheduler.stopping) break;
      if (scheduler.running.has(id)) continue;
      void runCheck(id, false).catch(error => {
        if (!isStoreError(error)) console.error('Monitor check failed', error);
      });
    }
  } catch (error) {
    console.error('Monitor scheduler failed', error);
  }
}

export function startScheduler(keepAlive = false) {
  if (scheduler.timer) return;
  scheduler.stopping = false;
  scheduler.timer = setInterval(tick, 5000);
  if (!keepAlive) scheduler.timer.unref();
  tick();
}

export async function stopScheduler() {
  scheduler.stopping = true;
  if (scheduler.timer) clearInterval(scheduler.timer);
  scheduler.timer = undefined;
  await scheduler.ticking;
  await Promise.allSettled(scheduler.running.values());
  await Promise.all([scheduler.delivering, scheduler.deliveringAlerts]);
}
