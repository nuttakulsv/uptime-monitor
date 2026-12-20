"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import {
  Activity, ArrowDownRight, ArrowUpRight, Bell, BellRing, Check, ChevronDown, ChevronRight,
  CircleAlert, CircleCheck, Clock3, ExternalLink, Globe2, LayoutDashboard, ListChecks,
  Menu, Pause, Pencil, Play, Plus, RefreshCw, Search, ShieldCheck, Trash2, X, Building2, Users, ChartNoAxesCombined, LogOut,
} from "lucide-react";
import type { Check as MonitorCheck, DashboardData, Monitor, MonitorInput } from "../lib/types";

type Filter = "all" | "up" | "down" | "paused" | "unknown";
type View = "overview" | "incidents" | "notifications" | "clients" | "team" | "reports" | "channels";
import type { AuthState } from "../lib/access-types";
import { ChannelsView } from "../components/channels-ui";
import { api, advanceSession, AuthScreen, ClientsView, TeamView, ReportsView } from "../components/access-ui";
type MonitorForm = MonitorInput & { clientId: string };
const defaults: MonitorInput = {
  name: "", url: "", client: "", intervalSec: 60, timeoutMs: 10000, failureThreshold: 2, paused: false,
};
const emptyData: DashboardData = { monitors: [], checks: [], incidents: [], notifications: [], serverTime: "", webhookConfigured: false };
const statusOf = (m: Monitor): Filter => m.paused ? "paused" : m.status;
const labels: Record<Filter, string> = { all: "All monitors", up: "Operational", down: "Down", paused: "Paused", unknown: "Pending" };
const dateLabel = (value: string | null) => value ? new Date(value).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "—";
const shortTime = (value: string | null) => value ? new Date(value).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit", second: "2-digit" }) : "—";
const relative = (value: string | null, now: number) => {
  if (!value) return "—";
  const seconds = Math.round((now - new Date(value).getTime()) / 1000);
  if (seconds < -60) return "in " + Math.ceil(-seconds / 60) + "m";
  if (seconds < -1) return "in " + -seconds + "s";
  if (seconds < 10) return "just now";
  if (seconds < 60) return seconds + "s ago";
  if (seconds < 3600) return Math.floor(seconds / 60) + "m ago";
  if (seconds < 86400) return Math.floor(seconds / 3600) + "h ago";
  return dateLabel(value);
};
const uptime = (checks: MonitorCheck[]) => checks.length ? (100 * checks.filter(c => c.ok).length / checks.length).toFixed(2) + "%" : "—";
const avgLatency = (checks: MonitorCheck[]) => {
  const times = checks.flatMap(c => c.ok && c.latencyMs !== null ? [c.latencyMs] : []);
  return times.length ? Math.round(times.reduce((sum, t) => sum + t, 0) / times.length) + " ms" : "—";
};
const intervalLabel = (seconds: number) => seconds < 60 ? seconds + " sec" : seconds / 60 + " min";

function Status({ monitor, now }: { monitor: Monitor; now: number }) {
  const status = statusOf(monitor);
  const stale = !monitor.paused && now > 0 && now - new Date(monitor.lastCheckedAt || monitor.createdAt).getTime() > 2 * monitor.intervalSec * 1000 + monitor.timeoutMs;
  const pendingFailures = !monitor.paused && status !== "down" && monitor.consecutiveFailures > 0;
  return <div className="status-cell"><span className={"status-pill " + status}><i />{labels[status]}</span>{pendingFailures && <small className="status-warning">{monitor.consecutiveFailures}/{monitor.failureThreshold} failed checks</small>}{stale && <small className="status-warning" title="No recent check result received"><CircleAlert size={12} /> Check overdue</small>}</div>;
}

function Heartbeat({ checks }: { checks: MonitorCheck[] }) {
  const latest = checks.slice().sort((a, b) => a.checkedAt.localeCompare(b.checkedAt)).slice(-30);
  return <div className="heartbeat" aria-label={latest.length + " recent checks, " + uptime(latest) + " successful"}>
    {Array.from({ length: 30 }, (_, i) => {
      const check = latest[i - (30 - latest.length)];
      return <span key={check?.id ?? i} className={check ? check.ok ? "good" : "bad" : "unavailable"} title={check ? dateLabel(check.checkedAt) + " · " + (check.ok ? "OK" : "Failed") + (check.latencyMs === null ? "" : " · " + check.latencyMs + " ms") : "No check"} />;
    })}
  </div>;
}

export default function Page() {
  const [auth, setAuth] = useState<AuthState | null>(null);
  const [authError, setAuthError] = useState("");
  const generation = useRef(0);
  const refreshAuth = useCallback(async () => {
    const id = ++generation.current;
    try {
      const state = await api<AuthState>("/api/auth/me");
      if (id === generation.current) { setAuth(state); setAuthError(""); }
    } catch (error) {
      if (id === generation.current) { setAuth(null); setAuthError((error as Error).message); }
    }
  }, []);
  useEffect(() => { void refreshAuth(); return () => { generation.current++; }; }, [refreshAuth]);
  useEffect(() => {
    function expired() {
      advanceSession();
      generation.current++;
      setAuth(prev => prev ? {...prev, user:null, clients:[]} : prev);
      setAuthError("Your session has expired. Please sign in again.");
    }
    window.addEventListener("pulsewatch:unauthorized", expired);
    return () => window.removeEventListener("pulsewatch:unauthorized", expired);
  }, []);
  useEffect(() => {
    if (!auth?.user) return;
    const timer = window.setInterval(() => void refreshAuth(), 5000);
    return () => window.clearInterval(timer);
  }, [auth?.user?.id, refreshAuth]);
  async function logout() {
    await api("/api/auth/logout", {method:"POST"});
    advanceSession();
    generation.current++;
    setAuth(prev => prev ? {...prev,user:null,clients:[]} : prev);
    setAuthError("");
  }
  if (!auth?.user) return <AuthScreen state={auth} error={authError} retry={() => void refreshAuth()} authenticate={next => { advanceSession(); generation.current++; setAuth(next); setAuthError(""); }}/>;
  const user = auth.user;
  return <Dashboard key={user.id+":"+user.role+":"+user.clientIds.slice().sort().join(",")} auth={auth} refreshAuth={refreshAuth} logout={logout}/>;
}

function Dashboard({ auth, refreshAuth, logout }: { auth: AuthState; refreshAuth: () => Promise<void>; logout:()=>Promise<void> }) {
  const user = auth.user!;
  const canEdit = user.role !== "viewer";
  const canAdd = canEdit && auth.clients.length > 0;
  const [data, setData] = useState<DashboardData>(emptyData);
  const [loaded, setLoaded] = useState(false);
  const [requestError, setRequestError] = useState("");
  const [actionError, setActionError] = useState("");
  const [view, setView] = useState<View>("overview");
  const [filter, setFilter] = useState<Filter>("all");
  const [search, setSearch] = useState("");
  const [now, setNow] = useState(0);
  const [form, setForm] = useState<MonitorForm | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Monitor | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [modalError, setModalError] = useState("");
  const [permission, setPermission] = useState<NotificationPermission | "unsupported">("default");
  const [mobileNav, setMobileNav] = useState(false);
  const [historyHours, setHistoryHours] = useState(24);
  const [history, setHistory] = useState<MonitorCheck[] | null>(null);
  const [historyError, setHistoryError] = useState("");
  const seen = useRef<Set<string>>(new Set());
  const initialized = useRef(false);
  const inFlight = useRef(false);
  const requestId = useRef(0);
  const mounted = useRef(false);
  const activeBrowserAlerts = useRef<Set<Notification>>(new Set());
  const dialogRef = useRef<HTMLDialogElement>(null);

  const refresh = useCallback(async (force = false, signal?: AbortSignal) => {
    if (!mounted.current || (inFlight.current && !force)) return;
    const id = ++requestId.current;
    inFlight.current = true;
    try {
      const next = await api<DashboardData>("/api/dashboard", { signal });
      if (!mounted.current || signal?.aborted || id !== requestId.current) return;
      for (const event of next.notifications.slice().sort((a,b) => a.createdAt.localeCompare(b.createdAt))) {
        if (seen.current.has(event.id)) continue;
        seen.current.add(event.id);
        if (initialized.current && "Notification" in window && Notification.permission === "granted") {
          try {
            const notification = new Notification(event.type === "down" ? event.monitorName + " is down" : event.monitorName + " recovered", { body: event.message, tag: event.id });
            activeBrowserAlerts.current.add(notification);
            notification.onclose = () => activeBrowserAlerts.current.delete(notification);
          } catch { /* In-app events remain available. */ }
        }
      }
      initialized.current = true;
      setData(next);
      setRequestError("");
      setLoaded(true);
    } catch (error) {
      if (mounted.current && !signal?.aborted && id === requestId.current) {
        setRequestError(error instanceof Error ? error.message : "Could not connect to the monitor service.");
        setLoaded(true);
      }
    } finally {
      if (id === requestId.current) inFlight.current = false;
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    mounted.current = true;
    setNow(Date.now());
    setPermission("Notification" in window ? Notification.permission : "unsupported");
    void refresh(true, controller.signal);
    const timer = window.setInterval(() => void refresh(false, controller.signal), 5000);
    const clock = window.setInterval(() => setNow(Date.now()), 1000);
    return () => {
      mounted.current = false;
      controller.abort();
      requestId.current++;
      inFlight.current = false;
      window.clearInterval(timer);
      window.clearInterval(clock);
      for (const notification of activeBrowserAlerts.current) notification.close();
      activeBrowserAlerts.current.clear();
    };
  }, [refresh]);

  useEffect(() => {
    if (form || deleteTarget || selectedId) {
      if (!dialogRef.current?.open) dialogRef.current?.showModal();
    } else if (dialogRef.current?.open) dialogRef.current.close();
  }, [form, deleteTarget, selectedId]);

  useEffect(() => {
    if (!selectedId || historyHours === 24) { setHistory(null); setHistoryError(""); return; }
    const controller = new AbortController();
    void api<MonitorCheck[]>("/api/monitors/" + selectedId + "/history?hours=" + historyHours, { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setHistory(result); })
      .catch(error => { if (!controller.signal.aborted) setHistoryError(error.message); });
    return () => controller.abort();
  }, [selectedId, historyHours, data.serverTime]);

  function closeModal() { if (busy) return; setForm(null); setDeleteTarget(null); setSelectedId(null); setModalError(""); }
  function openForm(monitor?: Monitor) {
    setSelectedId(null);
    setEditing(monitor?.id ?? null);
    setForm(monitor ? { name: monitor.name, url: monitor.url, client: monitor.client, clientId: monitor.clientId ?? "", intervalSec: monitor.intervalSec, timeoutMs: monitor.timeoutMs, failureThreshold: monitor.failureThreshold, paused: monitor.paused } : { ...defaults, clientId: auth.clients[0]?.id ?? "" });
    setModalError("");
  }

  async function mutate(key: string, work: () => Promise<unknown>, modal = false, onSuccess?: () => void) {
    setBusy(key); setActionError(""); setModalError("");
    try {
      await work();
      onSuccess?.();
      await refresh(true);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Something went wrong.";
      if (modal) setModalError(message); else setActionError(message);
    } finally { setBusy(null); }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form) return;
    void mutate("save", () => api("/api/monitors" + (editing ? "/" + editing : ""), { method: editing ? "PATCH" : "POST", body: JSON.stringify(editing ? {...form, clientId: undefined} : form) }), true, () => { setForm(null); setEditing(null); });
  }

  async function enableNotifications() {
    if (!("Notification" in window)) return;
    try { setPermission(await Notification.requestPermission()); } catch { setActionError("Browser notifications could not be enabled."); }
  }

  const counts = {
    all: data.monitors.length,
    up: data.monitors.filter(m => statusOf(m) === "up").length,
    down: data.monitors.filter(m => statusOf(m) === "down").length,
    paused: data.monitors.filter(m => statusOf(m) === "paused").length,
    unknown: data.monitors.filter(m => statusOf(m) === "unknown").length,
  };
  const incidents = data.incidents.slice().sort((a,b) => b.startedAt.localeCompare(a.startedAt));
  const notifications = data.notifications.slice().sort((a,b) => b.createdAt.localeCompare(a.createdAt));
  const activeIncidents = incidents.filter(i => !i.resolvedAt);
  const checksOf = (id: string) => data.checks.filter(c => c.monitorId === id);
  const visible = data.monitors.filter(m => (filter === "all" || statusOf(m) === filter) && [m.name, m.url, m.client].some(value => value.toLowerCase().includes(search.toLowerCase())));
  const selected = data.monitors.find(m => m.id === selectedId);
  const navItems = [{ id: "overview", name: "Overview", icon: LayoutDashboard }, { id: "incidents", name: "Incidents", icon: CircleAlert }, { id: "notifications", name: "Notifications", icon: Bell }, {id:"channels",name:"Alert channels",icon:BellRing}, {id:"reports",name:"Reports",icon:ChartNoAxesCombined}, ...(user.role==="admin" ? [{id:"clients",name:"Clients",icon:Building2},{id:"team",name:"Team",icon:Users}] : [])] as {id:View;name:string;icon:typeof LayoutDashboard}[];
  const pageTitles: Record<View, string> = {overview:"Website overview",incidents:"Incident history",notifications:"Notifications",reports:"SLA reports",channels:"Alert channels",clients:"Clients",team:"Team"};
  const pageDescriptions: Record<View,string> = {overview:"Keep a pulse on the availability and performance of your client websites.",incidents:"Track detected outages and their recovery times.",notifications:"Review status changes and manage browser alerts.",reports:"Review client availability and service-level targets.",channels:"Manage client notification destinations and track delivery outcomes.",clients:"Manage organizations and their service-level targets.",team:"Manage workspace access and client assignments."};

  function togglePause(monitor: Monitor) {
    void mutate(monitor.id, () => api("/api/monitors/" + monitor.id, { method: "PATCH", body: JSON.stringify({ paused: !monitor.paused }) }));
  }
  function checkNow(monitor: Monitor) {
    void mutate(monitor.id, () => api("/api/monitors/" + monitor.id + "/check", { method: "POST" }));
  }

  return <div className="app">
    <aside className={"sidebar" + (mobileNav ? " mobile-open" : "")}>
      <div className="brand"><span className="brand-icon"><Activity size={22} strokeWidth={2.5} /></span><div>Pulsewatch<small>WEBSITE MONITORING</small></div></div>
      <div className="nav-label">WORKSPACE</div>
      <nav>{navItems.map(item => <button key={item.id} className={view === item.id ? "nav-item active" : "nav-item"} onClick={() => { setView(item.id); setMobileNav(false); }}><item.icon size={18} />{item.name}{item.id === "incidents" && activeIncidents.length > 0 && <span className="nav-count">{activeIncidents.length}</span>}</button>)}</nav>
      <div className="sidebar-bottom"><div className="account"><span className="account-avatar">{user.email.slice(0,1).toUpperCase()}</span><div><strong title={user.email}>{user.email}</strong><small className="capitalize">{user.role}</small></div><button className="icon-button" title="Sign out" aria-label="Sign out" onClick={() => void logout().catch(e=>setActionError(e.message))}><LogOut size={17}/></button></div><div className="connection"><i className={requestError ? "offline" : loaded ? "online" : ""} /><div>{requestError ? "Connection interrupted" : loaded ? "Monitoring engine connected" : "Connecting…"}<small>{requestError ? "Reconnecting every 5s" : !loaded ? "Waiting for sync" : data.storageBackend ? (data.storageBackend === "postgres" ? "PostgreSQL" : "JSON") + " · Live updates every 5s" : "Live updates every 5 seconds"}</small></div></div><div className="copyright"><span className="mini-brand"><Activity size={16} /></span> Pulsewatch <span className="version">v0.4</span></div></div>
    </aside>
    {mobileNav && <button className="nav-backdrop" aria-label="Close navigation" onClick={() => setMobileNav(false)} />}
    <main>
      <header className="topbar"><div className="breadcrumb"><button className="icon-button hamburger" aria-label="Open navigation" onClick={() => setMobileNav(true)}><Menu size={21} /></button><span>Monitoring</span><ChevronRight size={15} /><strong>{navItems.find(n => n.id === view)?.name}</strong></div><div className="top-actions"><span className="live-label"><i />{requestError ? "Disconnected" : "Live updates"}</span><button className="icon-button" title="Refresh dashboard" aria-label="Refresh dashboard" onClick={() => void refresh(true)}><RefreshCw size={19} /></button><button className="icon-button bell-button" title="Notifications" aria-label="Notifications" onClick={() => setView("notifications")}><Bell size={19} />{activeIncidents.length > 0 && <i />}</button></div></header>
      <div className="content">
        <div className="page-head"><div><div className="eyebrow"><span />{view === "overview" ? "MONITORING OVERVIEW" : view.toUpperCase()}</div><h1>{pageTitles[view]}</h1><p>{pageDescriptions[view]}</p></div>{view === "overview" && canAdd && <button className="primary" onClick={() => openForm()}><Plus size={19} /> Add monitor</button>}</div>
        {(requestError || actionError) && <div className="error-banner" role="alert"><CircleAlert size={18} />{actionError || requestError}<button onClick={() => { setActionError(""); void refresh(true); }}>Retry</button></div>}
        {view === "overview" && <>
          {canEdit && !canAdd && <div className="info-banner"><Building2 size={18}/>{user.role==="admin" ? "Add a client organization before creating monitors." : "No clients are assigned to your account. Ask an administrator for client access."}{user.role==="admin" && <button className="text-button" onClick={()=>setView("clients")}>Manage clients <ChevronRight size={16}/></button>}</div>}
          <div className="stats-grid">
            <div className="stat-card"><span className="stat-icon blue"><Globe2 size={20} /></span><div className="stat-label">Total monitors</div><div className="stat-value">{loaded ? counts.all : "—"}</div><div className="stat-caption">{counts.paused ? counts.paused + " paused" : "Websites monitored"}</div></div>
            <div className="stat-card"><span className="stat-icon green"><CircleCheck size={20} /></span><div className="stat-label">Operational</div><div className="stat-value">{loaded ? counts.up : "—"}</div><div className="stat-caption"><i className="small-dot green" /> Passing checks</div></div>
            <div className="stat-card"><span className="stat-icon red"><CircleAlert size={20} /></span><div className="stat-label">Down</div><div className="stat-value">{loaded ? counts.down : "—"}</div><div className="stat-caption"><i className="small-dot red" /> {activeIncidents.length} open incident{activeIncidents.length !== 1 ? "s" : ""}</div></div>
            <div className="stat-card"><span className="stat-icon purple"><Activity size={20} /></span><div className="stat-label">Uptime · 24h</div><div className="stat-value">{uptime(data.checks)}</div><div className="stat-caption">{data.checks.length} recorded checks</div></div>
          </div>
          <section className="panel monitor-panel">
            <div className="panel-head"><div><h2>Monitors <span className="badge">{counts.all}</span></h2><p>Track the health and response time of each website.</p></div><div className="toolbar"><label className="search"><Search size={17} /><input aria-label="Search monitors" placeholder="Search monitors..." value={search} onChange={e => setSearch(e.target.value)} /></label><label className="filter-select"><select aria-label="Filter by status" value={filter} onChange={e => setFilter(e.target.value as Filter)}>{Object.entries(labels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select><ChevronDown size={15} /></label></div></div>
            <div className="table-wrap"><table><thead><tr><th>Website</th><th>Status</th><th>Recent checks</th><th>Uptime <small>24h</small></th><th>Response time</th><th>Last check</th>{canEdit && <th className="actions-heading">Actions</th>}</tr></thead><tbody>
              {visible.map(m => { const checks = checksOf(m.id); return <tr key={m.id}><td><div className="website-cell"><span className="site-icon"><Globe2 size={20} /></span><div><button className="site-name" onClick={() => { setHistoryHours(24); setHistory(null); setSelectedId(m.id); }}>{m.name}</button><a href={m.url} target="_blank" rel="noreferrer" className="site-url">{m.url.replace(/^https?:\/\//, "")}<ExternalLink size={11} /></a>{m.client && <span className="client-tag">{m.client}</span>}</div></div></td><td><Status monitor={m} now={now} /></td><td><Heartbeat checks={checks} /></td><td className={checks.length ? "metric" : "muted"}>{uptime(checks)}</td><td className="metric">{m.lastLatencyMs === null ? "—" : m.lastLatencyMs + " ms"}</td><td className="muted" title={dateLabel(m.lastCheckedAt)}>{relative(m.lastCheckedAt, now)}</td>{canEdit && <td><div className="row-actions"><button className="icon-button" disabled={!!busy || m.paused} onClick={() => checkNow(m)} aria-label={"Check " + m.name + " now"} title="Check now"><RefreshCw size={16} className={busy === m.id ? "spin" : ""} /></button><button className="icon-button" disabled={!!busy} onClick={() => togglePause(m)} aria-label={m.paused ? "Resume " + m.name : "Pause " + m.name} title={m.paused ? "Resume" : "Pause"}>{m.paused ? <Play size={16} /> : <Pause size={16} />}</button><button className="icon-button" onClick={() => openForm(m)} title="Edit monitor" aria-label={"Edit " + m.name}><Pencil size={15} /></button><button className="icon-button danger-hover" onClick={() => { setDeleteTarget(m); setModalError(""); }} title="Delete monitor" aria-label={"Delete " + m.name}><Trash2 size={16} /></button></div></td>}</tr>; })}
            </tbody></table></div>
            {!visible.length && <div className="empty"><span className="empty-icon"><Globe2 size={27} /></span><h3>{!loaded ? "Connecting to Pulsewatch" : data.monitors.length ? "No matching monitors" : requestError ? "Unable to load monitors" : (canAdd ? "Start monitoring your first website" : "No monitors available")}</h3><p>{!loaded ? "Your monitors will appear here shortly." : data.monitors.length ? "Try another search or status filter." : (canAdd ? "Add a website and Pulsewatch will begin checking its availability automatically." : "Monitors will appear here when available to your account.")}</p>{loaded && !data.monitors.length && !requestError && canAdd && <button className="primary" onClick={() => openForm()}><Plus size={17} /> Add your first monitor</button>}</div>}
            <footer className="panel-footer"><span>{visible.length} of {counts.all} monitors</span><span><i className="legend good" /> Successful <i className="legend bad" /> Failed <i className="legend neutral" /> No data</span></footer>
          </section>
          <div className="lower-grid">
            <section className="panel"><div className="panel-head"><div><h2>Recent incidents</h2><p>Latest detected outages and recoveries</p></div><button className="text-button" onClick={() => setView("incidents")}>View all <ChevronRight size={16} /></button></div><IncidentList incidents={incidents.slice(0, 4)} /></section>
            <section className="panel"><div className="panel-head"><div><h2>Notification settings</h2><p>Get alerted when a monitor changes status.</p></div><span className="stat-icon blue"><BellRing size={19} /></span></div><div className="settings-body"><div className="settings-row"><div><strong>Browser notifications</strong><p>{permission === "granted" ? "Enabled while this dashboard is open." : permission === "denied" ? "Blocked in your browser settings." : permission === "unsupported" ? "Unavailable in this browser." : "Enable alerts while this dashboard is open."}</p></div><button className="secondary" disabled={permission !== "default"} onClick={() => void enableNotifications()}>{permission === "granted" ? <><Check size={15} /> Enabled</> : permission === "denied" ? "Blocked" : permission === "unsupported" ? "Unavailable" : "Enable"}</button></div><div className="settings-row"><div><strong>Global webhook</strong><p>Environment-configured delivery for all outages and recoveries.</p></div><span className={"status-pill " + (data.webhookConfigured ? "up" : "paused")}><i />{data.webhookConfigured ? "Configured" : "Not configured"}</span></div><div className="settings-row"><div><strong>Client alert channels</strong><p>Webhook, Slack, Discord and LINE Messaging API.</p></div><button className="text-button" onClick={()=>setView("channels")}>View channels <ChevronRight size={16}/></button></div></div></section>
          </div>
        </>}
        {view === "incidents" && <section className="panel"><div className="panel-head"><div><h2>All incidents <span className="badge">{data.incidents.length}</span></h2><p>{activeIncidents.length} currently open</p></div></div><IncidentList incidents={incidents} /></section>}
        {view === "notifications" && <section className="panel"><div className="panel-head"><div><h2>Alert activity <span className="badge">{data.notifications.length}</span></h2><p>Outage and recovery notifications</p></div><button className="secondary" disabled={permission !== "default"} onClick={() => void enableNotifications()}><Bell size={16} /> {permission === "granted" ? "Browser alerts enabled" : permission === "denied" ? "Browser alerts blocked" : permission === "unsupported" ? "Browser alerts unavailable" : "Enable browser alerts"}</button></div>{data.notifications.length ? notifications.map(event => <div className="event-row" key={event.id}><span className={"event-icon " + (event.type === "down" ? "red" : "green")}>{event.type === "down" ? <ArrowDownRight size={21} /> : <ArrowUpRight size={21} />}</span><div><strong>{event.monitorName}</strong><p>{event.message}</p></div><time>{dateLabel(event.createdAt)}</time></div>) : <div className="small-empty"><Bell size={25} /><p>No notifications yet.</p></div>}</section>}
        {view === "clients" && user.role==="admin" && <ClientsView clients={auth.clients} onChange={async()=>{await refreshAuth();await refresh(true);}}/>}
        {view === "team" && user.role==="admin" && <TeamView clients={auth.clients} onChange={refreshAuth}/>}
        {view === "reports" && <ReportsView clients={auth.clients}/>}
        {view === "channels" && <ChannelsView clients={auth.clients} admin={user.role==="admin"}/>}
        <footer className="content-footer"><span>Pulsewatch · Availability monitoring{data.storageBackend && (" · " + (data.storageBackend === "postgres" ? "PostgreSQL" : "JSON"))}</span><span>{data.serverTime ? "Last synced " + shortTime(data.serverTime) : "Waiting for sync"}</span></footer>
      </div>
    </main>
    <dialog ref={dialogRef} onCancel={e => { e.preventDefault(); closeModal(); }} onClick={e => { if (e.target === e.currentTarget) closeModal(); }} className={selected ? "modal detail-modal" : "modal"} aria-labelledby="dialog-title">
      {form && <form onSubmit={save}><div className="modal-head"><div><h2 id="dialog-title">{editing ? "Edit monitor" : "Add monitor"}</h2><p>Configure availability checks for your website.</p></div><button type="button" className="icon-button" onClick={closeModal} aria-label="Close"><X size={21} /></button></div><div className="modal-content">
        <label>Monitor name<input autoFocus required maxLength={120} placeholder="e.g. Acme website" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} /></label>
        <label>Website URL<input required type="url" placeholder="https://example.com" value={form.url} onChange={e => setForm({ ...form, url: e.target.value })} /></label>
        <label>Client organization<select required disabled={!!editing} value={form.clientId} onChange={e=>setForm({...form,clientId:e.target.value})}><option value="">{editing ? form.client || "Unassigned" : "Select a client"}</option>{auth.clients.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select>{editing && <small className="optional">Monitor ownership is fixed.</small>}</label>
        <div className="form-grid"><label>Check interval<select value={form.intervalSec} onChange={e => setForm({ ...form, intervalSec: Number(e.target.value) })}>{Array.from(new Set([10, 30, 60, 300, 900, form.intervalSec])).sort((a,b) => a-b).map(n => <option key={n} value={n}>Every {intervalLabel(n)}</option>)}</select></label><label>Timeout (seconds)<input min={1} max={30} type="number" required value={form.timeoutMs / 1000} onChange={e => setForm({ ...form, timeoutMs: Number(e.target.value) * 1000 })} /></label></div>
        <label>Failed checks before alert<select value={form.failureThreshold} onChange={e => setForm({ ...form, failureThreshold: Number(e.target.value) })}>{[1,2,3,4,5].map(n => <option key={n} value={n}>{n} consecutive failure{n === 1 ? "" : "s"}</option>)}</select></label>
        <p className="form-note">An incident opens after the configured number of consecutive failures. A successful check resolves the incident.</p>
        {modalError && <div className="error-banner" role="alert">{modalError}</div>}
      </div><div className="modal-footer"><button type="button" className="secondary" onClick={closeModal} disabled={!!busy}>Cancel</button><button type="submit" className="primary" disabled={!!busy}>{busy === "save" ? "Saving…" : editing ? "Save changes" : "Add monitor"}</button></div></form>}
      {deleteTarget && <><div className="modal-head"><h2 id="dialog-title">Delete monitor?</h2><button className="icon-button" onClick={closeModal} aria-label="Close"><X size={21} /></button></div><div className="modal-content"><p>This will permanently delete <strong>{deleteTarget.name}</strong> and its check history. Recorded incidents and notifications remain available during their retention period.</p>{modalError && <div className="error-banner" role="alert">{modalError}</div>}</div><div className="modal-footer"><button className="secondary" onClick={closeModal} disabled={!!busy}>Cancel</button><button className="danger" disabled={!!busy} onClick={() => void mutate("delete", () => api("/api/monitors/" + deleteTarget.id, { method: "DELETE" }), true, () => setDeleteTarget(null))}>{busy === "delete" ? "Deleting…" : "Delete monitor"}</button></div></>}
      {selected && <><div className="modal-head"><div><h2 id="dialog-title">{selected.name}</h2><a className="site-url" href={selected.url} target="_blank" rel="noreferrer">{selected.url} <ExternalLink size={13} /></a></div><button className="icon-button" onClick={closeModal} aria-label="Close"><X size={21} /></button></div><div className="modal-content"><div className="detail-top"><Status monitor={selected} now={now} />{canEdit && <button className="secondary" disabled={!!busy || selected.paused} onClick={() => checkNow(selected)}><RefreshCw size={16} /> Check now</button>}</div><div className="details-grid">
        <div><label>Client</label><strong>{selected.client || "—"}</strong></div><div><label>Interval</label><strong>Every {intervalLabel(selected.intervalSec)}</strong></div><div><label><Clock3 size={15} /> Last check</label><strong>{dateLabel(selected.lastCheckedAt)}</strong></div><div><label>Next check</label><strong>{selected.paused ? "Paused" : dateLabel(selected.nextCheckAt)}</strong></div><div><label>HTTP status</label><strong>{selected.lastStatusCode ?? "—"}</strong></div><div><label><ShieldCheck size={15} /> TLS certificate expires</label><strong>{dateLabel(selected.sslExpiresAt)}</strong></div></div>
        {selected.lastError && <div className="error-banner"><CircleAlert size={17} />{selected.lastError}</div>}
        <div className="history-title"><h3><ListChecks size={18} /> Check history</h3><select aria-label="Check history range" value={historyHours} onChange={e => { setHistory(null); setHistoryHours(Number(e.target.value)); }}><option value={24}>Last 24 hours</option><option value={168}>Last 7 days</option></select></div>
        {historyError && <div className="error-banner">{historyError}</div>}
        {(() => { const records = historyHours === 24 ? checksOf(selected.id) : history; return records ? <><div className="history-summary"><Heartbeat checks={records} /><span>{uptime(records)} uptime · {avgLatency(records)} average</span></div><div className="history-table"><table><thead><tr><th>Checked at</th><th>Result</th><th>HTTP</th><th>Latency</th></tr></thead><tbody>{records.slice().sort((a,b) => b.checkedAt.localeCompare(a.checkedAt)).slice(0, 100).map(c => <tr key={c.id}><td>{dateLabel(c.checkedAt)}</td><td><span title={c.error ?? undefined} className={"status-pill " + (c.ok ? "up" : "down")}><i />{c.ok ? "Success" : "Failed"}</span>{c.error && <small className="check-error">{c.error}</small>}</td><td>{c.statusCode ?? "—"}</td><td>{c.latencyMs === null ? "—" : c.latencyMs + " ms"}</td></tr>)}</tbody></table>{!records.length && <div className="small-empty">Waiting for the first check.</div>}</div>{records.length > 100 && <p className="history-caption">Showing 100 most recent of {records.length} recorded checks in this period.</p>}</> : <div className="small-empty">Loading history…</div>; })()}
      </div><div className="modal-footer">{canEdit && <button className="secondary" onClick={() => openForm(selected)}><Pencil size={16} /> Edit monitor</button>}<button className="primary" onClick={closeModal}>Done</button></div></>}
    </dialog>
  </div>;
}

function IncidentList({ incidents }: { incidents: DashboardData["incidents"] }) {
  if (!incidents.length) return <div className="small-empty"><span className="empty-icon safe"><CircleCheck size={25} /></span><strong>No incidents recorded</strong><p>Detected outages will appear here.</p></div>;
  return <div>{incidents.map(i => <div className="event-row" key={i.id}><span className={"event-icon " + (i.resolvedAt ? "green" : "red")}>{i.resolvedAt ? <CircleCheck size={20} /> : <CircleAlert size={20} />}</span><div><strong>{i.monitorName}</strong><p>{i.reason}</p><small>Started {dateLabel(i.startedAt)}{i.resolvedAt ? " · Resolved " + dateLabel(i.resolvedAt) : ""}</small></div><span className={"status-pill " + (i.resolvedAt ? "up" : "down")}><i />{i.resolvedAt ? "Resolved" : "Open"}</span></div>)}</div>;
}
