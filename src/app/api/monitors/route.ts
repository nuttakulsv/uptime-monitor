import { handle, json, verifyOrigin } from '@/lib/api';
import { createMonitor } from '@/lib/monitors';
import { store } from '@/lib/store';

export const dynamic = 'force-dynamic';

export async function GET() {
  return handle(async () => json((await store.read()).monitors));
}

export async function POST(request: Request) {
  return handle(async () => {
    verifyOrigin(request);
    return json(await createMonitor(await request.json()), 201);
  });
}
