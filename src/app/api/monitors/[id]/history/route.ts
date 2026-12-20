import { handle, json } from '@/lib/api';
import { requireActor, scopeFor } from '@/lib/auth';
import { history } from '@/lib/monitors';

export const dynamic = 'force-dynamic';

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const actor = await requireActor(request);
    const hours = Number(new URL(request.url).searchParams.get('hours') ?? 24);
    return json(await history((await context.params).id, hours, scopeFor(actor)));
  });
}
