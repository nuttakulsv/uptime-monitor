import { handle,json,verifyOrigin } from '@/lib/api';
import { authState,login,sessionCookie } from '@/lib/auth';
export const dynamic='force-dynamic';
export async function POST(request:Request) {
  return handle(async()=>{
    verifyOrigin(request);
    const {user,token}=await login(await request.json());
    const response=json(await authState(request,user));
    response.headers.set('Set-Cookie',sessionCookie(request,token));
    return response;
  });
}
