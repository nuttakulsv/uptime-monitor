import { JsonStore } from './json-store';
import { PostgresStore } from './postgres-store';
import type { MonitorStore } from './store-contract';

export { DAY_MS } from './store-contract';

const globalState = globalThis as typeof globalThis & { uptimeMonitorStore?: MonitorStore };
export const store = globalState.uptimeMonitorStore ??= process.env.DATABASE_URL
  ? new PostgresStore()
  : new JsonStore();
