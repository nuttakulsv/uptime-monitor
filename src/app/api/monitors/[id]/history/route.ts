import { handle, json } from '@/lib/api';
import { history } from '@/lib/monitors';

export const dynamic = 'force-dynamic';

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const hours = Number(new URL(request.url).searchParams.get('hours') ?? 24);
    return json(await history((await context.params).id, hours));
  });
}
