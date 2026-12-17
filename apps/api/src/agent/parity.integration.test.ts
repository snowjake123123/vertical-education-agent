import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app';
import { closeDb, initDb, query } from '../db/client';
import { resetDemo } from '../db/init';
import { ensureInbox, type SessionRow } from '../modules/sessions/service';
import { runAgentTurn } from './runtime';
import type { AuthContext } from '../shared/permissions';

let app: FastifyInstance;
let adminToken = '';

async function authFor(roleKey: string, name?: string): Promise<AuthContext> {
  const rows = await query<any>(
    `select u.id, u.name, u.org_id, r.code as role_key, r.name as role_name, ur.scope, ur.campus_ids
     from app_user u join user_role ur on ur.user_id=u.id join app_role r on r.id=ur.role_id
     where r.code=$1 ${name ? 'and u.name=$2' : ''} order by u.id limit 1`,
    name ? [roleKey, name] : [roleKey],
  );
  const perms = await query<{ code: string }>(
    `select p.code from role_permission rp join permission p on p.id=rp.permission_id
     join app_role r on r.id=rp.role_id where r.code=$1`,
    [roleKey],
  );
  const row = rows[0];
  return {
    userId: row.id,
    name: row.name,
    orgId: row.org_id,
    roleKey: row.role_key,
    roleName: row.role_name,
    scope: row.scope,
    campusIds: row.campus_ids ?? [],
    permissions: new Set(perms.map((p) => p.code)),
  };
}

let seq = 0;
async function turn(auth: AuthContext, text: string) {
  const session = (await ensureInbox(auth)) as SessionRow;
  seq += 1;
  return runAgentTurn({
    auth,
    session,
    text,
    clientMsgId: `parity_test_${Date.now()}_${seq}`,
    requestId: `parity_req_${seq}`,
  });
}

function api(method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown, headers: Record<string, string> = {}) {
  return app.inject({
    method,
    url,
    payload: payload as any,
    headers: { ...(adminToken ? { authorization: `Bearer ${adminToken}` } : {}), ...headers },
  });
}

beforeAll(async () => {
  await initDb('memory://');
  await resetDemo();
  app = await buildApp({ logger: false });
  const login = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { phone: '13800000001', password: 'Demo123456' },
  });
  adminToken = login.json().token;
}, 120000);

afterAll(async () => {
  await app.close();
  await closeDb();
});

describe('99% 对标补齐：纯代码功能与可配置外部接入', () => {
  it('招生模板库可生成活动方案与可执行任务，并输出带追踪的海报', async () => {
    const tpls = await api('GET', '/api/ops/campaign-templates');
    expect(tpls.statusCode).toBe(200);
    expect(tpls.json().items.length).toBeGreaterThanOrEqual(4);
    expect(tpls.json().items[0].steps.length).toBeGreaterThanOrEqual(3);

    const created = await api('POST', '/api/ops/campaigns/from-template', {
      templateKey: 'trial_class',
      name: '春季试听周',
      price: 0,
      quota: 30,
    });
    expect(created.statusCode).toBe(200);
    expect(created.json().campaign.landingUrl).toContain('/c/');
    expect(created.json().tasks.length).toBeGreaterThanOrEqual(4);
    const taskRow = await query<any>(`select count(*)::int as c from task where title like '春季试听周%'`);
    expect(taskRow[0].c).toBeGreaterThanOrEqual(4);

    const poster = await api('GET', `/api/ops/campaigns/${created.json().campaign.id}/poster.svg`);
    expect(poster.statusCode).toBe(200);
    expect(poster.headers['content-type']).toContain('image/svg+xml');
    expect(poster.body).toContain('poster-');
  }, 60000);

  it('学员状态机留痕且退学后不再出现在点名名单', async () => {
    const st = await query<any>(`select id, class_group_id from student where name='王小明' limit 1`);
    const sch = await query<any>(`select id from class_schedule where class_group_id=$1 order by start_at limit 1`, [st[0].class_group_id]);
    expect(sch[0]).toBeTruthy();
    const before = await api('GET', `/api/ops/schedules/${sch[0].id}/roster`);
    expect(before.json().items.some((x: any) => x.student_id === st[0].id)).toBe(true);

    const left = await api('POST', `/api/ops/students/${st[0].id}/status`, { status: 'left', reason: '测试退学' });
    expect(left.statusCode).toBe(200);
    const after = await api('GET', `/api/ops/schedules/${sch[0].id}/roster`);
    expect(after.json().items.some((x: any) => x.student_id === st[0].id)).toBe(false);
    const logs = await api('GET', `/api/ops/students/${st[0].id}/status-log`);
    expect(logs.json().items[0].to_status).toBe('left');

    const back = await api('POST', `/api/ops/students/${st[0].id}/status`, { status: 'active', reason: '测试恢复' });
    expect(back.statusCode).toBe(200);
    const restored = await api('GET', `/api/ops/schedules/${sch[0].id}/roster`);
    expect(restored.json().items.some((x: any) => x.student_id === st[0].id)).toBe(true);
  }, 60000);

  it('批量分班返回逐人结果，转课自动生成补差价账单', async () => {
    const classes = await query<any>(`select id from class_group order by name limit 2`);
    const st = await query<any>(`select id, class_group_id from student where name<>'王小明' and class_group_id is not null order by name limit 1`);
    const target = classes.find((c) => c.id !== st[0].class_group_id);
    expect(target).toBeTruthy();

    const batch = await api('POST', '/api/ops/students/batch-class', { studentIds: [st[0].id], classGroupId: target.id });
    expect(batch.statusCode).toBe(200);
    expect(batch.json().okCount).toBe(1);
    const moved = await query<any>(`select class_group_id from student where id=$1`, [st[0].id]);
    expect(moved[0].class_group_id).toBe(target.id);

    const transfer = await api('POST', `/api/ops/students/${st[0].id}/transfer`, {
      toClassGroupId: st[0].class_group_id,
      priceDiff: 320,
      reason: '测试转课补差价',
    });
    expect(transfer.statusCode).toBe(200);
    expect(transfer.json().billId).toBeTruthy();
    const bill = await query<any>(`select amount_due, title from finance_bill where id=$1`, [transfer.json().billId]);
    expect(Number(bill[0].amount_due)).toBe(320);
    expect(String(bill[0].title)).toContain('转班补差价');
  }, 60000);

  it('教案新建与引用、题库组卷可打印', async () => {
    const plan = await api('POST', '/api/ops/lesson-plans', {
      title: '分数应用题拆解',
      content: '先画线段图，再列等量关系，最后验算。',
      tags: ['分数', '应用题'],
    });
    expect(plan.statusCode).toBe(200);
    const cite = await api('POST', `/api/ops/lesson-plans/${plan.json().id}/cite`);
    expect(cite.statusCode).toBe(200);
    expect(cite.json().message).toContain('已引用');

    const q = await api('POST', '/api/ops/questions', {
      knowledgePoint: '分数应用',
      qtype: 'solve',
      content: '小明有 12 颗糖，送出 1/3，还剩多少颗？',
      answer: '8 颗',
      difficulty: 2,
    });
    expect(q.statusCode).toBe(200);
    const exam = await api('POST', '/api/ops/exams/generate', { knowledgePoints: ['分数应用'], count: 5 });
    expect(exam.statusCode).toBe(200);
    expect(exam.json().count).toBeGreaterThanOrEqual(1);
    expect(exam.json().printHtml).toContain('小明有 12 颗糖');
    expect(exam.json().printHtml).toContain('答案页');
  }, 60000);

  it('收据/发票申请入口与开具流转，家长可自助申请', async () => {
    const pay = await query<any>(`select p.id, p.student_id from payment p join student s on s.id=p.student_id where s.name='王小明' limit 1`);
    expect(pay[0]).toBeTruthy();
    const req = await api('POST', '/api/ops/receipts/request', { paymentId: pay[0].id, rtype: 'invoice' });
    expect(req.statusCode).toBe(200);
    expect(req.json().status).toBe('requested');
    expect(req.json().rtype).toBe('invoice');
    const issue = await api('POST', `/api/ops/receipts/${req.json().id}/issue`);
    expect(issue.statusCode).toBe(200);
    expect(issue.json().status).toBe('issued');

    const parentPay = await query<any>(
      `insert into payment (org_id, student_id, direction, amount, method, note)
       select org_id, id, 'receipt', 100, 'cash', '测试家长收据申请' from student where name='王小明' returning id`,
    );
    const parentLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { phone: '13800138000', password: 'Demo123456' },
    });
    const parentToken = parentLogin.json().token;
    const parentReq = await app.inject({
      method: 'POST',
      url: '/api/parent/receipts/request',
      headers: { authorization: `Bearer ${parentToken}` },
      payload: { paymentId: parentPay[0].id, rtype: 'receipt' },
    });
    expect(parentReq.statusCode).toBe(200);
    expect(parentReq.json().status).toBe('requested');
  }, 60000);

  it('定时订阅可保存 cron 与招生周报模板，执行记录可查询', async () => {
    const tpl = await api('POST', '/api/ops/report-templates', { name: '招生周报', metrics: ['leads', 'revenue', 'attendance'], recipients: [] });
    expect(tpl.statusCode).toBe(200);
    const preview = await api('GET', `/api/ops/report-templates/${tpl.json().id}/preview`);
    expect(preview.statusCode).toBe(200);
    expect(preview.json().metrics.length).toBe(3);
    expect(preview.json().metrics[0].value).toContain('条');

    const saved = await api('PUT', '/api/ops/digest/subscription', { cron: '0 9 * * 1', enabled: true, templateId: tpl.json().id });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().cron).toBe('0 9 * * 1');
    expect(saved.json().templateId).toBe(tpl.json().id);
    expect(saved.json().nextRun).toBeTruthy();

    const run = await api('POST', '/api/ops/digest/run-now', {});
    expect(run.statusCode).toBe(200);
    const runs = await api('GET', '/api/ops/digest/runs');
    expect(runs.statusCode).toBe(200);
    const reportRun = runs.json().items.find((r: any) => Array.isArray(r.after?.titles) && r.after.titles.some((t: string) => t.includes('招生周报')));
    expect(reportRun).toBeTruthy();
  }, 60000);

  it('多轮指代可承接上一条线索并转给老师', async () => {
    const auth = await authFor('principal', '王校长');
    const first = await turn(auth, '看下李朵朵的画像');
    expect(first.cards.some((c) => c.cardType === 'help')).toBe(false);
    const second = await turn(auth, '把刚才那个线索转给李老师');
    const confirm = second.cards.find((c) => c.cardType === 'confirm');
    expect(confirm).toBeTruthy();
    expect((confirm!.data as any).toolName).toBe('lead.assign');
    const pending = await query<any>(
      `select args from agent_pending_action where user_id=$1 and tool_name='lead.assign' order by created_at desc limit 1`,
      [auth.userId],
    );
    const lead = await query<any>(`select id from lead where student_name='李朵朵' limit 1`);
    expect((pending[0].args.leadIds ?? []).includes(lead[0].id)).toBe(true);
    expect(pending[0].args.assigneeUserId).toBeTruthy();
  }, 60000);

  it('AI 文案三类可成稿并可直接发送给家长', async () => {
    const st = await query<any>(`select id from student where name='王小明' limit 1`);
    for (const kind of ['comment', 'notice', 'script'] as const) {
      const copy = await api('POST', '/api/ops/ai/copy', { kind, studentId: st[0].id, className: '三年级二班' });
      expect(copy.statusCode).toBe(200);
      expect(copy.json().text.length).toBeGreaterThan(20);
      expect(['llm', 'rule_template']).toContain(copy.json().source);
    }
    const copy = await api('POST', '/api/ops/ai/copy', { kind: 'comment', studentId: st[0].id });
    const sent = await api('POST', '/api/ops/ai/copy/send', { studentId: st[0].id, kind: 'comment', text: copy.json().text });
    expect(sent.statusCode).toBe(200);
    expect(sent.json().delivered).toBe(true);
    const msg = await query<any>(`select count(*)::int as c from parent_message where student_id=$1 and direction='outbound'`, [st[0].id]);
    expect(msg[0].c).toBeGreaterThanOrEqual(1);
  }, 60000);

  it('成长报告与成长海报可生成并用于分享', async () => {
    const st = await query<any>(`select id from student where name='王小明' limit 1`);
    const report = await api('GET', `/api/ops/students/${st[0].id}/growth-report`);
    expect(report.statusCode).toBe(200);
    expect(report.json().student.name).toBe('王小明');
    expect(String(report.json().shareText)).toContain('出勤');
    const poster = await api('GET', `/api/ops/students/${st[0].id}/poster.svg`);
    expect(poster.statusCode).toBe(200);
    expect(poster.headers['content-type']).toContain('image/svg+xml');
    expect(poster.body).toContain('推荐码');
  }, 60000);

  it('AI 相册可一键生成 8 张并公开分享', async () => {
    const st = await query<any>(`select id from student where name='王小明' limit 1`);
    const photos = Array.from({ length: 8 }, (_, i) => ({
      url: `https://picsum.photos/seed/va-${i}/600/400`,
      caption: `成长瞬间 ${i + 1}`,
    }));
    const created = await api('POST', `/api/ops/students/${st[0].id}/album`, { title: '王小明成长影集', photos });
    expect(created.statusCode).toBe(200);
    expect(created.json().count).toBe(8);
    const token = created.json().album.token;
    const page = await app.inject({ method: 'GET', url: `/api/public/album/${token}` });
    expect(page.statusCode).toBe(200);
    expect((page.body.match(/picsum\.photos/g) ?? []).length).toBe(8);
    expect(page.body).toContain('王小明成长影集');
  }, 60000);

  it('在线收款 sandbox 支付回写订单与账单，未配置时不伪装真实扣款', async () => {
    const st = await query<any>(`select id from student where name='王小明' limit 1`);
    const order = await api('POST', '/api/ops/orders', { studentId: st[0].id, title: '在线支付测试订单', amount: 1200, discountAmount: 100 });
    expect(order.statusCode).toBe(200);
    const pay = await api('POST', '/api/ops/payments/online', { orderId: order.json().id });
    expect(pay.statusCode).toBe(200);
    expect(pay.json().mode).toBe('sandbox');
    expect(pay.json().codeUrl).toContain('/api/public/pay/sandbox/');
    const page = await app.inject({ method: 'GET', url: `/api/public/pay/sandbox/${pay.json().outTradeNo}` });
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('不会真实扣款');

    const paid = await app.inject({ method: 'POST', url: `/api/public/payments/sandbox/${pay.json().outTradeNo}/pay`, payload: {} });
    expect(paid.statusCode).toBe(200);
    const orderRow = await query<any>(`select status, paid_amount from enrollment_order where id=$1`, [order.json().id]);
    expect(orderRow[0].status).toBe('paid');
    expect(Number(orderRow[0].paid_amount)).toBe(1100);
    const payment = await query<any>(`select method, amount from payment where bill_id=(select bill_id from enrollment_order where id=$1)`, [order.json().id]);
    expect(payment[0]?.method).toBe('wechat');
    expect(Number(payment[0]?.amount)).toBe(1100);
  }, 60000);

  it('第三方教学平台可真实回写直播链接与出勤，未配置时明确 sandbox', async () => {
    const sch = await query<any>(`select id from class_schedule order by start_at limit 1`);
    const push = await api('POST', '/api/ops/integrations/classin/push', { scheduleId: sch[0].id });
    expect(push.statusCode).toBe(200);
    expect(push.json().mode).toBe('sandbox');
    expect(String(push.json().boundary)).toContain('沙箱');

    await query(
      `update integration_config set config = config || '{"callbackToken":"cb-test-token"}'::jsonb where provider='classin'`,
    );
    const st = await query<any>(`select id from student where class_group_id=(select class_group_id from class_schedule where id=$1) limit 1`, [sch[0].id]);
    const cb = await app.inject({
      method: 'POST',
      url: '/api/public/integrations/classin/callback',
      headers: { 'x-integration-token': 'cb-test-token' },
      payload: { scheduleId: sch[0].id, joinUrl: 'https://classin.example.com/live/abc', attendances: [{ studentId: st[0].id, status: 'present' }] },
    });
    expect(cb.statusCode).toBe(200);
    expect(cb.json().updated).toBe(1);
    const row = await query<any>(`select external_url from class_schedule where id=$1`, [sch[0].id]);
    expect(row[0].external_url).toBe('https://classin.example.com/live/abc');

    const denied = await app.inject({
      method: 'POST',
      url: '/api/public/integrations/classin/callback',
      headers: { 'x-integration-token': 'wrong' },
      payload: { scheduleId: sch[0].id },
    });
    expect(denied.statusCode).toBe(403);
  }, 60000);

  it('微信服务通知未配置时仍明确 simulated，不伪装已送达', async () => {
    const st = await query<any>(`select id from student where name='王小明' limit 1`);
    const notify = await api('POST', '/api/ops/wechat-notify', { studentId: st[0].id, template: 'lesson_remind' });
    expect(notify.statusCode).toBe(200);
    expect(notify.json().status).toBe('simulated');
    expect(String(notify.json().boundary)).toContain('未真实下发');
  }, 60000);
});
