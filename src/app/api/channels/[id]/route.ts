import { handle,json,verifyOrigin } from '@/lib/api';
import { requireActor } from '@/lib/auth';
import { updateAlertChannel,deleteAlertChannel } from '@/lib/notification-store';
export const dynamic='force-dynamic';
type Context={params:Promise<{id:string}>};
export async function PATCH(request:Request,context:Context) {
  return handle(async()=>{
    verifyOrigin(request);
    await requireActor(request,'admin');
    return json(await updateAlertChannel(request,(await context.params).id,await request.json()));
  });
}
export async function DELETE(request:Request,context:Context) {
  return handle(async()=>{
    verifyOrigin(request);
    await requireActor(request,'admin');
    await deleteAlertChannel(request,(await context.params).id);
    return new Response(null,{status:204,headers:{'Cache-Control':'no-store'}});
  });
}
