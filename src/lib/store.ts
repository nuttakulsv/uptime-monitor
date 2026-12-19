import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Check, Incident, Monitor, NotificationEvent } from './types';

export const DAY_MS = 86_400_000;
export interface WebhookDelivery {
  event: NotificationEvent;
  attempts: number;
  nextAttemptAt: string;
}

interface State {
  monitors: Monitor[];
  checks: Check[];
  incidents: Incident[];
  notifications: NotificationEvent[];
  revisions: Record<string, string>;
  webhookOutbox: WebhookDelivery[];
}

export interface MonitorStore {
  read(): Promise<State>;
  update<T>(change: (state: State) => T): Promise<T>;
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

class JsonStore implements MonitorStore {
  private queue: Promise<unknown> = Promise.resolve();

  private async load(): Promise<State> {
    try {
      const state = JSON.parse(await readFile(file, 'utf8')) as State;
      state.revisions ??= {};
      state.webhookOutbox ??= [];
      prune(state);
      return state;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      return { monitors: [], checks: [], incidents: [], notifications: [], revisions: {}, webhookOutbox: [] };
    }
  }

  async read() {
    await this.queue;
    return this.load();
  }

  update<T>(change: (state: State) => T): Promise<T> {
    const operation = this.queue.then(async () => {
      const state = await this.load();
      const result = change(state);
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
    });
    this.queue = operation.catch(() => undefined);
    return operation;
  }
}

const globalState = globalThis as typeof globalThis & { uptimeMonitorStore?: MonitorStore };
export const store = globalState.uptimeMonitorStore ??= new JsonStore();
