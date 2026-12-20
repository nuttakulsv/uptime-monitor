import { handle,json,verifyOrigin } from '@/lib/api';
import { requireActor,scopeFor } from '@/lib/auth';
import { createAlertChannel,listAlertChannels } from '@/lib/notification-store';
import { notificationKeyConfigured } from '@/lib/notification-security';
export const dynamic='force-dynamic';
export async function GET(request:Request) {
  return handle(async()=>{
    const actor=await requireActor(request);
    const clientId=new URL(request.url).searchParams.get('clientId')??undefined;
    const channels=await listAlertChannels(scopeFor(actor),clientId);
    return json({channels,keyConfigured:notificationKeyConfigured()});
  });
}
export async function POST(request:Request) {
  return handle(async()=>{
    verifyOrigin(request);
    await requireActor(request,'admin');
    return json(await createAlertChannel(request,await request.json()),201);
  });
}
