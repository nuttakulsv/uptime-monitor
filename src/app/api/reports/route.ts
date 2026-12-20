import { handle,json } from '@/lib/api';
import { getReport } from '@/lib/reports';
export const dynamic='force-dynamic';
export async function GET(request:Request) {return handle(async()=>json(await getReport(request)));}
