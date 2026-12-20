import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Check, Incident, Monitor, MonitorInput, NotificationEvent } from './types';
import { DAY_MS, StoreError } from './store-contract';
import type { ClientScope, CheckClaim, DeliveryClaim, DeliveryResult, MonitorStore, WebhookDelivery } from './store-contract';
import { applyCheck, applyMonitorUpdate } from './transitions';

type Lease = { token: string; expiresAt: number };

interface State {
  monitors: Monitor[];
  checks: Check[];
  incidents: Incident[];
  notifications: NotificationEvent[];
  revisions: Record<string, string>;
  webhookOutbox: WebhookDelivery[];
}

function allowed(scope: ClientScope, clientId?: string | null) {
  return scope === null || (typeof clientId === 'string' && scope.includes(clientId));
}

const file = path.resolve(process.env.MONITOR_DATA_DIR || 'data', 'state.json');

function prune(state: State) {
  const cutoff = Date.now() - 7 * DAY_MS;
  const counts = new Map<string, number>();
  state.checks = state.checks.filter(check => Date.parse(check.checkedAt) >= cutoff).reverse().filter(check => {
    const count = (counts.get(check.monitorId) ?? 0) + 1;
    counts.set(check.monitorId, count);
    return count <= 60_480;
  }).reverse();
  state.incidents = state.incidents.filter(incident => !incident.resolvedAt || Date.parse(incident.resolvedAt) >= cutoff);
  state.notifications = state.notifications.filter(event => Date.parse(event.createdAt) >= cutoff);
  state.webhookOutbox = state.webhookOutbox.filter(delivery => Date.parse(delivery.event.createdAt) >= cutoff);
}

export class JsonStore implements MonitorStore {
  readonly backend = 'json';
  private checkLeases = new Map<string, Lease>();
  private deliveryLeases = new Map<string, Lease>();
  private queue: Promise<unknown> = Promise.resolve();

  private async load(): Promise<State> {
    try {
      const state = JSON.parse(await readFile(file, 'utf8')) as State;
      state.revisions ??= {};
      state.webhookOutbox ??= [];
      for (const monitor of state.monitors) state.revisions[monitor.id] ??= monitor.id;
      prune(state);
      return state;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      return { monitors: [], checks: [], incidents: [], notifications: [], revisions: {}, webhookOutbox: [] };
    }
  }

  private async read() {
    await this.queue;
    return this.load();
  }

  private update<T>(change: (state: State) => T, persist: boolean | ((result: T) => boolean) = true): Promise<T> {
    const operation = this.queue.then(async () => {
      const previousCheckLeases = new Map(this.checkLeases);
      const previousDeliveryLeases = new Map(this.deliveryLeases);
      try {
        const state = await this.load();
        const result = change(state);
        if (typeof persist === 'function' ? !persist(result) : !persist) return result;
        prune(state);
        await mkdir(path.dirname(file), { recursive: true });
        const temporary = `${file}.${randomUUID()}.tmp`;
        try {
          await writeFile(temporary, JSON.stringify(state, null, 2), { mode: 0o600 });
          await rename(temporary, file);
        } finally {
          await unlink(temporary).catch(() => undefined);
        }
        return result;
      } catch (error) {
        this.checkLeases = previousCheckLeases;
        this.deliveryLeases = previousDeliveryLeases;
        throw error;
      }
    });
    this.queue = operation.catch(() => undefined);
    return operation;
  }
  async initialize() {
    await this.read();
  }

  async listMonitors(scope: ClientScope = null) {
    return (await this.read()).monitors.filter(monitor => allowed(scope, monitor.clientId));
  }

  async getMonitor(id: string, scope: ClientScope = null) {
    const state = await this.read();
    const monitor = state.monitors.find(item => item.id === id && allowed(scope, item.clientId));
    return monitor ? { monitor, revision: state.revisions[id] } : null;
  }

  createMonitor(monitor: Monitor, revision: string, scope: ClientScope = null) {
    return this.update(state => {
      if (!allowed(scope, monitor.clientId)) throw new StoreError('Client not found.', 404);
      state.monitors.push(monitor);
      state.revisions[monitor.id] = revision;
      return monitor;
    });
  }

  updateMonitor(id: string, expectedRevision: string, input: MonitorInput, newRevision: string, now: string, scope: ClientScope = null) {
    return this.update(state => {
      const index = state.monitors.findIndex(item => item.id === id && allowed(scope, item.clientId));
      if (index < 0) throw new StoreError('Monitor not found.', 404);
      if (state.revisions[id] !== expectedRevision) throw new StoreError('Monitor changed. Refresh and try again.', 409);
      if (input.clientId !== undefined && input.clientId !== state.monitors[index].clientId) throw new StoreError('Monitor client ownership cannot change.', 400);
      const { monitor, targetChanged } = applyMonitorUpdate(state.monitors[index], { ...input, clientId: state.monitors[index].clientId }, now);
      state.monitors[index] = monitor;
      state.revisions[id] = newRevision;
      if (targetChanged) {
        state.checks = state.checks.filter(item => item.monitorId !== id);
        this.resolveIncidents(state, id, now);
      }
      this.checkLeases.delete(id);
      return monitor;
    });
  }

  deleteMonitor(id: string, now: string, scope: ClientScope = null) {
    return this.update(state => {
      if (!state.monitors.some(item => item.id === id && allowed(scope, item.clientId))) throw new StoreError('Monitor not found.', 404);
      state.monitors = state.monitors.filter(item => item.id !== id);
      state.checks = state.checks.filter(item => item.monitorId !== id);
      this.resolveIncidents(state, id, now);
      delete state.revisions[id];
      this.checkLeases.delete(id);
    });
  }

  private resolveIncidents(state: State, id: string, now: string) {
    for (const incident of state.incidents) {
      if (incident.monitorId === id && !incident.resolvedAt) incident.resolvedAt = now;
    }
  }

  async dashboard(scope: ClientScope = null) {
    const { monitors, checks, incidents, notifications } = await this.read();
    const visible = monitors.filter(monitor => allowed(scope, monitor.clientId));
    const ids = new Set(visible.map(monitor => monitor.id));
    return {
      monitors: visible,
      checks: checks.filter(check => ids.has(check.monitorId) && Date.parse(check.checkedAt) >= Date.now() - DAY_MS),
      incidents: incidents.filter(incident => allowed(scope, incident.clientId)),
      notifications: notifications.filter(event => allowed(scope, event.clientId)),
    };
  }

  async history(id: string, hours: number, scope: ClientScope = null) {
    const state = await this.read();
    if (!state.monitors.some(item => item.id === id && allowed(scope, item.clientId))) throw new StoreError('Monitor not found.', 404);
    return state.checks.filter(item => item.monitorId === id && Date.parse(item.checkedAt) >= Date.now() - hours * 3_600_000);
  }

  private isLeased(leases: Map<string, Lease>, id: string) {
    return (leases.get(id)?.expiresAt ?? 0) > Date.now();
  }

  async listDueMonitorIds(limit: number) {
    const { monitors } = await this.read();
    return monitors
      .filter(item => !item.paused && !this.isLeased(this.checkLeases, item.id) && (!item.nextCheckAt || Date.parse(item.nextCheckAt) <= Date.now()))
      .sort((a, b) => Date.parse(a.nextCheckAt ?? a.createdAt) - Date.parse(b.nextCheckAt ?? b.createdAt))
      .slice(0, limit).map(item => item.id);
  }

  claimCheck(id: string, manual: boolean, scope: ClientScope = null) {
    return this.update(state => {
      const monitor = state.monitors.find(item => item.id === id && allowed(scope, item.clientId));
      if (!monitor) throw new StoreError('Monitor not found.', 404);
      if (this.isLeased(this.checkLeases, id) || (!manual && (monitor.paused || (monitor.nextCheckAt && Date.parse(monitor.nextCheckAt) > Date.now())))) return null;
      const token = randomUUID();
      this.checkLeases.set(id, { token, expiresAt: Date.now() + 60_000 });
      return { monitor, revision: state.revisions[id], token };
    }, false);
  }

  finishCheck(claim: CheckClaim, check: Check, webhookConfigured: boolean) {
    return this.update(state => {
      const id = claim.monitor.id;
      const index = state.monitors.findIndex(item => item.id === id);
      if (index < 0 || state.revisions[id] !== claim.revision || this.checkLeases.get(id)?.token !== claim.token || !this.isLeased(this.checkLeases, id)) {
        throw new StoreError('Monitor changed during check. Try again.', 409);
      }
      const transition = applyCheck(state.monitors[index], check, state.checks);
      state.monitors[index] = transition.monitor;
      state.checks.push(check);
      if (transition.incident) state.incidents.push({ ...transition.incident, clientId: transition.monitor.clientId });
      if (transition.resolveIncident) this.resolveIncidents(state, id, check.checkedAt);
      if (transition.notification) {
        const event = { ...transition.notification, clientId: transition.monitor.clientId };
        state.notifications.push(event);
        if (webhookConfigured) state.webhookOutbox.push({ event, attempts: 0, nextAttemptAt: check.checkedAt });
      }
      this.checkLeases.delete(id);
      return check;
    });
  }

  claimDelivery() {
    return this.update(state => {
      const now = Date.now();
      const item = state.webhookOutbox.find(item => item.attempts < 3 && Date.parse(item.nextAttemptAt) <= now && !this.isLeased(this.deliveryLeases, item.event.id));
      if (!item) return null;
      const token = randomUUID();
      this.deliveryLeases.set(item.event.id, { token, expiresAt: now + 15_000 });
      item.attempts++;
      item.nextAttemptAt = new Date(now + 5000 * 2 ** item.attempts).toISOString();
      return { ...item, token };
    }, result => result !== null);
  }

  finishDelivery(claim: DeliveryClaim, result: DeliveryResult) {
    return this.update(state => {
      const id = claim.event.id;
      const delivery = state.webhookOutbox.find(item => item.event.id === id);
      if (!delivery || this.deliveryLeases.get(id)?.token !== claim.token || !this.isLeased(this.deliveryLeases, id)) throw new StoreError('Webhook delivery claim expired.', 409);
      if (result !== 'retry' || delivery.attempts >= 3) state.webhookOutbox = state.webhookOutbox.filter(item => item.event.id !== id);
      this.deliveryLeases.delete(id);
    });
  }

  prune() {
    return this.update(state => {
      state.webhookOutbox = state.webhookOutbox.filter(item => item.attempts < 3 || this.isLeased(this.deliveryLeases, item.event.id));
      for (const [id, lease] of this.checkLeases) {
        if (lease.expiresAt <= Date.now()) this.checkLeases.delete(id);
      }
      for (const [id, lease] of this.deliveryLeases) {
        if (lease.expiresAt <= Date.now()) this.deliveryLeases.delete(id);
      }
    });
  }
}
