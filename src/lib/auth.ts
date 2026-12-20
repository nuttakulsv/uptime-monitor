import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import type { PoolClient } from 'pg';
import { getPool, transaction } from './postgres';
import { StoreError } from './store-contract';
import type { Actor, AuthState, ClientRecord, UserRole } from './access-types';

const SESSION_COOKIE = 'pulsewatch_session';
const SESSION_SECONDS = 12 * 60 * 60;
const roles: Record<UserRole, number> = { viewer: 0, operator: 1, admin: 2 };
type Queryable = Pick<PoolClient, 'query'>;

export function requireDatabase() {
  if (!process.env.DATABASE_URL) throw new StoreError('PostgreSQL configuration is required.', 503);
  return getPool();
}

export function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new StoreError('Enter a valid JSON object.');
  return value as Record<string, unknown>;
}

export function normalizeEmail(value: unknown) {
  if (typeof value !== 'string' || value.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim())) throw new StoreError('Enter a valid email address.');
  return value.trim().toLowerCase();
}

export function validatePassword(value: unknown): string {
  if (typeof value !== 'string' || value.length < 12 || value.length > 128) throw new StoreError('Password must contain 12–128 characters.');
  return value;
}

function derivePassword(password: string, salt: Buffer, parallelism = 3): Promise<Buffer> {
  return new Promise((resolve, reject) => scrypt(password, salt, 64, { N: 32768, r: 8, p: parallelism, maxmem: 64 * 1024 * 1024 }, (err, key) => err ? reject(err) : resolve(key)));
}

export async function hashPassword(password: string) {
  const salt = randomBytes(16);
  const key = await derivePassword(password, salt);
  return ['scrypt-v2', salt.toString('hex'), key.toString('hex')].join('$');
}

async function verifyPassword(password: string, hash?: string) {
  const [version, salt, digest] = (hash ?? '').split('$');
  const valid = (version === 'scrypt-v1' || version === 'scrypt-v2') && /^[a-f0-9]{32}$/.test(salt ?? '') && /^[a-f0-9]{128}$/.test(digest ?? '');
  const key = await derivePassword(password, valid ? Buffer.from(salt, 'hex') : Buffer.alloc(16), valid && version === 'scrypt-v1' ? 1 : 3);
  return valid && timingSafeEqual(key, Buffer.from(digest, 'hex'));
}

function sessionToken(request: Request) {
  return request.headers.get('cookie')?.split(';').map(part => part.trim()).find(part => part.startsWith(SESSION_COOKIE + '='))?.slice(SESSION_COOKIE.length + 1);
}

function tokenHash(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

export function scopeFor(actor: Actor): string[] | null {
  return actor.role === 'admin' ? null : actor.clientIds;
}

export async function readActor(request: Request, db: Queryable = requireDatabase()): Promise<Actor | null> {
  const token = sessionToken(request);
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
  const { rows } = await db.query<Actor>(`
    SELECT u.id,u.email,u.role,ARRAY(SELECT client_id FROM user_clients WHERE user_id=u.id ORDER BY client_id) AS "clientIds"
    FROM sessions s JOIN users u ON u.id=s.user_id
    WHERE s.token_hash=$1 AND s.expires_at>now() AND u.enabled
  `, [tokenHash(token)]);
  return rows[0] ?? null;
}

export async function requireActor(request: Request, minimumRole: UserRole = 'viewer', db?: Queryable): Promise<Actor> {
  const actor = await readActor(request, db);
  if (!actor) throw new StoreError('Sign in required.', 401);
  if (roles[actor.role] < roles[minimumRole]) throw new StoreError('Access denied.', 403);
  return actor;
}

export async function listClients(actor: Actor, db: Queryable = requireDatabase()): Promise<ClientRecord[]> {
  const { rows } = await db.query<{id:string;name:string;slaTarget:string;createdAt:Date}>(`
    SELECT id,name,sla_target AS "slaTarget",created_at AS "createdAt" FROM clients
    WHERE ($1::text[] IS NULL OR id=ANY($1)) ORDER BY name,id
  `, [scopeFor(actor)]);
  return rows.map(row => ({ ...row, slaTarget: Number(row.slaTarget), createdAt: row.createdAt.toISOString() }));
}

function setupAllowed(request: Request) {
  const host = request.headers.get('host') ?? new URL(request.url).host;
  return process.env.PULSEWATCH_ALLOW_LOCAL_SETUP === 'true' && /^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(host);
}

export async function authState(request: Request, actorOverride?: Actor): Promise<AuthState> {
  if (!process.env.DATABASE_URL) return { user: null, clients: [], setupRequired: false, setupAllowed: false, databaseConfigured: false };
  const db = requireDatabase();
  const user = actorOverride ?? await readActor(request, db);
  const { rows } = await db.query<{exists:boolean}>('SELECT EXISTS(SELECT 1 FROM users) AS exists');
  const setupRequired = !rows[0].exists;
  return { user, clients: user ? await listClients(user, db) : [], setupRequired, setupAllowed: setupRequired && setupAllowed(request), databaseConfigured: true };
}

async function newSession(db: Queryable, userId: string) {
  const token = randomBytes(32).toString('hex');
  await db.query('DELETE FROM sessions WHERE expires_at<=now()');
  await db.query('INSERT INTO sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+$3*interval \'1 second\')', [tokenHash(token), userId, SESSION_SECONDS]);
  return token;
}

export function sessionCookie(request: Request, token: string, clear = false) {
  const secure = process.env.PULSEWATCH_SECURE_COOKIES === 'true' || new URL(request.url).protocol === 'https:';
  return `${SESSION_COOKIE}=${clear ? '' : token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${clear ? 0 : SESSION_SECONDS}${secure ? '; Secure' : ''}`;
}

export async function setupAccount(request: Request, value: unknown) {
  const pool = requireDatabase();
  if (!setupAllowed(request)) throw new StoreError('Local setup is disabled.', 403);
  const input = object(value);
  const email = normalizeEmail(input.email);
  const {rowCount} = await pool.query('SELECT 1 FROM users LIMIT 1');
  if (rowCount) throw new StoreError('Setup has already been completed.', 409);
  const password = await hashPassword(validatePassword(input.password));
  return transaction(pool, async db => {
    await lockAdminChanges(db);
    const { rowCount } = await db.query('SELECT 1 FROM users LIMIT 1');
    if (rowCount) throw new StoreError('Setup has already been completed.', 409);
    const user: Actor = {id:randomUUID(),email,role:'admin',clientIds:[]};
    await db.query('INSERT INTO users(id,email,password_hash,role) VALUES($1,$2,$3,$4)', [user.id,email,password,user.role]);
    return { user, token: await newSession(db, user.id) };
  });
}

export async function lockAdminChanges(db: Queryable) {
  await db.query('SELECT pg_advisory_xact_lock(81493,55202)');
}

const invalidLogin = () => new StoreError('Invalid email or password.', 401);

export async function login(value: unknown) {
  const db = requireDatabase();
  const input = object(value);
  let email: string;
  try { email = normalizeEmail(input.email); } catch { throw invalidLogin(); }
  if (typeof input.password !== 'string' || input.password.length > 128) throw invalidLogin();
  const password = input.password;
  const result = await transaction(db, async client => {
    const key = tokenHash(email);
    // Serialize attempts, including unknown accounts, to make throttling persistent across instances.
    await client.query('SELECT pg_advisory_xact_lock(81493,55203)');
    await client.query("DELETE FROM login_attempts WHERE updated_at < now() - interval '24 hours'");
    const keys = ['global', key];
    const { rows: attempts } = await client.query<{blocked:boolean}>('SELECT blocked_until>now() AS blocked FROM login_attempts WHERE key=ANY($1)', [keys]);
    if (attempts.some(row => row.blocked)) return { blocked:true } as const;
    const { rows } = await client.query<Actor & {password_hash:string;enabled:boolean}>(`
      SELECT u.id,u.email,u.role,u.password_hash,u.enabled,
      ARRAY(SELECT client_id FROM user_clients WHERE user_id=u.id ORDER BY client_id) AS "clientIds"
      FROM users u WHERE lower(email)=$1 FOR UPDATE
    `, [email]);
    const found = rows[0];
    if (!await verifyPassword(password, found?.password_hash) || !found?.enabled) {
      for (const attemptKey of keys) {
        const limit = attemptKey === 'global' ? 100 : 5;
        await client.query(`
          INSERT INTO login_attempts(key, failures, window_started_at, updated_at) VALUES($1,1,now(),now())
          ON CONFLICT(key) DO UPDATE SET
          failures=CASE WHEN login_attempts.window_started_at < now()-interval '15 minutes' THEN 1 ELSE login_attempts.failures+1 END,
          window_started_at=CASE WHEN login_attempts.window_started_at < now()-interval '15 minutes' THEN now() ELSE login_attempts.window_started_at END,
          blocked_until=CASE WHEN login_attempts.window_started_at >= now()-interval '15 minutes' AND login_attempts.failures+1 >= $2 THEN now()+interval '15 minutes' ELSE NULL END,
          updated_at=now()
        `, [attemptKey, limit]);
      }
      return { blocked:false } as const;
    }
    await client.query('DELETE FROM login_attempts WHERE key=$1', [key]);
    const user: Actor = {id:found.id,email:found.email,role:found.role,clientIds:found.clientIds};
    return { user, token: await newSession(client, user.id) };
  });
  if ('user' in result && result.user) return result;
  if (result.blocked) throw new StoreError('Too many login attempts. Try again later.', 429);
  throw invalidLogin();
}

export async function logout(request: Request) {
  const token = sessionToken(request);
  if (process.env.DATABASE_URL && token && /^[a-f0-9]{64}$/.test(token)) {
    await requireDatabase().query('DELETE FROM sessions WHERE token_hash=$1', [tokenHash(token)]);
  }
}
