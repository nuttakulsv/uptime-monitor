import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { transaction } from './postgres';
import { StoreError } from './store-contract';
import { hashPassword, lockAdminChanges, normalizeEmail, object, requireActor, requireDatabase, validatePassword } from './auth';
import type { ClientRecord, UserRecord, UserRole } from './access-types';

function clientInput(value: unknown, base?: ClientRecord) {
  const input = { ...base, ...object(value) };
  if (typeof input.name !== 'string' || !input.name.trim() || input.name.trim().length > 120) throw new StoreError('Client name must contain 1–120 characters.');
  if (typeof input.slaTarget !== 'number' || !Number.isFinite(input.slaTarget) || input.slaTarget < 0 || input.slaTarget > 100) throw new StoreError('SLA target must be between 0 and 100.');
  return { name: input.name.trim(), slaTarget: input.slaTarget };
}

const clientColumns = 'id,name,sla_target AS "slaTarget",created_at AS "createdAt"';
type ClientRow = Omit<ClientRecord,'createdAt'|'slaTarget'> & {createdAt:Date;slaTarget:string};
function clientRecord(row: ClientRow): ClientRecord {
  return {...row,createdAt:row.createdAt.toISOString(),slaTarget:Number(row.slaTarget)};
}

async function adminTransaction<T>(request: Request, run: (db: PoolClient)=>Promise<T>) {
  await requireActor(request,'admin');
  try {
    return await transaction(requireDatabase(), async db => {
      await lockAdminChanges(db);
      await requireActor(request,'admin',db);
      return run(db);
    });
  } catch (error) {
    const code = (error as {code?:string})?.code;
    if (code==='23505') throw new StoreError('That name or email already exists.',409);
    if (code==='23503') throw new StoreError('The record is still referenced.',409);
    throw error;
  }
}

export function createClient(request: Request, value: unknown) {
  return adminTransaction(request, async db => {
    const input=clientInput(value);
    const {rows}=await db.query<ClientRow>(`INSERT INTO clients(id,name,sla_target) VALUES($1,$2,$3) RETURNING ${clientColumns}`,[randomUUID(),input.name,input.slaTarget]);
    return clientRecord(rows[0]);
  });
}

export function updateClient(request: Request, id: string, value: unknown) {
  return adminTransaction(request, async db => {
    const {rows}=await db.query<ClientRow>(`SELECT ${clientColumns} FROM clients WHERE id=$1 FOR UPDATE`,[id]);
    if (!rows[0]) throw new StoreError('Client not found.',404);
    const input=clientInput(value,clientRecord(rows[0]));
    const result=await db.query<ClientRow>(`UPDATE clients SET name=$2,sla_target=$3 WHERE id=$1 RETURNING ${clientColumns}`,[id,input.name,input.slaTarget]);
    return clientRecord(result.rows[0]);
  });
}

export function deleteClient(request: Request,id:string) {
  return adminTransaction(request, async db => {
    const {rowCount}=await db.query('SELECT id FROM clients WHERE id=$1 FOR UPDATE',[id]);
    if (!rowCount) throw new StoreError('Client not found.',404);
    const {rows}=await db.query<{used:boolean}>(`SELECT EXISTS(SELECT 1 FROM monitors WHERE client_id=$1 UNION ALL SELECT 1 FROM incidents WHERE client_id=$1 UNION ALL SELECT 1 FROM notifications WHERE client_id=$1 UNION ALL SELECT 1 FROM user_clients WHERE client_id=$1) AS used`,[id]);
    if (rows[0].used) throw new StoreError('Client is still referenced.',409);
    await db.query('DELETE FROM clients WHERE id=$1',[id]);
  });
}

type UserRow = Omit<UserRecord,'createdAt'> & {createdAt:Date};
const userColumns = `u.id,u.email,u.role,u.enabled,u.created_at AS "createdAt",ARRAY(SELECT client_id FROM user_clients WHERE user_id=u.id ORDER BY client_id) AS "clientIds"`;
function userRecord(row: UserRow): UserRecord { return {...row,createdAt:row.createdAt.toISOString()}; }

export async function listUsers(request: Request) {
  await requireActor(request,'admin');
  const {rows}=await requireDatabase().query<UserRow>(`SELECT ${userColumns} FROM users u ORDER BY email,id`);
  return rows.map(userRecord);
}

function userInput(value:unknown, base?:UserRecord) {
  const input: Record<string, unknown> = {...base,...object(value)};
  const email=normalizeEmail(input.email);
  if (input.role!=='admin' && input.role!=='operator' && input.role!=='viewer') throw new StoreError('Invalid user role.');
  if (!Array.isArray(input.clientIds) || input.clientIds.some(id=>typeof id!=='string' || !id || id.length>120) || input.clientIds.length>500) throw new StoreError('Invalid clients.');
  const clientIds=[...new Set(input.clientIds as string[])];
  const enabled=input.enabled===undefined?true:input.enabled;
  if(typeof enabled!=='boolean') throw new StoreError('Enabled must be true or false.');
  const password=input.password===undefined && base?null:validatePassword(input.password);
  return {email,role:input.role as UserRole,clientIds,enabled,password};
}

async function assignClients(db:PoolClient,id:string,clientIds:string[]) {
  const {rowCount}=await db.query('SELECT id FROM clients WHERE id=ANY($1::text[]) FOR KEY SHARE',[clientIds]);
  if(rowCount!==clientIds.length) throw new StoreError('One or more clients do not exist.');
  await db.query('DELETE FROM user_clients WHERE user_id=$1',[id]);
  await db.query('INSERT INTO user_clients(user_id,client_id) SELECT $1,unnest($2::text[])',[id,clientIds]);
}

async function fetchUser(db:PoolClient,id:string) {
  const {rows}=await db.query<UserRow>(`SELECT ${userColumns} FROM users u WHERE u.id=$1`,[id]);
  if(!rows[0]) throw new StoreError('User not found.',404);
  return userRecord(rows[0]);
}

export function createUser(request:Request,value:unknown) {
  return adminTransaction(request,async db=>{
    const input=userInput(value);
    const id=randomUUID();
    const password=await hashPassword(input.password!);
    await db.query('INSERT INTO users(id,email,password_hash,role,enabled) VALUES($1,$2,$3,$4,$5)',[id,input.email,password,input.role,input.enabled]);
    await assignClients(db,id,input.clientIds);
    return fetchUser(db,id);
  });
}

export function updateUser(request:Request,id:string,value:unknown) {
  return adminTransaction(request,async db=>{
    const base=await fetchUser(db,id);
    const input=userInput(value,base);
    if(base.role==='admin' && base.enabled && (input.role!=='admin' || !input.enabled)) {
      const {rowCount}=await db.query("SELECT id FROM users WHERE role='admin' AND enabled AND id<>$1",[id]);
      if(!rowCount) throw new StoreError('At least one enabled admin is required.',409);
    }
    const password=input.password?await hashPassword(input.password):null;
    await db.query('UPDATE users SET email=$2,role=$3,enabled=$4,password_hash=COALESCE($5,password_hash) WHERE id=$1',[id,input.email,input.role,input.enabled,password]);
    await assignClients(db,id,input.clientIds);
    await db.query('DELETE FROM sessions WHERE user_id=$1',[id]);
    return fetchUser(db,id);
  });
}
