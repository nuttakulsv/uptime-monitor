export type MonitorStatus = 'unknown' | 'up' | 'down';

export interface MonitorInput {
  name: string;
  url: string;
  client: string;
  clientId?: string;
  intervalSec: number;
  timeoutMs: number;
  failureThreshold: number;
  paused: boolean;
}

export interface Monitor extends MonitorInput {
  id: string;
  createdAt: string;
  status: MonitorStatus;
  consecutiveFailures: number;
  lastCheckedAt: string | null;
  nextCheckAt: string | null;
  lastLatencyMs: number | null;
  lastStatusCode: number | null;
  lastError: string | null;
  sslExpiresAt: string | null;
}

export interface Check {
  id: string;
  monitorId: string;
  checkedAt: string;
  ok: boolean;
  statusCode: number | null;
  latencyMs: number | null;
  error: string | null;
  sslExpiresAt: string | null;
}

export interface Incident {
  id: string;
  monitorId: string;
  monitorName: string;
  clientId?: string | null;
  startedAt: string;
  resolvedAt: string | null;
  reason: string;
}

export interface NotificationEvent {
  id: string;
  monitorId: string;
  monitorName: string;
  clientId?: string | null;
  type: 'down' | 'recovered';
  createdAt: string;
  message: string;
}

export interface DashboardData {
  monitors: Monitor[];
  checks: Check[];
  incidents: Incident[];
  notifications: NotificationEvent[];
  serverTime: string;
  webhookConfigured: boolean;
  storageBackend?: 'json' | 'postgres';
}
