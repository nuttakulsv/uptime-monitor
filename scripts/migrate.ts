import { loadEnvConfig } from '@next/env';
import { getPool, migrate } from '../src/lib/postgres';

async function main() {
  loadEnvConfig(process.cwd());
  const pool = getPool();
  try {
    await migrate(pool);
    console.log('PostgreSQL schema is up to date.');
  } finally {
    await pool.end();
  }
}

main().catch(error => {
  console.error('Migration failed:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
