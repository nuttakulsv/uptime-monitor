import { handle,json,verifyOrigin } from '@/lib/api';
import { createUser,listUsers } from '@/lib/admin';
export const dynamic='force-dynamic';
export async function GET(request:Request) {return handle(async()=>json(await listUsers(request)));}
export async function POST(request:Request) {return handle(async()=>{verifyOrigin(request);return json(await createUser(request,await request.json()),201);});}
