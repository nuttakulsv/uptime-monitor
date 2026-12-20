import { handle, json, verifyOrigin } from '@/lib/api';
import { createMonitor } from '@/lib/monitors';
import { requireActor, scopeFor } from '@/lib/auth';
import { store } from '@/lib/store';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  return handle(async () => json(await store.listMonitors(scopeFor(await requireActor(request)))));
}

export async function POST(request: Request) {
  return handle(async () => {
    verifyOrigin(request);
    const actor = await requireActor(request, 'operator');
    return json(await createMonitor(await request.json(), scopeFor(actor)), 201);
  });
}
