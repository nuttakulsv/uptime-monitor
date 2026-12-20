import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { IncomingHttpHeaders } from 'node:http';
import { channelDestination, decryptChannelConfig, resolveAlertDestination } from './notification-security';
import { DestinationBlockedError } from './probe';
import type { AlertClaim, AlertOutcome, ChannelConfig } from './notification-types';

function truncate(text: string, limit: number) { return text.slice(0,limit).replace(/[\uD800-\uDBFF]$/,''); }

export function buildAlertRequest(claim: AlertClaim, config: ChannelConfig) {
  const url = channelDestination(claim.provider,config);
  const headers: Record<string,string> = {'Content-Type':'application/json'};
  let body: unknown;
  const {clientName, type, createdAt, message} = claim.payload;
  const text = `Pulsewatch · ${clientName} · ${type.toUpperCase()}
${createdAt}
${message}`;
  switch (claim.provider) {
    case 'webhook':
      headers['Idempotency-Key'] = claim.id;
      body = claim.payload;
      break;
    case 'slack':
      body = {text:truncate(text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;'),3000),mrkdwn:false,link_names:0,unfurl_links:false,unfurl_media:false};
      break;
    case 'discord':
      body = {content:truncate(text,2000),allowed_mentions:{parse:[]}};
      break;
    case 'line':
      if (!('token' in config)) throw new Error();
      headers.Authorization = 'Bearer '+config.token;
      headers['X-Line-Retry-Key'] = claim.id;
      body = {to:config.recipientId,messages:[{type:'text',text:truncate(text,5000)}]};
      break;
  }
  return {url,headers,body:JSON.stringify(body)};
}

function retryAfter(headers: IncomingHttpHeaders): number | undefined {
  const value = headers['retry-after'];
  if (typeof value !== 'string') return;
  const seconds = /^\d+$/.test(value) ? Number(value) : Math.ceil((Date.parse(value)-Date.now())/1000);
  if (Number.isFinite(seconds)) return Math.max(1, Math.min(3600, seconds));
}

function post(url: URL, address: {address:string;family:number}, headers: Record<string,string>, body: string, signal: AbortSignal): Promise<{status:number;headers:IncomingHttpHeaders}> {
  return new Promise((resolve,reject) => {
    const request = (url.protocol === 'https:' ? httpsRequest : httpRequest)(url,{
      method:'POST',signal,agent:false,family:address.family,
      lookup:(_host,_options,callback)=>callback(null,address.address,address.family),
      headers:{...headers,'Content-Length':String(Buffer.byteLength(body))},
    },response=>{
      resolve({status:response.statusCode??0,headers:response.headers});
      response.destroy();
    });
    request.on('error',reject);
    request.end(body);
  });
}

export async function sendAlert(claim: AlertClaim): Promise<AlertOutcome> {
  let config: ChannelConfig;
  try { config = decryptChannelConfig(claim.encryptedConfig,claim.channelId,claim.clientId,claim.provider); }
  catch { return {result:'failure',httpStatus:null,error:'Channel configuration is unavailable.'}; }
  let request: ReturnType<typeof buildAlertRequest>;
  try { request = buildAlertRequest(claim,config); }
  catch { return {result:'failure',httpStatus:null,error:'Destination is not allowed.'}; }
  const signal = AbortSignal.timeout(5000);
  try {
    const addresses = await resolveAlertDestination(request.url,claim.provider,signal);
    const {status,headers} = await post(request.url,addresses[0],request.headers,request.body,signal);
    if ((status>=200 && status<300) || (claim.provider==='line' && status===409 && typeof headers['x-line-accepted-request-id']==='string' && headers['x-line-accepted-request-id'])) {
      return {result:'success',httpStatus:status,error:null};
    }
    if (status===408 || status===429 || status>=500) {
      return {result:'retry',httpStatus:status,error:'Provider temporarily unavailable.',retryAfterSec:retryAfter(headers)};
    }
    return {result:'failure',httpStatus:status,error:'Provider rejected the request.'};
  } catch (error) {
    if (error instanceof DestinationBlockedError) return {result:'failure',httpStatus:null,error:'Destination is not allowed.'};
    return {result:'retry',httpStatus:null,error:signal.aborted?'Delivery timed out.':'Network error.'};
  }
}
