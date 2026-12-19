import { handle, json, verifyOrigin } from '@/lib/api';
import { runCheck } from '@/lib/scheduler';

export const dynamic = 'force-dynamic';

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    verifyOrigin(request);
    return json(await runCheck((await context.params).id));
  });
}
