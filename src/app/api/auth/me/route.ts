import { handle,json } from '@/lib/api';
import { authState } from '@/lib/auth';
export const dynamic='force-dynamic';
export async function GET(request:Request) { return handle(async()=>json(await authState(request))); }
