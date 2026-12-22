import type { Pool } from 'pg';

export interface SloRow {
  client: string;
  monitor: string;
  target: number;
  days: number;
  samples: number;
  failures: number;
  uptime: number;
  /** Share of the allowed failures already used, in percent. Above 100 means the target is missed. */
  budgetUsed: number;
  incidents: number;
}

/** Uptime over up to 400 days, from the daily totals rather than the raw checks. */
export async function sloReport(pool: Pool, days: number): Promise<SloRow[]> {
  if (!Number.isInteger(days) || days < 1 || days > 400) throw new Error('Days must be a whole number from 1 to 400.');
  const { rows } = await pool.query<{ client: string; monitor: string; target: string; days: string; samples: string; successes: string; incidents: string }>(`
    SELECT c.name AS client, m.name AS monitor, c.sla_target AS target, count(*) AS days,
      sum(d.samples) AS samples, sum(d.successes) AS successes,
      (SELECT count(*) FROM incidents i WHERE i.monitor_id=m.id
        AND COALESCE(i.resolved_at, now()) >= (now() AT TIME ZONE 'UTC')::date - ($1::int - 1)) AS incidents
    FROM daily_uptime d JOIN monitors m ON m.id=d.monitor_id JOIN clients c ON c.id=m.client_id
    WHERE d.day > (now() AT TIME ZONE 'UTC')::date - $1::int
    GROUP BY c.name, m.id, m.name, c.sla_target ORDER BY c.name, m.name, m.id`, [days]);
  return rows.map(row => {
    const samples = Number(row.samples), target = Number(row.target);
    const failures = samples - Number(row.successes);
    const allowed = samples * (1 - target / 100);
    return {
      client: row.client, monitor: row.monitor, target, days: Number(row.days), samples, failures,
      uptime: 100 * Number(row.successes) / samples,
      budgetUsed: failures === 0 ? 0 : allowed === 0 ? Infinity : 100 * failures / allowed,
      incidents: Number(row.incidents),
    };
  });
}

/** Rounded down, so 99.899% never prints as a met 99.9% target. */
const floor = (value: number, digits: number) => (Math.floor(value * 10 ** digits + 1e-6) / 10 ** digits).toFixed(digits);

export function sloMarkdown(rows: SloRow[], days: number) {
  return [
    `# Uptime, last ${days} days`, '',
    'Share of successful checks per monitor. Days are UTC. "Days" is how many of them have data.', '',
    '| Client | Monitor | Target | Uptime | Error budget used | Failed checks | Incidents | Days |',
    '|---|---|---:|---:|---:|---:|---:|---:|',
    ...rows.map(row => `| ${row.client} | ${row.monitor} | ${row.target}% | ${floor(row.uptime, 3)}% | ${Number.isFinite(row.budgetUsed) ? Math.ceil(row.budgetUsed) + '%' : 'no budget'} | ${row.failures} / ${row.samples} | ${row.incidents} | ${row.days} |`),
  ].join('\n');
}
