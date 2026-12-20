import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { resolveAddresses } from './probe';
import { StoreError } from './store-contract';
import type { AlertProvider, ChannelConfig } from './notification-types';

function notificationKey() {
  const value = process.env.MONITOR_CHANNEL_KEY;
  if (!value || !/^[A-Za-z0-9+/]{43}=$/.test(value)) return null;
  const key = Buffer.from(value, 'base64');
  return key.length === 32 && key.toString('base64') === value ? key : null;
}

export function notificationKeyConfigured() { return notificationKey() !== null; }

function requiredKey() {
  const key = notificationKey();
  if (!key) throw new StoreError('Channel encryption key is unavailable.', 503);
  return key;
}

export function allowPrivateWebhook(provider: AlertProvider) {
  return provider === 'webhook' && process.env.MONITOR_ALLOW_PRIVATE_WEBHOOKS === 'true';
}

export function channelDestination(provider: AlertProvider, config: ChannelConfig): URL {
  const invalid = () => new StoreError('Destination is not allowed.');
  if (provider === 'line') {
    if (!('token' in config) || typeof config.token !== 'string' || !/^[A-Za-z0-9+/_=.-]{1,4096}$/.test(config.token)
      || typeof config.recipientId !== 'string' || !/^[UCR][a-fA-F0-9]{32}$/.test(config.recipientId)) throw invalid();
    return new URL('https://api.line.me/v2/bot/message/push');
  }
  if (!('url' in config) || typeof config.url !== 'string' || config.url.length > 4096) throw invalid();
  let url: URL;
  try { url = new URL(config.url); } catch { throw invalid(); }
  if (url.username || url.password || url.hash || config.url.includes('#')) throw invalid();
  if (url.protocol !== 'https:' && !(allowPrivateWebhook(provider) && url.protocol === 'http:')) throw invalid();
  if (provider === 'slack') {
    if (url.hostname !== 'hooks.slack.com' || url.port || url.search || !/^\/services\/[A-Za-z0-9]+\/[A-Za-z0-9]+\/[A-Za-z0-9_-]+$/.test(url.pathname)) throw invalid();
  }
  if (provider === 'discord') {
    if (url.hostname !== 'discord.com' || url.port || url.search || !/^\/api\/(?:v10\/)?webhooks\/[0-9]+\/[A-Za-z0-9_-]+$/.test(url.pathname)) throw invalid();
  }
  if (!['webhook','slack','discord'].includes(provider)) throw invalid();
  return url;
}

export async function validateChannelConfig(provider: AlertProvider, value: unknown): Promise<ChannelConfig> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new StoreError('Enter a valid channel configuration.');
  const input = value as Record<string, unknown>;
  const config = provider === 'line' ? { token: input.token, recipientId: input.recipientId } : { url: input.url };
  const url = channelDestination(provider, config as ChannelConfig);
  try {
    await resolveAlertDestination(url, provider, AbortSignal.timeout(5000));
  } catch {
    throw new StoreError('Destination could not be validated.');
  }
  return provider === 'line' ? config as ChannelConfig : {url:url.toString()};
}

export async function resolveAlertDestination(url: URL, provider: AlertProvider, signal: AbortSignal) {
  signal.throwIfAborted();
  let onAbort: () => void = () => {};
  try {
    return await Promise.race([
      resolveAddresses(url, allowPrivateWebhook(provider)),
      new Promise<never>((_, reject) => {
        onAbort = () => reject(signal.reason);
        signal.addEventListener('abort', onAbort, {once:true});
      }),
    ]);
  } finally { signal.removeEventListener('abort', onAbort); }
}

function aad(channelId: string, clientId: string, provider: AlertProvider) {
  return Buffer.from(JSON.stringify(['pulsewatch-channel-v1',channelId,clientId,provider]));
}

export function encryptChannelConfig(config: ChannelConfig, channelId: string, clientId: string, provider: AlertProvider): string {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', requiredKey(), nonce);
  cipher.setAAD(aad(channelId,clientId,provider));
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(config),'utf8'), cipher.final()]);
  return ['v1',nonce.toString('base64'),cipher.getAuthTag().toString('base64'),encrypted.toString('base64')].join('.');
}

export function decryptChannelConfig(ciphertext: string, channelId: string, clientId: string, provider: AlertProvider): ChannelConfig {
  try {
    const [version, nonce, tag, encrypted, ...extra] = ciphertext.split('.');
    if (version !== 'v1' || !nonce || !tag || !encrypted || extra.length) throw new Error();
    const nonceBuffer = Buffer.from(nonce,'base64'), tagBuffer = Buffer.from(tag,'base64');
    if (nonceBuffer.length !== 12 || tagBuffer.length !== 16) throw new Error();
    const decipher = createDecipheriv('aes-256-gcm',requiredKey(),nonceBuffer);
    decipher.setAAD(aad(channelId,clientId,provider));
    decipher.setAuthTag(tagBuffer);
    return JSON.parse(Buffer.concat([decipher.update(Buffer.from(encrypted,'base64')),decipher.final()]).toString('utf8')) as ChannelConfig;
  } catch { throw new StoreError('Channel configuration is unavailable.',503); }
}
