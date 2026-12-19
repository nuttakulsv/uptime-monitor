import { handle, json } from '@/lib/api';
import { DAY_MS, store } from '@/lib/store';
import type { DashboardData } from '@/lib/types';

export const dynamic = 'force-dynamic';

export async function GET() {
  return handle(async () => {
    const state = await store.read();
    const data: DashboardData = {
      monitors: state.monitors,
      checks: state.checks.filter(check => Date.parse(check.checkedAt) >= Date.now() - DAY_MS),
      incidents: state.incidents,
      notifications: state.notifications,
      serverTime: new Date().toISOString(),
      webhookConfigured: Boolean(process.env.MONITOR_WEBHOOK_URL),
    };
    return json(data);
  });
}
