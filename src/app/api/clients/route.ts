import { handle,json,verifyOrigin } from '@/lib/api';
import { listClients,requireActor } from '@/lib/auth';
import { createClient } from '@/lib/admin';
export const dynamic='force-dynamic';
export async function GET(request:Request) {return handle(async()=>json(await listClients(await requireActor(request))));}
export async function POST(request:Request) {return handle(async()=>{verifyOrigin(request);return json(await createClient(request,await request.json()),201);});}
