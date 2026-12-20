import { handle, json } from '@/lib/api';
import { requireActor, scopeFor } from '@/lib/auth';
import { store } from '@/lib/store';
import type { DashboardData } from '@/lib/types';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  return handle(async () => {
    const snapshot = await store.dashboard(scopeFor(await requireActor(request)));
    const data: DashboardData = {
      ...snapshot,
      storageBackend: store.backend,
      serverTime: new Date().toISOString(),
      webhookConfigured: Boolean(process.env.MONITOR_WEBHOOK_URL),
    };
    return json(data);
  });
}
