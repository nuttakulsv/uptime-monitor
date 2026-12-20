export type AlertProvider = 'webhook' | 'slack' | 'discord' | 'line';
export type AlertEventType = 'down' | 'recovered' | 'test';
export type AlertDeliveryStatus = 'queued' | 'sending' | 'retry' | 'accepted' | 'failed' | 'cancelled';

export interface AlertChannel {
  id: string; clientId: string; clientName: string; name: string; provider: AlertProvider;
  enabled: boolean; onDown: boolean; onRecovered: boolean; createdAt: string; updatedAt: string;
}
export interface AlertChannelList { channels: AlertChannel[]; keyConfigured: boolean }
export interface AlertDelivery {
  id: string; clientId: string; clientName: string; channelId: string; channelName: string;
  provider: AlertProvider; eventType: AlertEventType; monitorName: string | null; status: AlertDeliveryStatus;
  attempts: number; nextAttemptAt: string | null; createdAt: string; lastAttemptAt: string | null;
  finishedAt: string | null; httpStatus: number | null; error: string | null;
}
export interface AlertMessage {
  eventId: string; clientId: string; clientName: string; monitorId: string | null;
  monitorName: string | null; type: AlertEventType; createdAt: string; message: string;
}
export type ChannelConfig = { url: string } | { token: string; recipientId: string };
export interface AlertClaim {
  id: string; token: string; attempts: number; channelId: string; clientId: string;
  provider: AlertProvider; revision: string; encryptedConfig: string; payload: AlertMessage;
}
export interface AlertOutcome {
  result: 'success' | 'retry' | 'failure'; httpStatus: number | null; error: string | null; retryAfterSec?: number;
}
