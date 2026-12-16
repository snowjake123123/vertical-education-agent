import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { RoleKey, Scope } from '@va/shared';
import type { AuthContext } from '../../shared/permissions';
import { AppError, ConflictError } from '../../shared/errors';
import { query, withTx } from '../../db/client';
import { ROLE_LABELS } from '@va/shared';
import { env } from '../../config/env';

export interface JwtPayload {
  sub: string;
  name: string;
  orgId: string;
  roleKey: RoleKey;
  roleName: string;
  scope: Scope;
  campusIds: string[];
  permissions: string[];
}

export interface SessionUser {
  id: string;
  name: string;
  phone?: string | null;
  roleKey: string;
  roleName: string;
  scope: Scope;
  campusIds: string[];
}

export interface AuthSession {
  token: string;
  user: SessionUser;
  org: { id: string; name: string; code?: string };
  permissions: string[];
  demo: boolean;
}

interface UserRow {
  id: string;
  name: string;
  phone: string | null;
  status: string;
  org_id: string;
  org_name: string;
  org_code: string;
  role_key: string;
  role_name: string;
  scope: Scope;
  campus_ids: string[];
  password_hash: string | null;
}

const USER_SELECT = `
  select u.id, u.name, u.phone, u.status, u.org_id, o.name as org_name, o.code as org_code,
         r.code as role_key, r.name as role_name, ur.scope, ur.campus_ids, u.password_hash
  from app_user u
  join org o on o.id = u.org_id
  join user_role ur on ur.user_id = u.id
  join app_role r on r.id = ur.role_id`;

/** scrypt 哈希，格式 scrypt$salt$hash；与 seed 中演示账号兼容 */
export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

export function verifyPassword(password: string, stored?: string | null): boolean {
  if (!stored) return false;
  const parts = stored.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, expected] = parts;
  try {
    const actual = scryptSync(password, salt, 64);
    const target = Buffer.from(expected, 'hex');
    return actual.length === target.length && timingSafeEqual(actual, target);
  } catch {
    return false;
  }
}

async function permissionCodesFor(roleCode: string): Promise<string[]> {
  const rows = await query<{ code: string }>(
    `select p.code from role_permission rp
     join permission p on p.id = rp.permission_id
     join app_role r on r.id = rp.role_id
     where r.code = $1 order by p.code`,
    [roleCode],
  );
  return rows.map((r) => r.code);
}

export async function buildAuthContext(payload: JwtPayload): Promise<AuthContext> {
  // 每次请求从数据库重新解析角色/作用域/权限，管理员调整角色后立即生效
  const rows = await query<UserRow>(
    `${USER_SELECT}
     where u.id = $1 and u.org_id = $2
     order by case when r.code = $3 then 0 else 1 end, ur.created_at asc
     limit 1`,
    [payload.sub, payload.orgId, payload.roleKey],
  );
  const row = rows[0];
  if (!row || row.status !== 'active') {
    throw new AppError('AUTH_REQUIRED', '账号已停用，请重新登录', 401);
  }
  const permissions = await permissionCodesFor(row.role_key);
  return {
    userId: row.id,
    name: row.name,
    orgId: row.org_id,
    roleKey: row.role_key as RoleKey,
    roleName: row.role_name,
    scope: row.scope,
    campusIds: row.campus_ids ?? [],
    permissions: new Set(permissions),
  };
}

export function registerAuth(app: FastifyInstance) {
  app.decorate('authenticate', async (req: FastifyRequest, _reply: FastifyReply) => {
    try {
      await req.jwtVerify();
    } catch {
      throw new AppError('AUTH_REQUIRED', '请先登录', 401);
    }
    req.auth = await buildAuthContext(req.user as unknown as JwtPayload);
  });
}

function toSession(app: FastifyInstance, row: UserRow, permissions: string[], demo: boolean): AuthSession {
  const payload: JwtPayload = {
    sub: row.id,
    name: row.name,
    orgId: row.org_id,
    roleKey: row.role_key as RoleKey,
    roleName: row.role_name ?? ROLE_LABELS[row.role_key as RoleKey],
    scope: row.scope,
    campusIds: row.campus_ids ?? [],
    permissions,
  };
  const token = app.jwt.sign(payload, { expiresIn: env.JWT_TTL_SECONDS });
  return {
    token,
    user: {
      id: row.id,
      name: row.name,
      phone: row.phone,
      roleKey: row.role_key,
      roleName: payload.roleName,
      scope: row.scope,
      campusIds: row.campus_ids ?? [],
    },
    org: { id: row.org_id, name: row.org_name, code: row.org_code },
    permissions,
    demo,
  };
}

export async function loginWithPassword(
  app: FastifyInstance,
  input: { phone: string; password: string; orgCode?: string },
): Promise<AuthSession> {
  const params: unknown[] = [input.phone];
  let sql = `${USER_SELECT} where u.phone = $1`;
  if (input.orgCode) {
    params.push(input.orgCode);
    sql += ` and o.code = $${params.length}`;
  }
  sql += ` order by u.created_at asc`;
  const rows = await query<UserRow>(sql, params);
  if (!rows.length) {
    throw new AppError('AUTH_REQUIRED', '手机号或密码不正确', 401);
  }
  const orgIds = new Set(rows.map((r) => r.org_id));
  if (orgIds.size > 1) {
    throw new AppError('AUTH_REQUIRED', '该手机号属于多个机构，请填写机构编码后再登录', 401);
  }
  const row = rows[0];
  if (row.status !== 'active') throw new AppError('AUTH_REQUIRED', '账号已停用，请联系机构管理员', 401);
  if (!verifyPassword(input.password, row.password_hash)) {
    throw new AppError('AUTH_REQUIRED', '手机号或密码不正确', 401);
  }
  await query(`update app_user set last_login_at = now() where id = $1`, [row.id]);
  return toSession(app, row, await permissionCodesFor(row.role_key), false);
}

function orgCodeFrom(name: string): string {
  return `org-${randomBytes(4).toString('hex')}`;
}

export async function registerOrg(
  app: FastifyInstance,
  input: { orgName: string; name: string; phone: string; password: string; orgCode?: string; campusName?: string },
): Promise<AuthSession> {
  if (input.password.length < 8) {
    throw new AppError('VALIDATION_FAILED', '密码至少 8 位', 400);
  }
  let orgId = '';
  let userId = '';
  await withTx(async (tx) => {
    const code = (input.orgCode ?? orgCodeFrom(input.orgName)).trim();
    const exists = await tx.one<{ id: string }>(`select id from org where code = $1`, [code]);
    if (exists) throw new ConflictError('机构编码已被占用，请更换');
    const org = await tx.query<{ id: string }>(
      `insert into org (code, name, settings) values ($1,$2,$3) returning id`,
      [
        code,
        input.orgName,
        JSON.stringify({
          digestTime: '08:00',
          llm: {
            provider: 'rule',
            baseUrl: env.LLM_BASE_URL,
            model: env.LLM_MODEL,
            temperature: 0.2,
            maxTokens: env.LLM_MAX_OUTPUT_TOKENS,
            apiKey: '',
            persona: `你是${input.orgName}的招生与教学业务助理，语气专业、简洁。`,
            scripts: '',
          },
          webhook: { enabled: false, url: '' },
        }),
      ],
    );
    orgId = org[0].id;
    await tx.query(
      `insert into campus (org_id, name, address) values ($1,$2,$3)`,
      [orgId, input.campusName?.trim() || '主校区', null],
    );
    const role = await tx.one<{ id: string }>(`select id from app_role where code = 'admin'`);
    if (!role) throw new AppError('INTERNAL', '系统角色未初始化', 500);
    const user = await tx.query<{ id: string }>(
      `insert into app_user (org_id, name, phone, password_hash, status)
       values ($1,$2,$3,$4,'active') returning id`,
      [orgId, input.name, input.phone, hashPassword(input.password)],
    );
    userId = user[0].id;
    await tx.query(
      `insert into user_role (org_id, user_id, role_id, scope, campus_ids) values ($1,$2,$3,'org','{}')`,
      [orgId, userId, role.id],
    );
  });

  const rows = await query<UserRow>(`${USER_SELECT} where u.id = $1 and u.org_id = $2 limit 1`, [userId, orgId]);
  if (!rows[0]) throw new AppError('INTERNAL', '注册后读取账号失败', 500);
  return toSession(app, rows[0], await permissionCodesFor('admin'), false);
}

export interface DemoUser {
  id: string;
  name: string;
  role_key: RoleKey;
  role_name: string;
  scope: Scope;
  campus_ids: string[];
  org_id: string;
  org_name: string;
}

export async function findDemoUsers(orgId?: string): Promise<DemoUser[]> {
  const params: unknown[] = [];
  let where = `u.status='active'`;
  if (orgId) {
    params.push(orgId);
    where += ` and u.org_id=$1`;
  } else {
    params.push(env.DEMO_ORG_CODE);
    where += ` and o.code=$1`;
  }
  return query<DemoUser>(
    `select u.id, u.name, r.code as role_key, r.name as role_name, ur.scope, ur.campus_ids,
            u.org_id, o.name as org_name
     from app_user u
     join user_role ur on ur.user_id=u.id
     join app_role r on r.id=ur.role_id
     join org o on o.id=u.org_id
     where ${where} and r.code in ('admin','principal','consultant','teacher','parent')
     order by case r.code when 'admin' then 0 when 'principal' then 1 when 'consultant' then 2 when 'teacher' then 3 else 4 end, u.name`,
    params,
  );
}

export async function demoLogin(app: FastifyInstance, roleKey: RoleKey, userId?: string): Promise<AuthSession> {
  const params: unknown[] = [roleKey, env.DEMO_ORG_CODE];
  let sql = `${USER_SELECT} where r.code = $1 and u.status = 'active' and o.code = $2`;
  if (userId) {
    params.push(userId);
    sql += ` and u.id = $3`;
  }
  sql += ` order by u.id limit 1`;
  const rows = await query<UserRow>(sql, params);
  const row = rows[0];
  if (!row) throw new AppError('AUTH_REQUIRED', '演示账号不存在', 401);
  return toSession(app, row, await permissionCodesFor(row.role_key), true);
}
