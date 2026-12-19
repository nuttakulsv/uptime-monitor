import { ApiError } from './monitors';
import { isStoreError } from './store-contract';

export function json(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
}

export async function handle(operation: () => Promise<Response>) {
  try {
    return await operation();
  } catch (error) {
    if (isStoreError(error)) return json({ error: error.message }, error.status);
    if (error instanceof SyntaxError) return json({ error: 'Invalid JSON body.' }, 400);
    console.error('API error', error);
    return json({ error: 'An unexpected server error occurred.' }, 500);
  }
}

export function verifyOrigin(request: Request) {
  const origin = request.headers.get('origin');
  const requestUrl = new URL(request.url);
  const host = request.headers.get('host') ?? requestUrl.host;
  const expectedOrigin = `${requestUrl.protocol}//${host}`;
  if (origin && origin !== expectedOrigin) {
    throw new ApiError('Cross-origin requests are not allowed.', 403);
  }
  if (request.headers.get('sec-fetch-site') === 'cross-site') {
    throw new ApiError('Cross-site requests are not allowed.', 403);
  }
}
