export type UserRole = 'admin' | 'operator' | 'viewer';
export interface Actor { id: string; email: string; role: UserRole; clientIds: string[] }
export interface ClientRecord { id: string; name: string; slaTarget: number; createdAt: string }
export interface UserRecord extends Actor { enabled: boolean; createdAt: string }
export interface AuthState {
  user: Actor | null; clients: ClientRecord[]; setupRequired: boolean; setupAllowed: boolean; databaseConfigured: boolean;
}
export interface SlaRow {
  clientId: string; clientName: string; slaTarget: number; sampleCount: number; successfulSamples: number;
  uptimePercent: number | null; avgLatencyMs: number | null; p95LatencyMs: number | null;
  incidentCount: number; targetMet: boolean | null;
}
export interface SlaReport {
  from: string; to: string; rows: SlaRow[];
  total: { sampleCount: number; successfulSamples: number; uptimePercent: number | null; incidentCount: number };
  unassignedIncidentCount: number;
}
