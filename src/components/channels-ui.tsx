"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { BellRing, Check, CircleAlert, Pencil, Plus, Send, Trash2, RefreshCw } from "lucide-react";
import { api, ErrorBanner, Modal } from "./access-ui";
import type { ClientRecord } from "../lib/access-types";
import type { AlertChannel, AlertChannelList, AlertDelivery, AlertProvider, AlertDeliveryStatus } from "../lib/notification-types";

const providers: Record<AlertProvider,string> = { webhook:"Webhook", slack:"Slack", discord:"Discord", line:"LINE Messaging API" };
const deliveryLabels: Record<AlertDeliveryStatus,string> = {queued:"Queued",sending:"Sending",retry:"Retry",accepted:"Accepted",failed:"Failed",cancelled:"Cancelled"};
const eventLabels = { down:"Down", recovered:"Recovery", test:"Test" };
const dateLabel = (value: string | null) => value ? new Date(value).toLocaleString(undefined,{month:"short",day:"numeric",hour:"numeric",minute:"2-digit",second:"2-digit"}) : "—";
const deliveryTone = (status: AlertDeliveryStatus) => status==="accepted" ? "up" : status==="failed" ? "down" : status==="cancelled" ? "paused" : "unknown";

type ChannelForm = {
  id?: string;
  clientId: string;
  name: string;
  provider: AlertProvider;
  enabled: boolean;
  onDown: boolean;
  onRecovered: boolean;
  replaceCredentials: boolean;
  url: string;
  token: string;
  recipientId: string;
};
function formFor(clientId:string, channel?:AlertChannel):ChannelForm {
  return {id:channel?.id,clientId:channel?.clientId??clientId,name:channel?.name??"",provider:channel?.provider??"webhook",enabled:channel?.enabled??true,onDown:channel?.onDown??true,onRecovered:channel?.onRecovered??true,replaceCredentials:!channel,url:"",token:"",recipientId:""};
}

export function ChannelsView({clients,admin}:{clients:ClientRecord[];admin:boolean}) {
  const [clientId,setClientId]=useState("");
  const [channelId,setChannelId]=useState("");
  const [list,setList]=useState<AlertChannelList|null>(null);
  const [deliveries,setDeliveries]=useState<AlertDelivery[]|null>(null);
  const [listError,setListError]=useState("");
  const [deliveryError,setDeliveryError]=useState("");
  const [feedback,setFeedback]=useState("");
  const [form,setForm]=useState<ChannelForm|null>(null);
  const [confirmation,setConfirmation]=useState<{channel:AlertChannel;action:"delete"|"test"|"disable"|"enable"}|null>(null);
  const [busy,setBusy]=useState(false);
  const [modalError,setModalError]=useState("");
  const [reload,setReload]=useState(0);
  const mounted=useRef(false);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);

  useEffect(()=>{
    const controller=new AbortController();
    let running=false;
    const params=clientId ? "?clientId="+encodeURIComponent(clientId) : "";
    async function fetchList(){
      if(running||controller.signal.aborted)return;
      running=true;
      try{const result=await api<AlertChannelList>("/api/channels"+params,{signal:controller.signal});if(!controller.signal.aborted){setList(result);setListError("");}}
      catch(error){if(!controller.signal.aborted)setListError((error as Error).message);}
      finally{running=false;}
    }
    void fetchList();
    const timer=window.setInterval(()=>void fetchList(),5000);
    return()=>{controller.abort();window.clearInterval(timer);};
  },[clientId,reload]);

  useEffect(()=>{
    const controller=new AbortController();
    let running=false;
    const params=new URLSearchParams({limit:"100"});
    if(clientId)params.set("clientId",clientId);
    if(channelId)params.set("channelId",channelId);
    async function fetchDeliveries(){
      if(running||controller.signal.aborted)return;
      running=true;
      try{const result=await api<AlertDelivery[]>("/api/channel-deliveries?"+params,{signal:controller.signal});if(!controller.signal.aborted){setDeliveries(result);setDeliveryError("");}}
      catch(error){if(!controller.signal.aborted)setDeliveryError((error as Error).message);}
      finally{running=false;}
    }
    void fetchDeliveries();
    const timer=window.setInterval(()=>void fetchDeliveries(),5000);
    return()=>{controller.abort();window.clearInterval(timer);};
  },[clientId,channelId,reload]);

  function selectClient(id:string){setClientId(id);setChannelId("");setList(null);setDeliveries(null);setListError("");setDeliveryError("");}
  function selectChannel(id:string){setChannelId(id);setDeliveries(null);setDeliveryError("");}
  function close(){setForm(null);setConfirmation(null);setModalError("");}
  function openForm(channel?:AlertChannel){setModalError("");setForm(formFor(clientId||clients[0]?.id||"",channel));}
  function confirm(channel:AlertChannel,action:"delete"|"test"|"disable"|"enable"){setModalError("");setConfirmation({channel,action});}

  async function mutate(work:()=>Promise<unknown>,message:string){
    setBusy(true);setModalError("");setFeedback("");
    try{
      await work();
      if(mounted.current){close();setFeedback(message);setReload(n=>n+1);}
    }catch(error){if(mounted.current)setModalError((error as Error).message);}
    finally{if(mounted.current)setBusy(false);}
  }
  function submit(e:FormEvent<HTMLFormElement>){
    e.preventDefault();
    if(!form||!admin)return;
    if(form.replaceCredentials&&!list?.keyConfigured){setModalError("Configure MONITOR_CHANNEL_KEY before saving credentials.");return;}
    const metadata={name:form.name,enabled:form.enabled,onDown:form.onDown,onRecovered:form.onRecovered};
    const config=form.provider==="line"?{token:form.token,recipientId:form.recipientId}:{url:form.url};
    const body={...metadata,...(!form.id?{clientId:form.clientId,provider:form.provider}:{}),...(form.replaceCredentials?{config}:{})};
    void mutate(()=>api("/api/channels"+(form.id?"/"+form.id:""),{method:form.id?"PATCH":"POST",body:JSON.stringify(body)}),form.id?"Channel updated.":"Channel created.");
  }

  function executeConfirmation(){
    if(!confirmation||!admin)return;
    const {channel,action}=confirmation;
    const path="/api/channels/"+channel.id;
    if(action==="test"){
      if(!list?.keyConfigured){setModalError("Configure MONITOR_CHANNEL_KEY before sending a test.");return;}
      void mutate(()=>api(path+"/test",{method:"POST"}),"Test notification queued. Follow its progress in delivery history.");
    }else if(action==="delete"){
      void mutate(()=>api(path,{method:"DELETE"}),"Channel deleted.");
    }else{
      void mutate(()=>api(path,{method:"PATCH",body:JSON.stringify({enabled:action==="enable"})}),action==="enable"?"Channel enabled.":"Channel disabled.");
    }
  }

  const channels=list?.channels??[];
  const filteredChannelMissing=channelId&&!channels.some(c=>c.id===channelId);
  return <div className="channels-stack">
    {list?.keyConfigured===false&&<div className="info-banner"><CircleAlert size={19}/><div><strong>Channel encryption key missing</strong><p>Set MONITOR_CHANNEL_KEY on the server and restart Pulsewatch before saving new credentials or sending tests.</p></div></div>}
    {feedback&&<div className="success-banner" role="status"><Check size={17}/>{feedback}</div>}
    <section className="panel">
      <div className="panel-head"><div><h2>Client channels <span className="badge">{list?channels.length:"—"}</span></h2><p>Choose where each client's outage and recovery alerts are delivered.</p></div><div className="toolbar"><label className="channel-filter"><span className="sr-only">Filter channels by client</span><select aria-label="Filter channels by client" value={clientId} onChange={e=>selectClient(e.target.value)}><option value="">All accessible clients</option>{clients.map(c=><option value={c.id} key={c.id}>{c.name}</option>)}</select></label>{admin&&<button className="primary" disabled={!clients.length||!list?.keyConfigured} onClick={()=>openForm()}><Plus size={17}/> Add channel</button>}</div></div>
      {admin&&!clients.length&&<p className="channel-inline-note">Add a client organization before creating alert channels.</p>}
      {admin&&!list?.keyConfigured&&list&&<p className="channel-inline-note">Existing channel metadata, disable and delete actions remain available.</p>}
      <ErrorBanner message={listError}/>
      <div className="table-wrap"><table><thead><tr><th>Channel</th><th>Client</th><th>Provider</th><th>Status</th><th>Subscriptions</th>{admin&&<th>Actions</th>}</tr></thead><tbody>{channels.map(channel=><tr key={channel.id}><td><div className="website-cell"><span className="site-icon"><BellRing size={18}/></span><strong>{channel.name}</strong></div></td><td>{channel.clientName}</td><td>{providers[channel.provider]}</td><td><span className={"status-pill "+(channel.enabled?"up":"paused")}><i/>{channel.enabled?"Enabled":"Disabled"}</span></td><td><div className="subscriptions">{channel.onDown&&<span className="status-pill down">Down</span>}{channel.onRecovered&&<span className="status-pill up">Recovery</span>}{!channel.onDown&&!channel.onRecovered&&<span className="muted">None</span>}</div></td>{admin&&<td><div className="row-actions"><button className="secondary channel-action" title="Queue test message" disabled={!list?.keyConfigured||!channel.enabled||busy} onClick={()=>confirm(channel,"test")}><Send size={14}/> Test</button><button className="secondary channel-action" disabled={busy} onClick={()=>confirm(channel,channel.enabled?"disable":"enable")}>{channel.enabled?"Disable":"Enable"}</button><button className="icon-button" aria-label={"Edit "+channel.name} title="Edit channel" onClick={()=>openForm(channel)}><Pencil size={16}/></button><button className="icon-button danger-hover" aria-label={"Delete "+channel.name} title="Delete channel" onClick={()=>confirm(channel,"delete")}><Trash2 size={16}/></button></div></td>}</tr>)}</tbody></table></div>
      {!listError&&!channels.length&&<div className="empty"><span className="empty-icon"><BellRing size={27}/></span><h3>{list?"No alert channels":"Loading alert channels…"}</h3><p>{list?(admin?"Create a channel for a client to deliver outage and recovery alerts.":"Channels assigned to your accessible clients will appear here."):"Fetching channel configuration."}</p></div>}
    </section>
    <section className="panel">
      <div className="panel-head"><div><h2>Delivery history</h2><p>Latest 100 delivery records. Updates every 5 seconds.</p></div><div className="toolbar"><label className="channel-filter"><span className="sr-only">Filter deliveries by channel</span><select aria-label="Filter deliveries by channel" value={channelId} onChange={e=>selectChannel(e.target.value)}><option value="">All channels</option>{filteredChannelMissing&&<option value={channelId}>Deleted or unavailable channel</option>}{channels.map(c=><option key={c.id} value={c.id}>{c.name} · {c.clientName}</option>)}</select></label><button className="secondary" onClick={()=>setReload(n=>n+1)} title="Refresh delivery history"><RefreshCw size={15}/> Refresh</button></div></div>
      <ErrorBanner message={deliveryError}/>
      <div className="table-wrap"><table><thead><tr><th>Event / monitor</th><th>Channel / client</th><th>Status</th><th>Attempts</th><th>Created</th><th>Last / next attempt</th><th>HTTP</th><th>Delivery detail</th></tr></thead><tbody>{deliveries?.slice().sort((a,b)=>b.createdAt.localeCompare(a.createdAt)).map(d=><tr key={d.id}><td><strong>{eventLabels[d.eventType]}</strong><span className="channel-subtext">{d.monitorName||"Test notification"}</span></td><td><strong>{d.channelName}</strong><span className="channel-subtext">{d.clientName} · {providers[d.provider]}</span></td><td><span className={"status-pill "+deliveryTone(d.status)}><i/>{deliveryLabels[d.status]}</span></td><td className="metric">{d.attempts}</td><td title={d.createdAt}>{dateLabel(d.createdAt)}</td><td><span className="channel-subtext">{dateLabel(d.lastAttemptAt)}</span>{d.nextAttemptAt&&<span className="channel-subtext">Next: {dateLabel(d.nextAttemptAt)}</span>}</td><td>{d.httpStatus??"—"}</td><td className="delivery-detail">{d.error|| (d.finishedAt?"Finished "+dateLabel(d.finishedAt):"—")}</td></tr>)}</tbody></table></div>
      {!deliveryError&&!deliveries?.length&&<div className="small-empty"><BellRing size={23}/><p>{deliveries?"No delivery records yet.":"Loading delivery history…"}</p></div>}
      <footer className="panel-footer"><span>Accepted means the provider accepted the request. It does not confirm receipt by a person.</span><span>{deliveries?.length??0} records</span></footer>
    </section>
    {form&&<Modal title={form.id?"Edit alert channel":"Add alert channel"} busy={busy} close={close}><form onSubmit={submit}><div className="modal-content">
      <label>Client organization<select required disabled={!!form.id} value={form.clientId} onChange={e=>setForm({...form,clientId:e.target.value})}><option value="">Select client</option>{clients.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
      <label>Channel name<input required maxLength={120} value={form.name} placeholder="e.g. Support alerts" onChange={e=>setForm({...form,name:e.target.value})}/></label>
      <label>Provider<select disabled={!!form.id} value={form.provider} onChange={e=>setForm({...form,provider:e.target.value as AlertProvider,url:"",token:"",recipientId:""})}>{Object.entries(providers).map(([value,label])=><option value={value} key={value}>{label}</option>)}</select></label>
      {form.id&&<small className="channel-inline-note">Client and provider are fixed for this channel.</small>}
      {form.id&&<label className="checkbox-row"><input type="checkbox" disabled={!list?.keyConfigured} checked={form.replaceCredentials} onChange={e=>setForm({...form,replaceCredentials:e.target.checked,url:"",token:"",recipientId:""})}/> Replace credentials</label>}
      {form.replaceCredentials?<div className="credential-fields">
        {form.provider==="line"?<><label>LINE channel access token<input type="password" autoComplete="off" required disabled={!list?.keyConfigured} value={form.token} onChange={e=>setForm({...form,token:e.target.value})}/></label><label>LINE recipient ID (user, group or room)<input type="password" autoComplete="off" required disabled={!list?.keyConfigured} value={form.recipientId} onChange={e=>setForm({...form,recipientId:e.target.value})}/></label></>:<label>{form.provider==="webhook"?"Webhook URL":form.provider==="slack"?"Slack incoming webhook HTTPS URL":"Discord webhook HTTPS URL"}<input type="password" autoComplete="off" required disabled={!list?.keyConfigured} placeholder="https://…" value={form.url} onChange={e=>setForm({...form,url:e.target.value})}/></label>}
        {form.provider==="webhook"&&<p>HTTPS is required by default. Private HTTP endpoints require an explicit server environment opt-in.</p>}<p>Credentials are write-only, encrypted on the server and never returned to the dashboard.</p>
      </div>:<p className="form-note">Existing credentials remain stored securely. Choose Replace credentials to change them.</p>}
      <fieldset className="assignment-list channel-subscriptions"><legend>Alert subscriptions</legend><label><input type="checkbox" checked={form.onDown} onChange={e=>setForm({...form,onDown:e.target.checked})}/> Down (outage detected)</label><label><input type="checkbox" checked={form.onRecovered} onChange={e=>setForm({...form,onRecovered:e.target.checked})}/> Recovery (website is back up)</label></fieldset>
      <label className="checkbox-row"><input type="checkbox" checked={form.enabled} onChange={e=>setForm({...form,enabled:e.target.checked})}/> Channel enabled</label>
      {!form.enabled&&<p className="form-note">Disabling a channel cancels queued delivery work.</p>}<ErrorBanner message={modalError}/>
      </div><div className="modal-footer"><button type="button" className="secondary" disabled={busy} onClick={close}>Cancel</button><button className="primary" disabled={busy||(form.replaceCredentials&&!list?.keyConfigured)}>{busy?"Saving…":"Save channel"}</button></div></form></Modal>}
    {confirmation&&<Modal title={confirmation.action==="delete"?"Delete channel?":confirmation.action==="test"?"Queue a test notification?":confirmation.action==="disable"?"Disable channel?":"Enable channel?"} busy={busy} close={close}><div className="modal-content"><p>{confirmation.action==="test"?<>Queue a real test message to <strong>{confirmation.channel.name}</strong>. Tests have a 30-second cooldown and appear in delivery history.</>:confirmation.action==="delete"?<>Permanently delete <strong>{confirmation.channel.name}</strong> and cancel its queued delivery work? Existing delivery records remain available during retention.</>:confirmation.action==="disable"?<>Disable <strong>{confirmation.channel.name}</strong> and cancel its queued delivery work?</>:<>Enable future alert delivery to <strong>{confirmation.channel.name}</strong>?</>}</p><ErrorBanner message={modalError}/></div><div className="modal-footer"><button className="secondary" disabled={busy} onClick={close}>Cancel</button><button className={confirmation.action==="delete"?"danger":"primary"} disabled={busy||(confirmation.action==="test"&&!list?.keyConfigured)} onClick={executeConfirmation}>{busy?"Working…":confirmation.action==="test"?"Queue test":confirmation.action==="delete"?"Delete channel":confirmation.action==="disable"?"Disable channel":"Enable channel"}</button></div></Modal>}
  </div>;
}
