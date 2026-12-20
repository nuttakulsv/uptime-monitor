import { handle,json,verifyOrigin } from '@/lib/api';
import { requireActor } from '@/lib/auth';
import { queueAlertTest } from '@/lib/notification-store';
export const dynamic='force-dynamic';
export async function POST(request:Request,context:{params:Promise<{id:string}>}) {
  return handle(async()=>{
    verifyOrigin(request);
    await requireActor(request,'admin');
    return json(await queueAlertTest(request,(await context.params).id),202);
  });
}
