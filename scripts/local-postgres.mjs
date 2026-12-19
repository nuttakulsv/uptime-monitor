import { access } from 'node:fs/promises';
import path from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';

async function main() {
  if (process.getuid?.() === 0) throw new Error('Run the local database as a non-root user.');
  const databaseDir = path.resolve('data', 'postgres');
  const port = Number(process.env.POSTGRES_PORT || '5432');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid POSTGRES_PORT.');

  const server = new EmbeddedPostgres({
    databaseDir,
    user: 'pulsewatch',
    password: process.env.POSTGRES_PASSWORD || 'pulsewatch-local',
    port,
    persistent: true,
    authMethod: 'scram-sha-256',
    autoRehydrateSymlinks: true,
    initdbFlags: ['--locale=C', '--encoding=UTF8'],
    postgresFlags: ['-h', '127.0.0.1'],
  });

  try {
    await access(path.join(databaseDir, 'PG_VERSION'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    await server.initialise();
  }

  await server.start();
  try {
    const client = server.getPgClient('postgres', '127.0.0.1');
    await client.connect();
    try {
      const { rowCount } = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', ['pulsewatch']);
      if (!rowCount) await client.query('CREATE DATABASE pulsewatch');
    } finally {
      await client.end();
    }
    console.log(`Local PostgreSQL ready on 127.0.0.1:${port}. Press Ctrl+C to stop.`);
    // The native child process keeps Node running. Embedded Postgres installs
    // SIGINT/SIGTERM handlers that stop it and leave the persistent data intact.
  } catch (error) {
    await server.stop();
    throw error;
  }
}

main().catch(error => {
  console.error('Local PostgreSQL failed:', error instanceof Error ? error.message : error || 'Failed to start server.');
  process.exitCode = 1;
});
