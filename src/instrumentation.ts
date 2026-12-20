export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { store } = await import('./lib/store');
    if (store.backend !== 'postgres') {
      console.info('Database required for authenticated monitoring. Configure DATABASE_URL.');
      return;
    }
    await store.initialize();
    console.info('Uptime monitor storage:', store.backend);
    if (process.env.MONITOR_SCHEDULER_ENABLED !== 'false') {
      const { startScheduler } = await import('./lib/scheduler');
      startScheduler();
    }
  }
}
