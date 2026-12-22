import { loadEnvConfig } from '@next/env';
import { getPool } from '../src/lib/postgres';
import { sloMarkdown, sloReport } from '../src/lib/slo';

// npm run slo -- 90
async function main() {
  loadEnvConfig(process.cwd());
  const days = Number(process.argv[2] ?? 90);
  const pool = getPool();
  try {
    console.log(sloMarkdown(await sloReport(pool, days), days));
  } finally {
    await pool.end();
  }
}

main().catch(error => {
  console.error('SLO report failed:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
