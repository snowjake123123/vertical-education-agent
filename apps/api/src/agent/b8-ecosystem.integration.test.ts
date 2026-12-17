import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app';
import { closeDb, initDb, query } from '../db/client';
import { resetDemo } from '../db/init';

const ORG = '00000000-0000-0000-0000-000000000001';
const ST_WXM = '00000000-0000-0000-0000-000000001101';

let app: FastifyInstance;
let admin = '';

function api(method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown, token = admin, headers: Record<string, string> = {}) {
  return app.inject({
    method,
    url,
    payload: payload as any,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
  });
}

function sign(secret: string, provider: string, eventId: string, event: string) {
  return crypto.createHmac('sha256', secret).update(`${provider}:${eventId}:${event}`).digest('hex');
}

beforeAll(async () => {
  await initDb('memory://');
  await resetDemo();
  app = await buildApp({ logger: false });
  await app.ready();
  admin = (await api('POST', '/api/auth/login', { phone: '13800000001', password: 'Demo123456' })).json().token;
});

afterAll(async () => {
  await app.close();
  await closeDb();
});

describe('B8 生态与合规', () => {
  it('生态适配器：默认全部 unconfigured，必填缺失时拒绝保存', async () => {
    const res = await api('GET', '/api/ops/ecosystem/adapters');
    expect(res.statusCode).toBe(200);
    expect(res.json().items.length).toBe(5);
    expect(res.json().items.every((a: any) => a.status === 'unconfigured')).toBe(true);
    expect(res.json().boundary).toContain('unconfigured');

    const missing = await api('PUT', '/api/ops/ecosystem/adapters/douyin', { config: { clientKey: 'k' } });
    expect(missing.statusCode).toBe(409);
    expect(missing.json().error.message).toContain('clientSecret');
  });

  it('配置凭据后状态变为 configured，敏感字段脱敏返回', async () => {
    const saved = await api('PUT', '/api/ops/ecosystem/adapters/douyin', {
      config: { clientKey: 'dy-demo-key', clientSecret: 'dy-demo-secret' },
      secret: 'douyin-callback-secret-123',
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().status).toBe('configured');
    expect(saved.json().config.clientSecret).toBe('****cret');
    const list = await api('GET', '/api/ops/ecosystem/adapters');
    const douyin = list.json().items.find((a: any) => a.provider === 'douyin');
    expect(douyin.status).toBe('configured');
    expect(douyin.boundary).toContain('sandbox');
  });

  it('回调：未配置返回 unconfigured；已配置校验 HMAC 并按 event_id 幂等', async () => {
    const unconfigured = await api('POST', '/api/public/ecosystem/meituan/callback', { eventId: 'mt-1', event: 'order.paid' }, '');
    expect(unconfigured.statusCode).toBe(200);
    expect(unconfigured.json().status).toBe('unconfigured');

    const body = { eventId: 'dy-1', event: 'order.paid', data: { orderId: 'A1' } };
    const sig = sign('douyin-callback-secret-123', 'douyin', body.eventId, body.event);
    const bad = await api('POST', '/api/public/ecosystem/douyin/callback', body, '', { 'x-ecosystem-signature': 'bad' });
    expect(bad.statusCode).toBe(403);

    const ok = await api('POST', '/api/public/ecosystem/douyin/callback', body, '', { 'x-ecosystem-signature': sig });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().status).toBe('accepted');
    const dup = await api('POST', '/api/public/ecosystem/douyin/callback', body, '', { 'x-ecosystem-signature': sig });
    expect(dup.json().status).toBe('duplicate');
    expect(dup.json().eventRowId).toBe(ok.json().eventRowId);

    const events = await api('GET', '/api/ops/ecosystem/events');
    expect(events.json().items.length).toBe(1);
    expect(events.json().items[0].provider).toBe('douyin');
  });

  it('对账同步：未配置返回 unconfigured 并留执行记录；配置后不伪造数据', async () => {
    const mt = await api('POST', '/api/ops/ecosystem/meituan/sync', {});
    expect(mt.statusCode).toBe(200);
    expect(mt.json().status).toBe('unconfigured');
    expect(mt.json().fetched).toBe(0);
    expect(mt.json().runId).toBeTruthy();

    const dy = await api('POST', '/api/ops/ecosystem/douyin/sync', {});
    expect(dy.json().status).toBe('not_implemented');
    expect(dy.json().created).toBe(0);
    expect(dy.json().boundary).toContain('未拉取');

    const runs = await query<any>(`select provider, status from ecosystem_sync_run where org_id=$1 order by created_at`, [ORG]);
    expect(runs.map((r) => r.status)).toEqual(['unconfigured', 'not_implemented']);
  });

  it('保险投保：未配置 unconfigured；配置后仅生成本地草稿，不伪装已投保', async () => {
    const before = await api('POST', '/api/ops/ecosystem/insurance/policies', { studentId: ST_WXM, plan: '意外险', amount: 200 });
    expect(before.statusCode).toBe(200);
    expect(before.json().status).toBe('unconfigured');
    expect(before.json().policy).toBeNull();

    await api('PUT', '/api/ops/ecosystem/adapters/insurance', {
      config: { partnerId: 'ins-partner', partnerSecret: 'ins-secret' },
      secret: 'insurance-callback-secret',
    });
    const after = await api('POST', '/api/ops/ecosystem/insurance/policies', { studentId: ST_WXM, plan: '意外险', amount: 200 });
    expect(after.statusCode).toBe(200);
    expect(after.json().status).toBe('draft');
    expect(after.json().policy.status).toBe('draft');
    expect(after.json().boundary).toContain('未向保险公司提交');
    const row = await query<any>(`select status, external_id from insurance_policy where student_id=$1`, [ST_WXM]);
    expect(row[0].status).toBe('draft');
    expect(row[0].external_id).toBeNull();
  });

  it('赛事证书：未配置 unconfigured；配置后生成本地编号并标注非主办方签发', async () => {
    const before = await api('POST', '/api/ops/ecosystem/competition/certificates', { studentId: ST_WXM, competition: '希望杯' });
    expect(before.json().status).toBe('unconfigured');

    await api('PUT', '/api/ops/ecosystem/adapters/competition', {
      config: { partnerId: 'comp-partner', partnerSecret: 'comp-secret' },
      secret: 'competition-callback-secret',
    });
    const after = await api('POST', '/api/ops/ecosystem/competition/certificates', {
      studentId: ST_WXM,
      competition: '希望杯',
      level: '省级',
      rank: '一等奖',
    });
    expect(after.statusCode).toBe(200);
    expect(after.json().status).toBe('issued');
    expect(after.json().certificate.certificate_no).toMatch(/^CERT-\d{4}-\d{4}$/);
    expect(after.json().boundary).toContain('非主办方签发');
  });

  it('直播：未配置 unconfigured；配置后返回 not_implemented 且不返回真实房间', async () => {
    const before = await api('GET', '/api/ops/ecosystem/live/rooms');
    expect(before.json().status).toBe('unconfigured');
    expect(before.json().rooms).toEqual([]);

    await api('PUT', '/api/ops/ecosystem/adapters/live', {
      config: { appId: 'live-app', appSecret: 'live-secret' },
      secret: 'live-callback-secret',
    });
    const after = await api('GET', '/api/ops/ecosystem/live/rooms');
    expect(after.json().status).toBe('not_implemented');
    expect(after.json().rooms).toEqual([]);
    expect(after.json().boundary).toContain('未返回任何真实房间');
  });
});
