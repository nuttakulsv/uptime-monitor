import { handle, json, verifyOrigin } from '@/lib/api';
import { requireActor, scopeFor } from '@/lib/auth';
import { getMonitor } from '@/lib/monitors';
import { runCheck } from '@/lib/scheduler';

export const dynamic = 'force-dynamic';

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    verifyOrigin(request);
    const scope = scopeFor(await requireActor(request, 'operator'));
    const { id } = await context.params;
    await getMonitor(id, scope);
    return json(await runCheck(id, true, scope));
  });
}
