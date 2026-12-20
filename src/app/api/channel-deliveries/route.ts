import { handle,json } from '@/lib/api';
import { requireActor,scopeFor } from '@/lib/auth';
import { listAlertDeliveries } from '@/lib/notification-store';
export const dynamic='force-dynamic';
export async function GET(request:Request) {
  return handle(async()=>{
    const actor=await requireActor(request);
    const params=new URL(request.url).searchParams;
    const limit=params.has('limit')?Number(params.get('limit')):undefined;
    return json(await listAlertDeliveries(scopeFor(actor),params.get('clientId')??undefined,params.get('channelId')??undefined,limit));
  });
}
