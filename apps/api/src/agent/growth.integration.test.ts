import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app';
import { closeDb, initDb, query } from '../db/client';
import { resetDemo } from '../db/init';

let app: FastifyInstance;

async function login(phone = '13800000002', password = 'Demo123456') {
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { phone, password } });
  expect(res.statusCode).toBe(200);
  return { token: res.json().token as string, auth: `Bearer ${res.json().token}` };
}

async function req(auth: string, method: 'GET' | 'POST' | 'PUT', url: string, payload?: Record<string, unknown>) {
  return app.inject({ method, url, headers: { authorization: auth }, payload });
}

beforeAll(async () => {
  await initDb('memory://');
  await resetDemo();
  app = await buildApp({ logger: process.env.TEST_LOG === '1' });
}, 120000);

afterAll(async () => {
  await app.close();
  await closeDb();
});

describe('增长链：活动、落地页、归因、渠道、转介绍', () => {
  it('落地页可访问，报名自动建线索并归因活动与推荐码', async () => {
    const pub = await app.inject({ method: 'GET', url: '/api/public/campaigns/spring-math-trial' });
    expect(pub.statusCode).toBe(200);
    expect(pub.json().name).toContain('数学');
    const qr = await app.inject({ method: 'GET', url: '/api/public/campaigns/spring-math-trial/qr.svg' });
    expect(qr.statusCode).toBe(200);
    expect(qr.headers['content-type']).toContain('image/svg+xml');

    const reg = await app.inject({
      method: 'POST',
      url: '/api/public/campaigns/spring-math-trial/register',
      payload: { name: '报名测试', phone: '13911112222', grade: '三年级', ref: 'WXM8R' },
    });
    if (reg.statusCode !== 200) throw new Error(reg.body);
    expect(reg.statusCode).toBe(200);
    const body = reg.json();
    expect(body.duplicate).toBe(false);
    const lead = await query<any>(`select * from lead where id=$1`, [body.leadId]);
    expect(lead[0].channel).toBe('referral');
    expect(lead[0].campaign_id).toBeTruthy();
    const referral = await query<any>(`select * from referral where code='WXM8R'`);
    expect(referral[0].invitee_lead_id).toBe(body.leadId);

    const again = await app.inject({
      method: 'POST',
      url: '/api/public/campaigns/spring-math-trial/register',
      payload: { name: '报名测试', phone: '13911112222' },
    });
    expect(again.json().duplicate).toBe(true);
  });

  it('第三方渠道线索幂等同步', async () => {
    const first = await app.inject({
      method: 'POST',
      url: '/api/public/channel/leads',
      headers: { 'x-channel-token': 'demo-channel-token' },
      payload: { externalId: 'dy-1001', name: '抖音线索', phone: '13922223333', grade: '四年级' },
    });
    expect(first.statusCode).toBe(200);
    if (first.statusCode !== 200) console.log('CH_FAIL', first.body);
    expect(first.json().duplicate).toBe(false);
    const second = await app.inject({
      method: 'POST',
      url: '/api/public/channel/leads',
      headers: { 'x-channel-token': 'demo-channel-token' },
      payload: { externalId: 'dy-1001', name: '抖音线索', phone: '13922223333' },
    });
    expect(second.json().duplicate).toBe(true);
    const row = await query<any>(`select channel, source from lead where external_id='dy-1001'`);
    expect(row[0].channel).toBe('douyin');
  });

  it('聊天创建招生活动并生成推荐码', async () => {
    const { token, auth } = await login();
    const session = await app.inject({ method: 'POST', url: '/api/sessions', headers: { authorization: auth }, payload: { kind: 'adhoc', title: '增长测试' } });
    const sid = session.json().id;
    const send = (text: string, id: string) =>
      app.inject({
        method: 'POST',
        url: `/api/sessions/${sid}/messages`,
        headers: { authorization: auth, accept: 'text/event-stream' },
        payload: { clientMsgId: id, text },
      });
    const camp = await send('创建一个春季数学招生活动，0元试听，限额30人', 'growth-check-001');
    if (camp.statusCode !== 200) throw new Error(camp.body);
    expect(camp.statusCode).toBe(200);
    expect(camp.body).toContain('"cardType":"confirm"');
    const campBefore = await query<any>(`select count(*)::int as c from campaign where name like '%春季数学%'`);
    expect(campBefore[0].c).toBe(0);
    const campDone = await send('确认', 'growth-check-001b');
    expect(campDone.body).toContain('"cardType":"ops_table"');
    expect(campDone.body).toContain('/c/');
    const campAfter = await query<any>(`select count(*)::int as c from campaign where name like '%春季数学%'`);
    expect(campAfter[0].c).toBe(1);

    const ref = await send('给王小明生成转介绍推荐码', 'growth-check-002');
    expect(ref.body).toContain('"cardType":"ops_table"');
    expect(ref.body).toContain('ref=');
    const refRow = await query<any>(
      `select r.code from referral r join student s on s.id=r.referrer_student_id
       where s.id='00000000-0000-0000-0000-000000001101' order by r.created_at desc limit 1`,
    );
    expect(refRow.length).toBe(1);
    expect(ref.body).toContain(refRow[0].code);
    expect(ref.body).toMatch(/"table":"referral","rows":1/);

    const settle = await send('结算转介绍奖励', 'growth-check-002b');
    expect(settle.body).toContain('"cardType":"confirm"');
    const settleDone = await send('确认', 'growth-check-002c');
    expect(settleDone.body).toContain('"cardType":"ops_table"');
    expect(settleDone.body).toMatch(/"table":"referral","rows":1/);
    const settled = await query<any>(`select reward_status from referral where code=$1`, [refRow[0].code]);
    expect(settled[0].reward_status).toBe('settled');

    const campaigns = await req(auth, 'GET', '/api/ops/campaigns');
    expect(campaigns.statusCode).toBe(200);
    expect(campaigns.json().items.length).toBeGreaterThan(0);
    expect(campaigns.json().items[0].landingUrl).toContain('/c/');
    void token;
  });

  it('聊天完成经营预警、作业、课评、收费项目与合同模板维护', async () => {
    const { auth } = await login('13800000001');
    const session = await app.inject({ method: 'POST', url: '/api/sessions', headers: { authorization: auth }, payload: { kind: 'adhoc', title: '工具测试' } });
    const sid = session.json().id;
    const send = (text: string, id: string) =>
      app.inject({
        method: 'POST',
        url: `/api/sessions/${sid}/messages`,
        headers: { authorization: auth, accept: 'text/event-stream' },
        payload: { clientMsgId: id, text },
      });

    const alerts = await send('今天有什么经营预警', 'tools-check-001');
    expect(alerts.body).toContain('"cardType":"ops_alert"');

    const homework = await send('给趣味数学A班布置作业：练习册P34，后天晚上8点前提交', 'tools-check-002');
    expect(homework.body).toContain('"cardType":"ops_table"');
    expect(homework.body).toContain('作业布置结果');

    const copy = await send('给王小明写一段本周课评', 'tools-check-003');
    expect(copy.body).toContain('"cardType":"ops_table"');
    expect(copy.body).toContain('AI 文案');

    const item = await send('新增收费项目：寒假集训营，金额2980，20课时', 'tools-check-004');
    expect(item.body).toContain('"cardType":"ops_table"');
    expect(item.body).toContain('收费项目');

    const tpl = await send('新增合同模板：标准培训合同，内容包含课时、退费与有效期条款', 'tools-check-005');
    expect(tpl.body).toContain('"cardType":"ops_table"');
    expect(tpl.body).toContain('合同模板');

    const row = await query<any>(`select * from charge_item where name='寒假集训营'`);
    expect(row.length).toBe(1);
    const contractTpl = await query<any>(`select * from contract_template where name='标准培训合同'`);
    expect(contractTpl.length).toBeGreaterThan(0);

    const status = await send('把郑多多标记为休学', 'tools-check-006');
    expect(status.body).toContain('"cardType":"confirm"');
    const statusDone = await send('确认', 'tools-check-006b');
    expect(statusDone.body).toContain('"cardType":"ops_table"');
    const paused = await query<any>(`select status from student where id='00000000-0000-0000-0000-000000001103'`);
    expect(paused[0].status).toBe('paused');
    const prepared = await send('撤销刚才的学籍状态变更', 'tools-check-007');
    expect(prepared.body).toContain('"cardType":"confirm"');
    const confirmed = await send('确认', 'tools-check-008');
    expect(confirmed.body).toContain('"cardType":"ops_table"');
    const restored = await query<any>(`select status from student where id='00000000-0000-0000-0000-000000001103'`);
    expect(restored[0].status).toBe('active');
  });
});

describe('数据链：多维报表、看板、漏斗', () => {
  it('经营看板聚合漏斗、渠道、校区与财务指标', async () => {
    const { auth } = await login();
    const res = await req(auth, 'GET', '/api/ops/overview');
    expect(res.statusCode).toBe(200);
    const d = res.json();
    expect(d.funnel.length).toBe(4);
    expect(d.campuses.length).toBeGreaterThanOrEqual(2);
    expect(d.channels.length).toBeGreaterThan(0);
    expect(Number(d.finance.revenue)).toBeGreaterThan(0);
    expect(Array.isArray(d.alerts)).toBe(true);

    const alerts = await req(auth, 'GET', '/api/ops/alerts');
    expect(alerts.statusCode).toBe(200);
    expect(Array.isArray(alerts.json().items)).toBe(true);

    const payroll = await req(auth, 'POST', '/api/ops/payroll/generate', { rate: 160 });
    expect(payroll.statusCode).toBe(200);
    expect(payroll.json().month).toMatch(/^\d{4}-\d{2}$/);

    const profit = await req(auth, 'GET', '/api/ops/profitability');
    expect(profit.statusCode).toBe(200);
    expect(Array.isArray(profit.json().items)).toBe(true);
  });
});

describe('教学教务：作业、测评、排课、补课', () => {
  it('布置作业 → 家长提交 → 老师批改，家长收到通知', async () => {
    const { auth } = await login();
    const hw = await req(auth, 'POST', '/api/ops/homework', {
      classGroupId: '00000000-0000-0000-0000-000000000701',
      title: '分数练习第二套',
      content: '完成 P34-P35',
    });
    expect(hw.statusCode).toBe(200);
    const hwId = hw.json().id;
    expect(hw.json().assignedStudents).toBeGreaterThan(0);

    const parent = await login('13800138000');
    const mine = await req(parent.auth, 'GET', '/api/parent/homework');
    expect(mine.statusCode).toBe(200);
    expect(mine.json().items.some((x: any) => x.id === hwId)).toBe(true);

    const submit = await req(parent.auth, 'POST', `/api/parent/homework/${hwId}/submit`, { content: '已完成，拍照上传' });
    expect(submit.statusCode).toBe(200);

    const grade = await req(auth, 'POST', `/api/ops/homework/${hwId}/grade`, {
      studentId: '00000000-0000-0000-0000-000000001101',
      score: 95,
      feedback: '完成认真',
    });
    expect(grade.statusCode).toBe(200);
    expect(grade.json().submission.score).toBe(95);

    const notes = await query<any>(`select count(*)::int as c from notification where dedupe_key like $1`, [`hw-grade:${hwId}%`]);
    expect(notes[0].c).toBe(1);
  });

  it('排课冲突被拦截，调课成功并留变更记录，可撤销', async () => {
    const { auth } = await login();
    const conflict = await req(auth, 'POST', '/api/ops/schedules/00000000-0000-0000-0000-000000001302/reschedule', {
      startAt: new Date(new Date().setHours(15, 0, 0, 0)).toISOString(),
      endAt: new Date(new Date().setHours(16, 0, 0, 0)).toISOString(),
    });
    expect(conflict.statusCode).toBe(409);

    const ok = await req(auth, 'POST', '/api/ops/schedules/00000000-0000-0000-0000-000000001302/reschedule', {
      startAt: new Date(Date.now() + 36 * 3600 * 1000).toISOString(),
      endAt: new Date(Date.now() + 37 * 3600 * 1000).toISOString(),
      reason: '测试调课',
    });
    expect(ok.statusCode).toBe(200);
    const change = await query<any>(`select * from ops_change_log where entity_type='schedule' order by created_at desc limit 1`);
    expect(change[0]).toBeTruthy();

    const admin = await login('13800000001');
    const undo = await req(admin.auth, 'POST', `/api/ops/changes/${change[0].id}/undo`);
    expect(undo.statusCode).toBe(200);
    expect(undo.json().undone).toBe(true);
  });

  it('补课完成销账写入课消流水', async () => {
    const { auth } = await login();
    const mk = await query<any>(`select id from makeup_lesson where status='pending' order by created_at limit 1`);
    const res = await req(auth, 'POST', `/api/ops/makeup/${mk[0].id}/complete`, { note: '补课完成测试' });
    expect(res.statusCode).toBe(200);
    const flow = await query<any>(`select * from lesson_consumption where type='makeup' order by created_at desc limit 1`);
    expect(flow[0].note).toContain('补课');
  });
});

describe('财务链：订单、折扣、退费审批、收据', () => {
  it('创建订单并按账单收款，退费审批生成退款流水', async () => {
    const { auth } = await login();
    const order = await req(auth, 'POST', '/api/ops/orders', {
      studentId: '00000000-0000-0000-0000-000000001102',
      title: '测试编程订单',
      amount: 6800,
      discountAmount: 680,
      discountLabel: '老生9折',
    });
    expect(order.statusCode).toBe(200);
    expect(Number(order.json().final_amount)).toBe(6120);
    const billId = order.json().billId;
    // 先真实收款，未收款账单不允许退费
    await query(
      `insert into payment (org_id, student_id, bill_id, direction, amount, method, note)
       values ('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000001102',$1,'receipt',6120,'wechat','测试收款')`,
      [billId],
    );
    await query(`update finance_bill set amount_paid=6120, status='paid' where id=$1`, [billId]);
    await query(`update enrollment_order set paid_amount=6120, status='paid' where bill_id=$1`, [billId]);

    const refund = await req(auth, 'POST', '/api/ops/refunds', { studentId: '00000000-0000-0000-0000-000000001102', billId, amount: 500, reason: '测试退费' });
    expect(refund.statusCode).toBe(200);
    const approve = await req(auth, 'POST', `/api/ops/refunds/${refund.json().id}/approve`);
    expect(approve.statusCode).toBe(200);
    const pay = await query<any>(`select * from payment where direction='refund' and amount=500`);
    expect(pay.length).toBe(1);

    const receipt = await req(auth, 'POST', '/api/ops/receipts', { paymentId: '00000000-0000-0000-0000-000000002101' });
    expect(receipt.statusCode).toBe(200);
    expect(receipt.json().no).toMatch(/^RC/);
  });
});

describe('家校与平台：消息、请假、开放 API、企微、PWA', () => {
  it('家长留言和请假，老师审批后考勤为请假并生成补课', async () => {
    const parent = await login('13800138000');
    const msg = await req(parent.auth, 'POST', '/api/parent/messages', { content: '老师，孩子明天想请个假' });
    expect(msg.statusCode).toBe(200);
    const { auth } = await login();
    const list = await req(auth, 'GET', '/api/ops/messages');
    const row = list.json().items.find((x: any) => x.id === msg.json().id);
    expect(row).toBeTruthy();
    const reply = await req(auth, 'POST', `/api/ops/messages/${row.id}/reply`, { content: '收到，已为你登记' });
    expect(reply.statusCode).toBe(200);

    const leave = await req(parent.auth, 'POST', '/api/parent/leaves', {
      scheduleId: '00000000-0000-0000-0000-000000001301',
      reason: '发烧请假',
    });
    expect(leave.statusCode).toBe(200);
    const decide = await req(auth, 'POST', `/api/ops/leaves/${leave.json().id}/decide`, { approve: true });
    expect(decide.statusCode).toBe(200);
    const att = await query<any>(`select * from class_attendance where student_id=$1 and class_schedule_id=$2`, [
      '00000000-0000-0000-0000-000000001101',
      '00000000-0000-0000-0000-000000001301',
    ]);
    expect(att[0].status).toBe('leave');
  });

  it('开放 API Key 鉴权、租户隔离与停用', async () => {
    const noKey = await app.inject({ method: 'GET', url: '/open/v1/leads' });
    expect(noKey.statusCode).toBe(403);
    const demo = await app.inject({ method: 'GET', url: '/open/v1/leads', headers: { 'x-api-key': 'va_demo_growth_key_2026' } });
    expect(demo.statusCode).toBe(200);
    expect(Array.isArray(demo.json().data)).toBe(true);
    const created = await app.inject({
      method: 'POST',
      url: '/open/v1/leads',
      headers: { 'x-api-key': 'va_demo_growth_key_2026' },
      payload: { name: '开放接口学员', phone: '13933334444' },
    });
    expect(created.statusCode).toBe(200);

    const admin = await login('13800000001');
    const key = await req(admin.auth, 'POST', '/api/admin/api-keys', { name: '测试合作方', scopes: ['lead:read'] });
    expect(key.statusCode).toBe(200);
    const use = await app.inject({ method: 'GET', url: '/open/v1/leads', headers: { 'x-api-key': key.json().key } });
    expect(use.statusCode).toBe(200);
    const disable = await req(admin.auth, 'POST', `/api/admin/api-keys/${key.json().id}/disable`);
    expect(disable.statusCode).toBe(200);
    const after = await app.inject({ method: 'GET', url: '/open/v1/leads', headers: { 'x-api-key': key.json().key } });
    expect(after.statusCode).toBe(403);
  });

  it('Webhook 投递失败可重试并记录次数', async () => {
    const { auth } = await login('13800000001');
    const res = await req(auth, 'POST', '/api/admin/webhooks/deliveries/00000000-0000-0000-0000-000000005201/retry');
    expect(res.statusCode).toBe(200);
    expect(res.json().attempts).toBeGreaterThan(1);
  });

  it('企微配置后可生成 OAuth 地址，mock 回调可签发会话', async () => {
    const { auth } = await login('13800000001');
    await req(auth, 'PUT', '/api/admin/wecom', { corpId: 'ww_demo_corp', agentId: '1000002', secret: 'x', status: 'enabled' });
    const oauth = await req(auth, 'GET', '/api/wecom/oauth/url');
    expect(oauth.statusCode).toBe(200);
    expect(oauth.json().enabled).toBe(true);
    const cb = await app.inject({ method: 'GET', url: '/api/wecom/callback?code=mock-admin&state=va' });
    expect(cb.statusCode).toBe(200);
    expect(cb.json().token).toBeTruthy();
    expect(cb.json().via).toBe('wecom-mock');
  });

  it('PWA manifest、离线点名同步与签到链接可用', async () => {
    const manifest = await app.inject({ method: 'GET', url: '/manifest.webmanifest' });
    expect(manifest.statusCode).toBe(200);
    expect(manifest.headers['content-type']).toContain('application/manifest+json');
    const { auth } = await login('13800000001');
    const link = await req(auth, 'GET', '/api/ops/checkin-link/00000000-0000-0000-0000-000000001102');
    expect(link.statusCode).toBe(200);
    expect(link.json().qr).toContain('<svg');
    const sync = await req(auth, 'POST', '/api/ops/attendance/offline-sync', {
      scheduleId: '00000000-0000-0000-0000-000000001304',
      records: [{ studentId: '00000000-0000-0000-0000-000000001104', status: 'present' }],
    });
    expect(sync.statusCode).toBe(200);
    expect(sync.json().synced).toBe(1);
  });
});
