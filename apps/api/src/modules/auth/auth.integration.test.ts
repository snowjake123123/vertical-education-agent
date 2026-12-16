import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../app';
import { closeDb, initDb, query } from '../../db/client';
import { resetDemo } from '../../db/init';
import { hashPassword, verifyPassword } from './service';

let app: FastifyInstance;

beforeAll(async () => {
  await initDb('memory://');
  await resetDemo();
  app = await buildApp({ logger: false });
}, 120000);

afterAll(async () => {
  await app.close();
  await closeDb();
});

describe('账号认证与多租户', () => {
  it('scrypt 哈希可校验且错误密码不通过', () => {
    const hash = hashPassword('Demo123456');
    expect(hash.startsWith('scrypt$')).toBe(true);
    expect(verifyPassword('Demo123456', hash)).toBe(true);
    expect(verifyPassword('wrong-pass', hash)).toBe(false);
  });

  it('演示账号密码登录成功并返回权限', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { phone: '13800000003', password: 'Demo123456' },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.token).toBeTruthy();
    expect(body.user.roleKey).toBe('consultant');
    expect(body.permissions).toContain('lead:read');
    expect(body.permissions).not.toContain('report:read');
  });

  it('密码错误返回 401', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { phone: '13800000003', password: 'bad-password' },
    });
    expect(res.statusCode).toBe(401);
  });

  it('注册新机构后租户隔离：新管理员看不到演示机构数据，可正常登录', async () => {
    const reg = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        orgName: '新芽教育',
        name: '刘校长',
        phone: '13900001111',
        password: 'StrongPass123',
        orgCode: 'xinya-edu',
      },
    });
    expect(reg.statusCode).toBe(200);
    const body = reg.json();
    expect(body.user.roleKey).toBe('admin');
    expect(body.org.code).toBe('xinya-edu');

    const leads = await app.inject({
      method: 'GET',
      url: '/api/views/leads',
      headers: { authorization: `Bearer ${body.token}` },
    });
    expect(leads.statusCode).toBe(200);
    expect(leads.json().total).toBe(0);

    const orgs = await query<{ c: number }>(`select count(*)::int as c from org`);
    expect(orgs[0].c).toBeGreaterThanOrEqual(2);

    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { phone: '13900001111', password: 'StrongPass123', orgCode: 'xinya-edu' },
    });
    expect(login.statusCode).toBe(200);
    expect(login.json().org.name).toBe('新芽教育');
  });

  it('机构编码重复时返回冲突', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        orgName: '重复机构',
        name: '张三',
        phone: '13900002222',
        password: 'StrongPass123',
        orgCode: 'xinya-edu',
      },
    });
    expect(res.statusCode).toBe(409);
  });

  it('一键体验入口仍可用', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/demo-login',
      payload: { roleKey: 'principal' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().user.roleKey).toBe('principal');
  });
});
