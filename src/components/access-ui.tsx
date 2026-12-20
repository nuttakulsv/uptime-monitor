"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Activity, Building2, CircleAlert, Plus, Pencil, Trash2, X, RefreshCw } from "lucide-react";
import type { AuthState, ClientRecord, SlaReport, UserRecord, UserRole } from "../lib/access-types";

let sessionGeneration = 0;
export function advanceSession() { sessionGeneration++; }

export async function api<T>(path: string, options?: RequestInit): Promise<T> {
  const generation = sessionGeneration;
  const response = await fetch(path, { ...options, headers: { "Content-Type": "application/json", ...options?.headers }, cache: "no-store" });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    if (response.status === 401 && generation === sessionGeneration && !path.startsWith("/api/auth/") && !options?.signal?.aborted) window.dispatchEvent(new Event("pulsewatch:unauthorized"));
    throw new Error(body?.error || "Request failed (" + response.status + ").");
  }
  return response.status === 204 ? undefined as T : response.json();
}

export function ErrorBanner({ message }: { message: string }) {
  return message ? <div className="error-banner" role="alert"><CircleAlert size={17} />{message}</div> : null;
}

export function AuthScreen({ state, error, retry, authenticate }: { state: AuthState | null; error: string; retry: () => void; authenticate: (state: AuthState) => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState("");
  async function submit(e: FormEvent) {
    e.preventDefault(); setBusy(true); setLocalError("");
    try { authenticate(await api<AuthState>("/api/auth/" + (state?.setupRequired ? "setup" : "login"), { method: "POST", body: JSON.stringify({ email, password }) })); }
    catch (error) { setLocalError((error as Error).message); } finally { setBusy(false); }
  }
  const setup = state?.setupRequired;
  return <div className="auth-screen"><div className="auth-card">
    <div className="brand"><span className="brand-icon"><Activity size={22} strokeWidth={2.5} /></span><div>Pulsewatch<small>WEBSITE MONITORING</small></div></div>
    {!state ? <><h1>{error ? "Unable to connect" : "Connecting…"}</h1><ErrorBanner message={error} />{error && <button className="primary" onClick={retry}><RefreshCw size={16} /> Retry</button>}</> :
      !state.databaseConfigured ? <><h1>Database setup required</h1><p>Configure the PostgreSQL connection using DATABASE_URL and restart Pulsewatch to continue.</p><button className="secondary" onClick={retry}>Check connection</button></> :
      setup && !state.setupAllowed ? <><h1>First administrator required</h1><p>Set PULSEWATCH_ALLOW_LOCAL_SETUP=true, restart Pulsewatch, and visit localhost to create the first administrator account. Then disable local setup.</p><button className="secondary" onClick={retry}>Check setup</button></> :
      <><h1>{setup ? "Create your administrator" : "Welcome back"}</h1><p>{setup ? "Set up the first account to manage your monitoring workspace." : "Sign in to view your monitoring workspace."}</p><form onSubmit={submit} className="auth-form"><label>Email<input type="email" autoComplete="username" required value={email} onChange={e => setEmail(e.target.value)} /></label><label>Password<input type="password" autoComplete={setup ? "new-password" : "current-password"} required minLength={setup ? 12 : undefined} value={password} onChange={e => setPassword(e.target.value)} /></label>{setup && <small>Use at least 12 characters.</small>}<ErrorBanner message={localError || error} /><button className="primary" disabled={busy}>{busy ? "Please wait…" : setup ? "Create administrator" : "Sign in"}</button></form></>}
  </div><p className="auth-footer">Pulsewatch · v0.4</p></div>;
}

export function Modal({ title, close, busy, children }: { title: string; close: () => void; busy: boolean; children: React.ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return <dialog ref={ref} className="modal" aria-label={title} onCancel={e => { e.preventDefault(); if (!busy) close(); }}><div className="modal-head"><h2>{title}</h2><button className="icon-button" disabled={busy} aria-label="Close" onClick={close}><X size={20} /></button></div>{children}</dialog>;
}

export function ClientsView({ clients, onChange }: { clients: ClientRecord[]; onChange: () => Promise<void> }) {
  const [form, setForm] = useState<{id?: string; name: string; slaTarget: number} | null>(null);
  const [target, setTarget] = useState<ClientRecord | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  function close() { setForm(null); setTarget(null); setError(""); }
  async function submit(e: FormEvent) {
    e.preventDefault(); if (!form) return;
    await mutate(() => api("/api/clients" + (form.id ? "/" + form.id : ""), { method: form.id ? "PATCH" : "POST", body: JSON.stringify({ name: form.name, slaTarget: form.slaTarget }) }));
  }
  async function mutate(work: () => Promise<unknown>) {
    setBusy(true); setError("");
    try { await work(); await onChange(); close(); } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  }
  return <section className="panel"><div className="panel-head"><div><h2>Client organizations <span className="badge">{clients.length}</span></h2><p>Manage client ownership and uptime targets.</p></div><button className="primary" onClick={() => setForm({ name: "", slaTarget: 99.9 })}><Plus size={17} /> Add client</button></div>
    <div className="table-wrap"><table><thead><tr><th>Client</th><th>SLA target</th><th>Actions</th></tr></thead><tbody>{clients.map(c => <tr key={c.id}><td><div className="website-cell"><span className="site-icon"><Building2 size={19} /></span><strong>{c.name}</strong></div></td><td>{c.slaTarget}%</td><td><div className="row-actions"><button className="icon-button" onClick={() => setForm(c)} aria-label={"Edit " + c.name}><Pencil size={16} /></button><button className="icon-button danger-hover" onClick={() => setTarget(c)} aria-label={"Delete " + c.name}><Trash2 size={16} /></button></div></td></tr>)}</tbody></table></div>
    {!clients.length && <div className="empty"><Building2 size={28}/><h3>No clients yet</h3><p>Add a client before assigning monitors and team access.</p></div>}
    {form && <Modal title={form.id ? "Edit client" : "Add client"} busy={busy} close={close}><form onSubmit={submit}><div className="modal-content"><label>Client name<input required autoFocus value={form.name} onChange={e => setForm({...form, name:e.target.value})}/></label><label>SLA target (%)<input type="number" required min={0} max={100} step="any" value={form.slaTarget} onChange={e => setForm({...form, slaTarget:Number(e.target.value)})}/></label><ErrorBanner message={error}/></div><div className="modal-footer"><button type="button" className="secondary" disabled={busy} onClick={close}>Cancel</button><button className="primary" disabled={busy}>{busy ? "Saving…" : "Save client"}</button></div></form></Modal>}
    {target && <Modal title="Delete client?" busy={busy} close={close}><div className="modal-content"><p>Delete <strong>{target.name}</strong>? Only clients without monitors, incidents, related history, team assignments, alert channels, or delivery history can be deleted.</p><ErrorBanner message={error}/></div><div className="modal-footer"><button className="secondary" onClick={close} disabled={busy}>Cancel</button><button className="danger" disabled={busy} onClick={() => void mutate(() => api("/api/clients/" + target.id, {method:"DELETE"}))}>Delete client</button></div></Modal>}
  </section>;
}

type UserForm = {id?: string; email: string; password: string; role: UserRole; clientIds: string[]; enabled: boolean};
export function TeamView({ clients, onChange }: { clients: ClientRecord[]; onChange: () => Promise<void> }) {
  const [users, setUsers] = useState<UserRecord[] | null>(null);
  const [form, setForm] = useState<UserForm | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [loadError, setLoadError] = useState("");
  async function load(signal?: AbortSignal) {
    try { const result = await api<UserRecord[]>("/api/users",{signal}); if (!signal?.aborted) {setUsers(result); setLoadError("");} } catch (err) { if (!signal?.aborted) setLoadError((err as Error).message); }
  }
  useEffect(() => { const controller = new AbortController(); void load(controller.signal); return () => controller.abort(); }, []);
  function close() {setForm(null); setError("");}
  async function submit(e:FormEvent) {
    e.preventDefault(); if (!form) return; setBusy(true); setError("");
    const {id,password,...fields} = form;
    try { await api("/api/users" + (id ? "/" + id : ""), {method:id ? "PATCH" : "POST",body:JSON.stringify({...fields, ...(password ? {password} : {})})}); await onChange(); await load(); close(); } catch (err) {setError((err as Error).message);} finally {setBusy(false);}
  }
  return <section className="panel"><div className="panel-head"><div><h2>Team members <span className="badge">{users?.length ?? "—"}</span></h2><p>Manage account roles, assigned clients and access.</p></div><button className="primary" onClick={() => setForm({email:"",password:"",role:"viewer",clientIds:[],enabled:true})}><Plus size={17}/> Add member</button></div>
    <ErrorBanner message={loadError}/><div className="table-wrap"><table><thead><tr><th>Email</th><th>Role</th><th>Client access</th><th>Status</th><th>Actions</th></tr></thead><tbody>{users?.map(u => <tr key={u.id}><td><strong>{u.email}</strong></td><td className="capitalize">{u.role}</td><td>{u.role === "admin" ? "All clients" : u.clientIds.map(id=>clients.find(c=>c.id===id)?.name).filter(Boolean).join(", ") || "None"}</td><td><span className={"status-pill "+(u.enabled?"up":"paused")}><i/>{u.enabled?"Enabled":"Disabled"}</span></td><td><button className="icon-button" aria-label={"Edit "+u.email} onClick={()=>setForm({...u,password:""})}><Pencil size={16}/></button></td></tr>)}</tbody></table></div>{!users && !loadError && <div className="small-empty">Loading team…</div>}
    {form && <Modal title={form.id?"Edit team member":"Add team member"} busy={busy} close={close}><form onSubmit={submit}><div className="modal-content"><label>Email<input type="email" required value={form.email} onChange={e=>setForm({...form,email:e.target.value})}/></label><label>{form.id?"Reset password (optional)":"Password"}<input type="password" minLength={12} autoComplete="new-password" required={!form.id} value={form.password} onChange={e=>setForm({...form,password:e.target.value})}/></label><label>Role<select value={form.role} onChange={e=>setForm({...form,role:e.target.value as UserRole})}><option value="admin">Administrator</option><option value="operator">Operator</option><option value="viewer">Viewer</option></select></label>{form.role!=="admin" && <fieldset className="assignment-list"><legend>Assigned clients</legend>{clients.length?clients.map(c=><label key={c.id}><input type="checkbox" checked={form.clientIds.includes(c.id)} onChange={e=>setForm({...form,clientIds:e.target.checked?[...form.clientIds,c.id]:form.clientIds.filter(id=>id!==c.id)})}/>{c.name}</label>):<small>No clients available</small>}</fieldset>}<label className="checkbox-row"><input type="checkbox" checked={form.enabled} onChange={e=>setForm({...form,enabled:e.target.checked})}/> Account enabled</label><ErrorBanner message={error}/></div><div className="modal-footer"><button type="button" className="secondary" disabled={busy} onClick={close}>Cancel</button><button className="primary" disabled={busy}>{busy?"Saving…":"Save member"}</button></div></form></Modal>}
  </section>;
}

const percent = (value:number|null|undefined) => value == null ? "—" : value.toFixed(2)+"%";
const latency = (value:number|null|undefined) => value == null ? "—" : Math.round(value)+" ms";
const utcValue = (time:number) => new Date(time).toISOString().slice(0,16);

export function ReportsView({clients}: {clients:ClientRecord[]}) {
  const [range,setRange]=useState("24");
  const [clientId,setClientId]=useState("");
  const [from,setFrom]=useState(()=>utcValue(Date.now()-86400000));
  const [to,setTo]=useState(()=>utcValue(Date.now()));
  const [report,setReport]=useState<SlaReport|null>(null);
  const [error,setError]=useState("");
  const [reload,setReload]=useState(0);
  useEffect(()=>{
    const controller=new AbortController();
    const end=range==="custom"?new Date(to+"Z"):new Date();
    const start=range==="custom"?new Date(from+"Z"):new Date(end.getTime()-Number(range)*3600000);
    setReport(null);setError("");
    if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || end<=start) {setError("Choose a valid time range.");return;}
    const params=new URLSearchParams({from:start.toISOString(),to:end.toISOString()});
    if(clientId)params.set("clientId",clientId);
    void api<SlaReport>("/api/reports?"+params,{signal:controller.signal}).then(r=>{if(!controller.signal.aborted)setReport(r);}).catch(e=>{if(!controller.signal.aborted)setError(e.message);});
    return ()=>controller.abort();
  },[range,clientId,from,to,reload]);
  return <><section className="panel"><div className="panel-head"><div><h2>SLA performance</h2><p>Availability by client, based on recorded check samples.</p></div><button className="secondary" onClick={()=>setReload(n=>n+1)}><RefreshCw size={16}/> Refresh</button></div><div className="report-filters"><label>Period<select value={range} onChange={e=>setRange(e.target.value)}><option value="24">Last 24 hours</option><option value="168">Last 7 days</option><option value="custom">Custom range (UTC)</option></select></label><label>Client<select value={clientId} onChange={e=>setClientId(e.target.value)}><option value="">All accessible clients</option>{clients.map(c=><option value={c.id} key={c.id}>{c.name}</option>)}</select></label>{range==="custom" && <><label>From (UTC)<input type="datetime-local" value={from} onChange={e=>setFrom(e.target.value)}/></label><label>To (UTC)<input type="datetime-local" value={to} onChange={e=>setTo(e.target.value)}/></label></>}</div><ErrorBanner message={error}/>{report && <><div className="report-summary"><div><small>Sample uptime</small><strong>{percent(report.total.uptimePercent)}</strong></div><div><small>Recorded samples</small><strong>{report.total.sampleCount}</strong></div><div><small>Overlapping incidents</small><strong>{report.total.incidentCount}</strong></div></div><div className="table-wrap"><table><thead><tr><th>Client</th><th>Uptime</th><th>SLA target</th><th>SLA result</th><th>Avg latency</th><th>P95 latency</th><th>Checks</th><th>Incidents</th></tr></thead><tbody>{report.rows.map(r=><tr key={r.clientId}><td><strong>{r.clientName}</strong></td><td>{percent(r.uptimePercent)}</td><td>{percent(r.slaTarget)}</td><td><span className={"status-pill "+(r.targetMet==null?"paused":r.targetMet?"up":"down")}><i/>{r.targetMet==null?"No data":r.targetMet?"Met":"Missed"}</span></td><td>{latency(r.avgLatencyMs)}</td><td>{latency(r.p95LatencyMs)}</td><td>{r.sampleCount}</td><td>{r.incidentCount}</td></tr>)}</tbody></table></div>{report.rows.length===0&&<div className="small-empty">No accessible clients in this report.</div>}<div className="panel-footer"><span>{new Date(report.from).toISOString()} – {new Date(report.to).toISOString()}</span>{report.unassignedIncidentCount>0&&<span>{report.unassignedIncidentCount} unassigned incidents</span>}</div></>}{!report&&!error&&<div className="small-empty">Loading report…</div>}</section><p className="report-note">Uptime is the percentage of successful recorded checks, including manual checks. Missing checks and paused periods do not contribute samples. Average and p95 latency use successful checks only. Check history is retained for 7 days and removed when a monitor is deleted or its URL changes. Older ranges may have incomplete or missing samples. Incidents are counted when they overlap the selected period.</p></>;
}
