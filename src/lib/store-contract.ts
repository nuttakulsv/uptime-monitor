import type { Check, DashboardData, Monitor, MonitorInput, NotificationEvent } from './types';

export const DAY_MS = 86_400_000;
export type ClientScope = string[] | null;
export type StorageBackend = 'json' | 'postgres';
export type VersionedMonitor = { monitor: Monitor; revision: string };
export type CheckClaim = VersionedMonitor & { token: string };
export type WebhookDelivery = { event: NotificationEvent; attempts: number; nextAttemptAt: string };
export type DeliveryClaim = WebhookDelivery & { token: string };
export type DeliveryResult = 'success' | 'retry' | 'failure';
export type DashboardSnapshot = Pick<DashboardData, 'monitors' | 'checks' | 'incidents' | 'notifications'>;

const storeErrorMarker = Symbol.for('uptime-monitor.store-error');

export class StoreError extends Error {
  readonly [storeErrorMarker] = true;
  constructor(message: string, readonly status = 400) {
    super(message);
    this.name = 'StoreError';
  }
}

export function isStoreError(error: unknown): error is StoreError {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as Partial<StoreError>;
  return candidate[storeErrorMarker] === true
    && typeof candidate.message === 'string'
    && typeof candidate.status === 'number'
    && Number.isInteger(candidate.status)
    && candidate.status >= 400
    && candidate.status <= 599;
}

export interface MonitorStore {
  backend: StorageBackend;
  initialize(): Promise<void>;
  listMonitors(scope?: ClientScope): Promise<Monitor[]>;
  getMonitor(id: string, scope?: ClientScope): Promise<VersionedMonitor | null>;
  createMonitor(monitor: Monitor, revision: string, scope?: ClientScope): Promise<Monitor>;
  updateMonitor(id: string, expectedRevision: string, input: MonitorInput, newRevision: string, now: string, scope?: ClientScope): Promise<Monitor>;
  deleteMonitor(id: string, now: string, scope?: ClientScope): Promise<void>;
  dashboard(scope?: ClientScope): Promise<DashboardSnapshot>;
  history(id: string, hours: number, scope?: ClientScope): Promise<Check[]>;
  listDueMonitorIds(limit: number): Promise<string[]>;
  claimCheck(id: string, manual: boolean, scope?: ClientScope): Promise<CheckClaim | null>;
  finishCheck(claim: CheckClaim, check: Check, webhookConfigured: boolean): Promise<Check>;
  claimDelivery(): Promise<DeliveryClaim | null>;
  finishDelivery(claim: DeliveryClaim, result: DeliveryResult): Promise<void>;
  prune(): Promise<void>;
}
