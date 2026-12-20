import { handle, json, verifyOrigin } from '@/lib/api';
import { requireActor, scopeFor } from '@/lib/auth';
import { getMonitor, updateMonitor, deleteMonitor } from '@/lib/monitors';

export const dynamic = 'force-dynamic';
type Context = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: Context) {
  return handle(async () => json(await getMonitor((await context.params).id, scopeFor(await requireActor(request)))));
}

export async function PATCH(request: Request, context: Context) {
  return handle(async () => {
    verifyOrigin(request);
    const actor = await requireActor(request, 'operator');
    return json(await updateMonitor((await context.params).id, await request.json(), scopeFor(actor)));
  });
}

export async function DELETE(request: Request, context: Context) {
  return handle(async () => {
    verifyOrigin(request);
    const actor = await requireActor(request, 'operator');
    await deleteMonitor((await context.params).id, scopeFor(actor));
    return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
  });
}
