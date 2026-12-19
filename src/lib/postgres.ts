import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { Pool, type PoolClient } from 'pg';

const globals = globalThis as typeof globalThis & { uptimeMonitorPool?: Pool };

export function getPool(): Pool {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required for PostgreSQL storage.');
  if (!globals.uptimeMonitorPool) {
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 10, connectionTimeoutMillis: 5000 });
    pool.on('error', () => console.error('An idle PostgreSQL connection failed.'));
    globals.uptimeMonitorPool = pool;
  }
  return globals.uptimeMonitorPool;
}

export async function transaction<T>(pool: Pool, operation: (client: PoolClient) => Promise<T>, begin = 'BEGIN'): Promise<T> {
  const client = await pool.connect();
  let releaseError: Error | undefined;
  try {
    await client.query(begin);
    const result = await operation(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      releaseError = new Error('PostgreSQL rollback failed');
    }
    throw error;
  } finally {
    client.release(releaseError);
  }
}

export async function migrate(pool = getPool()): Promise<void> {
  const directory = path.join(process.cwd(), 'db', 'migrations');
  const files = (await readdir(directory)).filter(file => /^\d+_.+\.sql$/.test(file)).sort();
  await transaction(pool, async client => {
    await client.query('SELECT pg_advisory_xact_lock(81493, 55201)');
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`);
    const { rows } = await client.query<{ version: string }>('SELECT version FROM schema_migrations');
    const applied = new Set(rows.map(row => row.version));
    for (const file of files) {
      if (applied.has(file)) continue;
      await client.query(await readFile(path.join(directory, file), 'utf8'));
      await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [file]);
    }
  });
}
