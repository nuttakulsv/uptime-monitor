import { lookup } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { TLSSocket } from 'node:tls';
import ipaddr from 'ipaddr.js';
import type { Check, Monitor } from './types';

export function parseMonitorUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('Enter a valid HTTP or HTTPS URL.');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Use an HTTP or HTTPS URL without embedded credentials.');
  }
  return url;
}

function isPublicAddress(address: string): boolean {
  try {
    const parsed = ipaddr.process(address);
    return parsed.range() === 'unicast' && (parsed.kind() === 'ipv4' || (parsed as ipaddr.IPv6).match(ipaddr.parse('2000::') as ipaddr.IPv6, 3));
  } catch {
    return false;
  }
}

export class DestinationBlockedError extends Error {
  constructor() { super('Private or reserved IP addresses are blocked.'); this.name = 'DestinationBlockedError'; }
}

export async function resolveAddresses(url: URL, allowPrivate = process.env.MONITOR_ALLOW_PRIVATE === 'true') {
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  const family = isIP(hostname);
  const addresses = family ? [{ address: hostname, family }] : await lookup(hostname, { all: true });
  if (!addresses.length) throw new Error('DNS returned no addresses.');
  if (!allowPrivate && addresses.some(({ address }) => !isPublicAddress(address))) {
    throw new DestinationBlockedError();
  }
  return addresses;
}

export async function validateTarget(value: string) {
  const url = parseMonitorUrl(value);
  if (process.env.MONITOR_ALLOW_PRIVATE !== 'true' && isIP(url.hostname.replace(/^\[|\]$/g, '')) && !isPublicAddress(url.hostname.replace(/^\[|\]$/g, ''))) {
    throw new Error('Private or reserved IP addresses are blocked.');
  }
  return url.toString();
}

interface ProbeResponse {
  statusCode: number;
  redirect?: string;
  sslExpiresAt: string | null;
}

async function requestUrl(url: URL, signal: AbortSignal): Promise<ProbeResponse> {
  const addresses = await resolveAddresses(url);
  let failure: unknown;
  for (const address of addresses) {
    signal.throwIfAborted();
    try {
      return await requestAddress(url, address, signal);
    } catch (error) {
      failure = error;
    }
  }
  throw failure;
}

function requestAddress(url: URL, address: { address: string; family: number }, signal: AbortSignal): Promise<ProbeResponse> {

  return new Promise((resolve, reject) => {
    const request = (url.protocol === 'https:' ? httpsRequest : httpRequest)(url, {
      method: 'GET',
      signal,
      agent: false,
      family: address.family,
      lookup: (_hostname, _options, callback) => callback(null, address.address, address.family),
      headers: { 'User-Agent': 'Local-Uptime-Monitor/1.0', Accept: '*/*' },
    }, response => {
      const socket = response.socket;
      const certificate = socket instanceof TLSSocket ? socket.getPeerCertificate() : null;
      const expires = certificate?.valid_to ? new Date(certificate.valid_to) : null;
      const sslExpiresAt = expires && !Number.isNaN(expires.getTime()) ? expires.toISOString() : null;
      resolve({
        statusCode: response.statusCode ?? 0,
        redirect: response.headers.location,
        sslExpiresAt,
      });
      response.destroy();
    });
    request.on('error', reject);
    request.end();
  });
}

export async function probe(monitor: Monitor): Promise<Omit<Check, 'id' | 'monitorId' | 'checkedAt'>> {
  const started = performance.now();
  const signal = AbortSignal.timeout(monitor.timeoutMs);
  let sslExpiresAt: string | null = null;
  let statusCode: number | null = null;
  try {
    let url = parseMonitorUrl(monitor.url);
    for (let redirects = 0; redirects <= 5; redirects++) {
      const response = await Promise.race([
        requestUrl(url, signal),
        new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })),
      ]);
      statusCode = response.statusCode;
      sslExpiresAt ??= response.sslExpiresAt;
      if ([301, 302, 303, 307, 308].includes(response.statusCode) && response.redirect) {
        if (redirects === 5) throw new Error('Too many redirects (maximum 5).');
        url = parseMonitorUrl(new URL(response.redirect, url).href);
        continue;
      }
      const ok = response.statusCode >= 200 && response.statusCode < 300;
      return {
        ok,
        statusCode,
        latencyMs: Math.round(performance.now() - started),
        error: ok ? null : `HTTP ${response.statusCode}`,
        sslExpiresAt,
      };
    }
    throw new Error('Too many redirects.');
  } catch (error) {
    return {
      ok: false,
      statusCode,
      latencyMs: Math.round(performance.now() - started),
      error: signal.aborted ? `Request timed out after ${monitor.timeoutMs} ms.` : error instanceof Error ? error.message : String(error),
      sslExpiresAt,
    };
  }
}
