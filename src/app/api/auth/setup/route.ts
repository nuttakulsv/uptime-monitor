import { handle,json,verifyOrigin } from '@/lib/api';
import { authState,setupAccount,sessionCookie } from '@/lib/auth';
export const dynamic='force-dynamic';
export async function POST(request:Request) {
  return handle(async()=>{
    verifyOrigin(request);
    const {user,token}=await setupAccount(request,await request.json());
    const response=json(await authState(request,user),201);
    response.headers.set('Set-Cookie',sessionCookie(request,token));
    return response;
  });
}
