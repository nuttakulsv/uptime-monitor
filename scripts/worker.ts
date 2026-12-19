import { loadEnvConfig } from '@next/env';

async function main() {
  loadEnvConfig(process.cwd());
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required for the standalone worker.');

  const { store } = await import('../src/lib/store');
  const { getPool } = await import('../src/lib/postgres');
  const { startScheduler, stopScheduler } = await import('../src/lib/scheduler');
  const pool = getPool();
  let stopping = false;

  async function shutdown() {
    if (stopping) return;
    stopping = true;
    console.info('Stopping uptime monitor worker.');
    try {
      await stopScheduler();
    } finally {
      await pool.end();
    }
  }

  const onSignal = () => {
    void shutdown().catch(() => {
      console.error('Worker shutdown failed.');
      process.exitCode = 1;
    });
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  try {
    await store.initialize();
    if (stopping) return;
    startScheduler(true);
    console.info('Uptime monitor worker started:', store.backend);
  } catch (error) {
    await shutdown();
    throw error;
  }
}

main().catch(error => {
  console.error('Worker startup failed:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
