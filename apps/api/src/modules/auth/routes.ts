import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { env } from '../../config/env';
import { AppError } from '../../shared/errors';
import { query } from '../../db/client';
import { demoLogin, findDemoUsers, loginWithPassword, registerOrg } from './service';

const phoneSchema = z.string().regex(/^1[3-9]\d{9}$/, '请输入 11 位手机号');

export function registerAuthRoutes(app: FastifyInstance) {
  app.post('/api/auth/login', async (req) => {
    const body = z
      .object({
        phone: phoneSchema,
        password: z.string().min(6).max(64),
        orgCode: z.string().max(50).optional(),
      })
      .parse(req.body);
    return loginWithPassword(app, body);
  });

  app.post('/api/auth/register', async (req) => {
    const body = z
      .object({
        orgName: z.string().min(2).max(50),
        name: z.string().min(1).max(30),
        phone: phoneSchema,
        password: z.string().min(8).max(64),
        orgCode: z
          .string()
          .regex(/^[a-z0-9-]{3,40}$/, '机构编码只能包含小写字母、数字和短横线')
          .optional(),
        campusName: z.string().max(30).optional(),
      })
      .parse(req.body);
    return registerOrg(app, body);
  });

  app.post('/api/auth/demo-login', async (req) => {
    if (!env.DEMO_MODE) throw new AppError('AUTH_REQUIRED', '演示登录已关闭', 403);
    const body = z
      .object({
        roleKey: z.enum(['admin', 'principal', 'consultant', 'teacher', 'parent']),
        userId: z.string().uuid().optional(),
      })
      .parse(req.body);
    return demoLogin(app, body.roleKey, body.userId);
  });

  app.get('/api/auth/demo-users', async () => {
    if (!env.DEMO_MODE) throw new AppError('AUTH_REQUIRED', '演示登录已关闭', 403);
    return { items: await findDemoUsers() };
  });

  app.get('/api/me', { preHandler: app.authenticate }, async (req) => {
    const auth = req.auth;
    const rows = await query<{ id: string; name: string; code: string }>(
      `select id, name, code from org where id=$1`,
      [auth.orgId],
    );
    return {
      user: {
        id: auth.userId,
        name: auth.name,
        roleKey: auth.roleKey,
        roleName: auth.roleName,
        scope: auth.scope,
        campusIds: auth.campusIds,
      },
      org: rows[0],
      permissions: [...auth.permissions].sort(),
      scope: auth.scope,
      campusIds: auth.campusIds,
    };
  });
}
