import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AppError, ConflictError, ForbiddenError, NotFoundError } from '../../shared/errors';
import type { AuthContext } from '../../shared/permissions';
import { query, withTx } from '../../db/client';
import { hashPassword } from '../auth/service';

const ROLE_CODES = ['admin', 'principal', 'consultant', 'teacher', 'parent'] as const;
const SCOPES = ['org', 'campus', 'own', 'class', 'self'] as const;

function requireOrgManage(auth: AuthContext) {
  if (!auth.permissions.has('org:manage')) {
    throw new ForbiddenError('PERM_DENIED', '只有机构管理员可以修改机构配置与成员', { permission: 'org:manage' });
  }
}

async function auditAdmin(
  auth: AuthContext,
  action: string,
  resource: string,
  resourceId: string | null,
  after: Record<string, unknown>,
) {
  await query(
    `insert into audit_log (org_id, actor_user_id, actor_role, action, resource_type, resource_id,
       decision, reason, after)
     values ($1,$2,$3,$4,$5,$6,'allow','admin',$7)`,
    [auth.orgId, auth.userId, auth.roleKey, action, resource, resourceId, JSON.stringify(after)],
  );
}

function maskKey(key?: string | null): string {
  if (!key) return '';
  if (key.length <= 8) return '****';
  return `${key.slice(0, 3)}****${key.slice(-4)}`;
}

interface OrgSettings {
  digestTime?: string;
  llm?: {
    provider?: 'rule' | 'openai';
    baseUrl?: string;
    model?: string;
    temperature?: number;
    maxTokens?: number;
    apiKey?: string;
    persona?: string;
    scripts?: string;
  };
  webhook?: { enabled?: boolean; url?: string };
  [k: string]: unknown;
}

export function registerAdminRoutes(app: FastifyInstance) {
  app.get('/api/admin/members', { preHandler: app.authenticate }, async (req) => {
    requireOrgManage(req.auth);
    const rows = await query<any>(
      `select u.id, u.name, u.phone, u.status, u.last_login_at,
              r.code as role_code, r.name as role_name, ur.scope, ur.campus_ids
       from app_user u
       join user_role ur on ur.user_id = u.id
       join app_role r on r.id = ur.role_id
       where u.org_id = $1
       order by case r.code when 'admin' then 0 when 'principal' then 1 when 'consultant' then 2
                             when 'teacher' then 3 else 4 end, u.name`,
      [req.auth.orgId],
    );
    const campuses = await query<{ id: string; name: string }>(
      `select id, name from campus where org_id=$1 order by name`,
      [req.auth.orgId],
    );
    const nameOf = new Map(campuses.map((c) => [c.id, c.name]));
    return {
      items: rows.map((r) => ({
        id: r.id,
        name: r.name,
        phone: r.phone,
        status: r.status,
        roleCode: r.role_code,
        roleName: r.role_name,
        scope: r.scope,
        campusIds: r.campus_ids ?? [],
        campusNames: (r.campus_ids ?? []).map((id: string) => nameOf.get(id) ?? id),
        lastLoginAt: r.last_login_at,
      })),
      campuses,
    };
  });

  app.post('/api/admin/members', { preHandler: app.authenticate }, async (req) => {
    requireOrgManage(req.auth);
    const body = z
      .object({
        name: z.string().min(1).max(30),
        phone: z.string().regex(/^1[3-9]\d{9}$/),
        password: z.string().min(8).max(64),
        roleCode: z.enum(ROLE_CODES),
        scope: z.enum(SCOPES).default('own'),
        campusIds: z.array(z.string().uuid()).default([]),
      })
      .parse(req.body);

    let userId = '';
    await withTx(async (tx) => {
      const role = await tx.one<{ id: string }>(`select id from app_role where code=$1`, [body.roleCode]);
      if (!role) throw new NotFoundError('角色不存在');
      const dup = await tx.one<{ id: string }>(
        `select id from app_user where org_id=$1 and phone=$2`,
        [req.auth.orgId, body.phone],
      );
      if (dup) throw new ConflictError('该手机号已在本机构注册');
      const rows = await tx.query<{ id: string }>(
        `insert into app_user (org_id, name, phone, password_hash, status)
         values ($1,$2,$3,$4,'active') returning id`,
        [req.auth.orgId, body.name, body.phone, hashPassword(body.password)],
      );
      userId = rows[0].id;
      await tx.query(
        `insert into user_role (org_id, user_id, role_id, scope, campus_ids)
         values ($1,$2,$3,$4,$5)`,
        [req.auth.orgId, userId, role.id, body.scope, `{${body.campusIds.join(',')}}`],
      );
    });
    await auditAdmin(req.auth, 'admin.member.create', 'member', userId, {
      name: body.name,
      roleCode: body.roleCode,
      scope: body.scope,
    });
    return { id: userId, ok: true };
  });

  app.patch('/api/admin/members/:id', { preHandler: app.authenticate }, async (req) => {
    requireOrgManage(req.auth);
    const params = z.object({ id: z.string().uuid() }).parse(req.params);
    const body = z
      .object({
        name: z.string().min(1).max(30).optional(),
        roleCode: z.enum(ROLE_CODES).optional(),
        scope: z.enum(SCOPES).optional(),
        campusIds: z.array(z.string().uuid()).optional(),
        status: z.enum(['active', 'disabled']).optional(),
        password: z.string().min(8).max(64).optional(),
      })
      .parse(req.body);
    if (params.id === req.auth.userId && body.status === 'disabled') {
      throw new AppError('VALIDATION_FAILED', '不能停用自己的账号', 400);
    }
    await withTx(async (tx) => {
      const user = await tx.one<{ id: string }>(
        `select id from app_user where id=$1 and org_id=$2`,
        [params.id, req.auth.orgId],
      );
      if (!user) throw new NotFoundError('成员不存在');
      const sets: string[] = [];
      const values: unknown[] = [];
      const add = (v: unknown) => {
        values.push(v);
        return `$${values.length + 1}`;
      };
      if (body.name) sets.push(`name = ${add(body.name)}`);
      if (body.status) sets.push(`status = ${add(body.status)}`);
      if (body.password) sets.push(`password_hash = ${add(hashPassword(body.password))}`);
      if (sets.length) {
        await tx.query(`update app_user set ${sets.join(', ')} where id=$1`, [params.id, ...values]);
      }
      if (body.roleCode) {
        const role = await tx.one<{ id: string }>(`select id from app_role where code=$1`, [body.roleCode]);
        if (!role) throw new NotFoundError('角色不存在');
        await tx.query(`update user_role set role_id=$1 where user_id=$2 and org_id=$3`, [
          role.id,
          params.id,
          req.auth.orgId,
        ]);
      }
      const urSets: string[] = [];
      const urVals: unknown[] = [];
      const addUr = (v: unknown) => {
        urVals.push(v);
        return `$${urVals.length + 2}`;
      };
      if (body.scope) urSets.push(`scope = ${addUr(body.scope)}`);
      if (body.campusIds) urSets.push(`campus_ids = ${addUr(`{${body.campusIds.join(',')}}`)}`);
      if (urSets.length) {
        await tx.query(`update user_role set ${urSets.join(', ')} where user_id=$1 and org_id=$2`, [
          params.id,
          req.auth.orgId,
          ...urVals,
        ]);
      }
    });
    await auditAdmin(req.auth, 'admin.member.update', 'member', params.id, { ...body, password: undefined });
    return { ok: true };
  });

  app.get('/api/admin/roles', { preHandler: app.authenticate }, async (req) => {
    requireOrgManage(req.auth);
    const roles = await query<any>(
      `select code, name, description, is_system from app_role
       order by case code when 'admin' then 0 when 'principal' then 1 when 'consultant' then 2
                             when 'teacher' then 3 else 4 end`,
    );
    const perms = await query<any>(`select code, resource, action, description from permission order by code`);
    const granted = await query<any>(
      `select r.code as role_code, p.code as perm_code
       from role_permission rp join app_role r on r.id=rp.role_id join permission p on p.id=rp.permission_id`,
    );
    const map = new Map<string, string[]>();
    for (const g of granted) {
      const arr = map.get(g.role_code) ?? [];
      arr.push(g.perm_code);
      map.set(g.role_code, arr);
    }
    return {
      roles: roles.map((r) => ({ ...r, permissions: (map.get(r.code) ?? []).sort() })),
      permissions: perms,
    };
  });

  app.patch('/api/admin/roles/:code', { preHandler: app.authenticate }, async (req) => {
    requireOrgManage(req.auth);
    const params = z.object({ code: z.string().min(2).max(30) }).parse(req.params);
    const body = z.object({ permissionCodes: z.array(z.string().min(3).max(50)).max(80) }).parse(req.body);
    if (params.code === 'admin') {
      throw new AppError('VALIDATION_FAILED', '内置管理员角色权限固定，不能修改', 400);
    }
    const role = await query<{ id: string }>(`select id from app_role where code=$1`, [params.code]);
    if (!role[0]) throw new NotFoundError('角色不存在');
    const perms = await query<{ id: string; code: string }>(`select id, code from permission`);
    const byCode = new Map(perms.map((p) => [p.code, p.id]));
    const ids = body.permissionCodes.map((c) => {
      const id = byCode.get(c);
      if (!id) throw new NotFoundError(`权限码不存在：${c}`);
      return id;
    });
    await withTx(async (tx) => {
      await tx.query(`delete from role_permission where role_id=$1`, [role[0].id]);
      for (const id of ids) {
        await tx.query(`insert into role_permission (role_id, permission_id) values ($1,$2)`, [role[0].id, id]);
      }
    });
    await auditAdmin(req.auth, 'admin.role.update', 'role', params.code, {
      permissionCodes: body.permissionCodes,
    });
    return { ok: true, roleCode: params.code, permissions: body.permissionCodes.sort() };
  });

  app.get('/api/admin/settings', { preHandler: app.authenticate }, async (req) => {
    requireOrgManage(req.auth);
    const rows = await query<{ settings: OrgSettings; name: string; code: string }>(
      `select settings, name, code from org where id=$1`,
      [req.auth.orgId],
    );
    const org = rows[0];
    const settings = org?.settings ?? {};
    const llm = settings.llm ?? {};
    return {
      org: { name: org?.name, code: org?.code },
      settings: {
        ...settings,
        llm: {
          ...llm,
          apiKey: maskKey(llm.apiKey),
          apiKeyConfigured: Boolean(llm.apiKey),
        },
      },
    };
  });

  app.put('/api/admin/settings', { preHandler: app.authenticate }, async (req) => {
    requireOrgManage(req.auth);
    const body = z
      .object({
        digestTime: z.string().regex(/^\d{2}:\d{2}$/).optional(),
        llm: z
          .object({
            provider: z.enum(['rule', 'openai']).optional(),
            baseUrl: z.string().url().optional(),
            model: z.string().min(1).max(80).optional(),
            temperature: z.number().min(0).max(2).optional(),
            maxTokens: z.number().int().min(100).max(4000).optional(),
            apiKey: z.string().max(200).optional(),
            persona: z.string().max(1200).optional(),
            scripts: z.string().max(2000).optional(),
          })
          .optional(),
        webhook: z
          .object({
            enabled: z.boolean().optional(),
            url: z.string().max(500).optional(),
          })
          .optional(),
      })
      .parse(req.body ?? {});

    const rows = await query<{ settings: OrgSettings }>(`select settings from org where id=$1`, [req.auth.orgId]);
    const current = rows[0]?.settings ?? {};
    const next: OrgSettings = { ...current };
    if (body.digestTime) next.digestTime = body.digestTime;
    if (body.llm) {
      const cur = current.llm ?? {};
      const incoming = { ...body.llm };
      const key = incoming.apiKey;
      if (key === undefined || key === '' || key.includes('****')) {
        delete incoming.apiKey;
      }
      if ((body as any).clearApiKey === true) incoming.apiKey = '';
      next.llm = { ...cur, ...incoming };
    }
    if (body.webhook) {
      next.webhook = { ...(current.webhook ?? {}), ...body.webhook };
      if (next.webhook.enabled && !next.webhook.url) {
        throw new AppError('VALIDATION_FAILED', '启用 Webhook 时必须填写地址', 400);
      }
    }
    await query(`update org set settings=$1 where id=$2`, [JSON.stringify(next), req.auth.orgId]);
    await auditAdmin(req.auth, 'admin.settings.update', 'org', req.auth.orgId, {
      llm: { ...next.llm, apiKey: maskKey(next.llm?.apiKey) },
      webhook: { ...next.webhook, url: next.webhook?.url ? maskKey(next.webhook.url) : '' },
    });
    return { ok: true, settings: { ...next, llm: { ...next.llm, apiKey: maskKey(next.llm?.apiKey) } } };
  });
}
