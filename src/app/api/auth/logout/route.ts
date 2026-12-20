import { handle,verifyOrigin } from '@/lib/api';
import { logout,sessionCookie } from '@/lib/auth';
export const dynamic='force-dynamic';
export async function POST(request:Request) {
  return handle(async()=>{
    verifyOrigin(request);
    await logout(request);
    return new Response(null,{status:204,headers:{'Cache-Control':'no-store','Set-Cookie':sessionCookie(request,'',true)}});
  });
}
