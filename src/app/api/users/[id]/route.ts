import { handle,json,verifyOrigin } from '@/lib/api';
import { updateUser } from '@/lib/admin';
export const dynamic='force-dynamic';
export async function PATCH(request:Request,context:{params:Promise<{id:string}>}) {return handle(async()=>{verifyOrigin(request);return json(await updateUser(request,(await context.params).id,await request.json()));});}
