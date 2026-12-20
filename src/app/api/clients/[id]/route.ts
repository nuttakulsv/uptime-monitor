import { handle,json,verifyOrigin } from '@/lib/api';
import { updateClient,deleteClient } from '@/lib/admin';
export const dynamic='force-dynamic';
type Context={params:Promise<{id:string}>};
export async function PATCH(request:Request,context:Context) {return handle(async()=>{verifyOrigin(request);return json(await updateClient(request,(await context.params).id,await request.json()));});}
export async function DELETE(request:Request,context:Context) {return handle(async()=>{verifyOrigin(request);await deleteClient(request,(await context.params).id);return new Response(null,{status:204,headers:{'Cache-Control':'no-store'}});});}
