import { handle, json, verifyOrigin } from '@/lib/api';
import { getMonitor, updateMonitor, deleteMonitor } from '@/lib/monitors';

export const dynamic = 'force-dynamic';
type Context = { params: Promise<{ id: string }> };

export async function GET(_request: Request, context: Context) {
  return handle(async () => json(await getMonitor((await context.params).id)));
}

export async function PATCH(request: Request, context: Context) {
  return handle(async () => {
    verifyOrigin(request);
    return json(await updateMonitor((await context.params).id, await request.json()));
  });
}

export async function DELETE(request: Request, context: Context) {
  return handle(async () => {
    verifyOrigin(request);
    await deleteMonitor((await context.params).id);
    return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
  });
}
