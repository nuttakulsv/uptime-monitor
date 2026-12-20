import { requireActor, requireDatabase, scopeFor } from './auth';
import { transaction } from './postgres';
import { StoreError, DAY_MS } from './store-contract';
import type { SlaReport, SlaRow } from './access-types';

export async function getReport(request:Request):Promise<SlaReport> {
  await requireActor(request);
  const params=new URL(request.url).searchParams;
  const now=Date.now();
  const parseTimestamp=(value:string|null, fallback:number)=>{
    if(value===null) return fallback;
    return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)?Date.parse(value):NaN;
  };
  const to=parseTimestamp(params.get('to'),now);
  const from=parseTimestamp(params.get('from'),to-DAY_MS);
  if(!Number.isFinite(from)||!Number.isFinite(to)||to<=from||to-from>7*DAY_MS||from<now-7*DAY_MS-60_000||to>now+60_000) throw new StoreError('Report window must be within the last seven days.');
  const start=new Date(from).toISOString(), end=new Date(to).toISOString();
  const clientId=params.get('clientId');
  return transaction(requireDatabase(),async db=>{
    const actor=await requireActor(request,'viewer',db);
    const scope=scopeFor(actor);
    if(clientId && scope!==null && !scope.includes(clientId)) throw new StoreError('Client not found.',404);
    const {rows}=await db.query<{
      clientId:string;clientName:string;slaTarget:string;sampleCount:string;successfulSamples:string;
      avgLatencyMs:string|null;p95LatencyMs:number|null;incidentCount:string
    }>(`
      WITH samples AS (
        SELECT m.client_id, count(*) AS samples,count(*) FILTER(WHERE c.ok) AS successes,
          avg(c.latency_ms) FILTER(WHERE c.ok) AS avg_latency,
          percentile_cont(0.95) WITHIN GROUP(ORDER BY c.latency_ms) FILTER(WHERE c.ok) AS p95_latency
        FROM checks c JOIN monitors m ON m.id=c.monitor_id WHERE c.checked_at >= $1 AND c.checked_at < $2 AND ($3::text[] IS NULL OR m.client_id=ANY($3)) AND ($4::text IS NULL OR m.client_id=$4) GROUP BY m.client_id
      ), overlap AS (
        SELECT client_id,count(*) AS incidents FROM incidents WHERE started_at < $2 AND (resolved_at IS NULL OR resolved_at>$1) AND ($3::text[] IS NULL OR client_id=ANY($3)) AND ($4::text IS NULL OR client_id=$4) GROUP BY client_id
      )
      SELECT cl.id AS "clientId",cl.name AS "clientName",cl.sla_target AS "slaTarget",
        COALESCE(s.samples,0) AS "sampleCount",COALESCE(s.successes,0) AS "successfulSamples",
        s.avg_latency AS "avgLatencyMs",s.p95_latency AS "p95LatencyMs",COALESCE(o.incidents,0) AS "incidentCount"
      FROM clients cl LEFT JOIN samples s ON s.client_id=cl.id LEFT JOIN overlap o ON o.client_id=cl.id
      WHERE ($3::text[] IS NULL OR cl.id=ANY($3)) AND ($4::text IS NULL OR cl.id=$4)
      ORDER BY cl.name,cl.id
    `,[start,end,scope,clientId]);
    if(clientId && !rows.length) throw new StoreError('Client not found.',404);
    const reportRows:SlaRow[]=rows.map(row=>{
      const sampleCount=Number(row.sampleCount),successfulSamples=Number(row.successfulSamples),slaTarget=Number(row.slaTarget);
      const uptimePercent=sampleCount?100*successfulSamples/sampleCount:null;
      return {...row,sampleCount,successfulSamples,slaTarget,uptimePercent,
        avgLatencyMs:row.avgLatencyMs===null?null:Number(row.avgLatencyMs),incidentCount:Number(row.incidentCount),
        targetMet:uptimePercent===null?null:uptimePercent>=slaTarget};
    });
    const aggregate=reportRows.reduce((a,r)=>({sampleCount:a.sampleCount+r.sampleCount,successfulSamples:a.successfulSamples+r.successfulSamples,incidentCount:a.incidentCount+r.incidentCount}),{sampleCount:0,successfulSamples:0,incidentCount:0});
    let unassignedIncidentCount=0;
    if(scope===null && !clientId){
      const {rows:orphans}=await db.query<{count:string}>('SELECT count(*) FROM incidents WHERE client_id IS NULL AND started_at<$2 AND (resolved_at IS NULL OR resolved_at>$1)',[start,end]);
      unassignedIncidentCount=Number(orphans[0].count);
    }
    return {from:start,to:end,rows:reportRows,total:{...aggregate,incidentCount:aggregate.incidentCount+unassignedIncidentCount,uptimePercent:aggregate.sampleCount?100*aggregate.successfulSamples/aggregate.sampleCount:null},unassignedIncidentCount};
  },'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
}
