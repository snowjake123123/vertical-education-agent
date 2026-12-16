import http from 'node:http';
import type { AddressInfo } from 'node:net';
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
    clientMsgId: `platform_test_${Date.now()}_${seq}`,
    requestId: `platform_req_${seq}`,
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

describe('第二轮复核修复：平台开放生态与跨校区', () => {
  it('渠道同步同手机号去重并归并到原线索', async () => {
    const before = await query<{ c: number }>(`select count(*)::int as c from lead where parent_phone='13900002222'`);
    const first = await api('POST', '/api/public/channel/leads', {
      externalId: 'channel-dup-1',
      name: '渠道去重甲',
      phone: '13900002222',
      channel: 'douyin',
    }, { 'x-channel-token': 'demo-channel-token' });
    expect(first.statusCode).toBe(200);
    expect(first.json().duplicate).toBe(false);

    const second = await api('POST', '/api/public/channel/leads', {
      externalId: 'channel-dup-2',
      name: '渠道去重乙',
      phone: '13900002222',
      channel: 'douyin',
    }, { 'x-channel-token': 'demo-channel-token' });
    expect(second.statusCode).toBe(200);
    expect(second.json().duplicate).toBe(true);
    expect(second.json().merged).toBe(true);
    expect(second.json().leadId).toBe(first.json().leadId);
    const after = await query<{ c: number }>(`select count(*)::int as c from lead where parent_phone='13900002222'`);
    expect(after[0].c).toBe(before[0].c + 1);
  }, 60000);

  it('外呼意图记录通话并写跟进，不再落 help', async () => {
    const auth = await authFor('principal', '王校长');
    const r = await turn(auth, '给李朵朵家长打个电话，没人接');
    expect(r.cards.some((c) => c.cardType === 'help')).toBe(false);
    const card = r.cards.find((c) => c.cardType === 'ops_table')!;
    expect(card).toBeTruthy();
    expect(card.meta?.tables.some((t) => t.table === 'call_log' && t.op === 'write')).toBe(true);
    const row = await query<any>(`select result, note from call_log order by created_at desc limit 1`);
    expect(row[0]?.result).toBe('no_answer');
  }, 60000);

  it('调课意图命中并进入高风险确认，不再落 help', async () => {
    const auth = await authFor('principal', '王校长');
    const r = await turn(auth, '把明天的编程课调到大后天下午3点');
    const confirm = r.cards.find((c) => c.cardType === 'confirm');
    expect(confirm).toBeTruthy();
    expect((confirm!.data as any).toolName).toBe('schedule.reschedule');
    expect(String((confirm!.data as any).summary)).toContain('调整课次时间');
    expect(String((confirm!.data as any).summary)).toContain('15:00');
    expect(r.cards.some((c) => c.cardType === 'help')).toBe(false);
  }, 60000);

  it('报表读意图只产生 cache_write，不产生业务写', async () => {
    const auth = await authFor('principal', '王校长');
    const r = await turn(auth, '出一下12月招生报表，含试听到访和签约');
    const card = r.cards.find((c) => c.cardType === 'report_business')!;
    const tables = card.meta?.tables ?? [];
    expect(tables.some((t) => t.table === 'report_snapshot' && t.op === 'cache_write')).toBe(true);
    expect(tables.some((t) => t.op === 'write')).toBe(false);
  }, 60000);

  it('推荐码文案区分学员记录数与机构总数', async () => {
    const auth = await authFor('principal', '王校长');
    const r = await turn(auth, '给郑多多生成转介绍推荐码');
    expect(r.text).toContain('该学员的第');
    expect(r.text).toContain('本机构累计');
  }, 60000);

  it('业务事件真实投递到订阅 HTTP 端点并落投递日志', async () => {
    const received: Array<{ event: string; signature: string; body: any }> = [];
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c as Buffer));
      req.on('end', () => {
        received.push({
          event: String(req.headers['x-va-event'] ?? ''),
          signature: String(req.headers['x-va-signature'] ?? ''),
          body: JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'),
        });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"ok":true}');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    try {
      const sub = await api('POST', '/api/admin/webhooks', {
        url: `http://127.0.0.1:${port}/hook`,
        events: ['referral.created'],
        secret: 'test-secret',
      });
      expect(sub.statusCode).toBe(200);

      const auth = await authFor('principal', '王校长');
      await query(`delete from referral where referrer_student_id=(select id from student where name='郑多多' limit 1)`);
      await turn(auth, '给郑多多生成转介绍推荐码');

      expect(received.length).toBeGreaterThan(0);
      expect(received[0].event).toBe('referral.created');
      expect(received[0].signature.startsWith('sha256=')).toBe(true);
      const delivery = await query<any>(
        `select status, attempts, last_error from webhook_delivery
         where subscription_id=$1 and event='referral.created' order by created_at desc limit 1`,
        [sub.json().id],
      );
      expect(delivery[0]?.status).toBe('success');
      expect(delivery[0]?.attempts).toBe(1);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 60000);

  it('开放 API 支持订单写与课时扣减，并校验 scope', async () => {
    const student = await query<any>(`select s.id, sc.course_id from student s join student_course sc on sc.student_id=s.id where s.name='王小明' limit 1`);
    const sid = student[0].id;
    const headers = { 'x-api-key': 'va_demo_growth_key_2026' };

    const order = await app.inject({
      method: 'POST',
      url: '/open/v1/orders',
      headers,
      payload: { studentId: sid, title: '开放API秋季续费', amount: 4800, discountAmount: 200 },
    });
    expect(order.statusCode).toBe(200);
    expect(order.json().data.finalAmount).toBe(4600);
    const bill = await query<any>(`select amount_due from finance_bill where id=$1`, [order.json().data.billId]);
    expect(Number(bill[0].amount_due)).toBe(4600);

    const before = await query<any>(
      `select remaining_lessons from student_course where student_id=$1 and course_id=$2 limit 1`,
      [sid, student[0].course_id],
    );
    const consume = await app.inject({
      method: 'POST',
      url: '/open/v1/lessons/consume',
      headers,
      payload: { studentId: sid, courseId: student[0].course_id, lessons: 1 },
    });
    expect(consume.statusCode).toBe(200);
    const after = await query<any>(
      `select remaining_lessons from student_course where student_id=$1 and course_id=$2 limit 1`,
      [sid, student[0].course_id],
    );
    expect(Number(after[0].remaining_lessons)).toBe(Number(before[0].remaining_lessons) - 1);

    const denied = await app.inject({ method: 'GET', url: '/open/v1/orders', headers: { 'x-api-key': 'bad-key' } });
    expect(denied.statusCode).toBe(403);
  }, 60000);

  it('跨校区资源视图与跨校区调课写入并通知家长', async () => {
    const date = new Date().toISOString().slice(0, 10);
    const res = await api('GET', `/api/ops/campus-resources?date=${date}`);
    expect(res.statusCode).toBe(200);
    expect(Array.isArray(res.json().campuses)).toBe(true);

    const camp = await query<any>(`select id, name from campus where org_id=(select id from org order by created_at limit 1) order by name`);
    const sche = await query<any>(`select id, campus_id from class_schedule where status='scheduled' order by start_at limit 1`);
    const target = camp.find((c) => c.id !== sche[0].campus_id);
    const move = await api('POST', `/api/ops/schedules/${sche[0].id}/transfer-campus`, {
      campusId: target.id,
      room: '郑东 C301',
      reason: '测试跨校区调课',
    });
    expect(move.statusCode).toBe(200);
    expect(move.json().campusId).toBe(target.id);
    const row = await query<any>(`select campus_id from class_schedule where id=$1`, [sche[0].id]);
    expect(row[0].campus_id).toBe(target.id);
    const change = await query<any>(`select change_type, reason from schedule_change where schedule_id=$1 order by created_at desc limit 1`, [sche[0].id]);
    expect(change[0].change_type).toBe('reschedule');
    expect(String(change[0].reason)).toContain('跨校区');
  }, 60000);

  it('集团定价支持校区差异价并落库', async () => {
    const pricing = await api('GET', '/api/ops/plans/campus-pricing');
    expect(pricing.statusCode).toBe(200);
    const plan = pricing.json().plans.find((p: any) => p.name.includes('趣味数学 30'));
    const campus = pricing.json().campuses[0];
    const save = await api('POST', `/api/ops/plans/${plan.id}/campus-pricing`, {
      campusId: campus.id,
      price: 4880,
      note: '测试校区微调',
    });
    expect(save.statusCode).toBe(200);
    expect(save.json().price).toBe(4880);
    const row = await query<any>(`select price from plan_campus_price where plan_id=$1 and campus_id=$2`, [plan.id, campus.id]);
    expect(Number(row[0].price)).toBe(4880);
  }, 60000);

  it('微信服务通知未配置时明确 simulated，第三方集成返回 sandbox 边界', async () => {
    const student = await query<any>(`select id from student order by created_at limit 1`);
    const notify = await api('POST', '/api/ops/wechat-notify', { studentId: student[0].id, template: 'lesson_remind' });
    expect(notify.statusCode).toBe(200);
    expect(notify.json().status).toBe('simulated');
    expect(String(notify.json().boundary)).toContain('未真实下发');

    const sync = await api('POST', '/api/ops/integrations/classin/sync');
    expect(sync.statusCode).toBe(200);
    expect(sync.json().mode).toBe('sandbox');
    expect(String(sync.json().boundary)).toContain('沙箱');
  }, 60000);

  it('签到链接可生成并完成自助签到，写入到校事件与微信日志', async () => {
    const st = await query<any>(`select id, name from student where name='王小明' limit 1`);
    const link = await api('GET', `/api/ops/checkin-link/${st[0].id}`);
    expect(link.statusCode).toBe(200);
    expect(link.json().url).toContain('/checkin/');
    const token = String(link.json().url).split('token=')[1];
    const link2 = await api('GET', `/api/ops/checkin-link/${st[0].id}`);
    expect(String(link2.json().url).split('token=')[1]).toBe(token);
    const checkin = await app.inject({
      method: 'POST',
      url: `/api/public/checkin/${st[0].id}`,
      payload: { token, event: 'arrive' },
    });
    expect(checkin.statusCode).toBe(200);
    const log = await query<any>(`select status, template from wechat_notify_log where template='attendance_arrived' order by created_at desc limit 1`);
    expect(log[0]?.status).toBe('simulated');
  }, 60000);

  it('家长重新提交作业会清空旧评分与旧评语，状态回到 submitted', async () => {
    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { phone: '13800138000', password: 'Demo123456' },
    });
    const parentToken = login.json().token;
    const graded = await query<any>(
      `select hs.homework_id, hs.score, hs.feedback from homework_submission hs
       join student s on s.id=hs.student_id
       where s.name='王小明' and hs.status='graded' and hs.score is not null limit 1`,
    );
    expect(graded[0]).toBeTruthy();
    const submit = await app.inject({
      method: 'POST',
      url: `/api/parent/homework/${graded[0].homework_id}/submit`,
      headers: { authorization: `Bearer ${parentToken}` },
      payload: { content: '重新提交：补充了订正过程' },
    });
    expect(submit.statusCode).toBe(200);
    expect(submit.json().status).toBe('submitted');
    expect(submit.json().score).toBeNull();
    expect(submit.json().feedback).toBeNull();
    expect(submit.json().graded_at).toBeNull();

    const list = await app.inject({
      method: 'GET',
      url: '/api/parent/homework',
      headers: { authorization: `Bearer ${parentToken}` },
    });
    const item = list.json().items.find((x: any) => x.id === graded[0].homework_id);
    expect(item.submission.status).toBe('submitted');
    expect(item.submission.score).toBeNull();
    expect(item.submission.feedback).toBeNull();
  }, 60000);

  it('开放 API Key 不再出现在页面，平台面板改为服务端自检', async () => {
    const docs = await app.inject({ method: 'GET', url: '/open/docs' });
    expect(docs.statusCode).toBe(200);
    expect(docs.body).not.toContain('va_demo_growth_key_2026');
    const sandbox = await app.inject({ method: 'GET', url: '/open/sandbox' });
    expect(sandbox.statusCode).toBe(200);
    expect(sandbox.body).not.toContain('va_demo_growth_key_2026');

    const check = await api('POST', '/api/admin/open-demo-check', {});
    expect(check.statusCode).toBe(200);
    expect(check.json().keyExposed).toBe(false);
    expect(check.json().via).toBe('server-side');
    expect(JSON.stringify(check.json())).not.toContain('va_demo_growth_key_2026');
  }, 60000);

  it('Webhook 投递日志区分内置回执 internal 与外部外发', async () => {
    const hooks = await api('GET', '/api/admin/webhooks');
    expect(hooks.statusCode).toBe(200);
    const rows = hooks.json().deliveries as any[];
    expect(rows.some((d) => d.internal === true && d.transport === 'internal')).toBe(true);
    expect(rows.some((d) => d.internal === false && d.transport === 'external')).toBe(true);
  }, 60000);

  it('跨校区调课撞老师或目标教室冲突时返回 409 且不改库', async () => {
    const sch = await query<any>(
      `select * from class_schedule where teacher_id is not null and status='scheduled' order by start_at limit 1`,
    );
    expect(sch[0]).toBeTruthy();
    const target = await query<any>(
      `select id, name from campus where org_id=$1 and id<>$2 order by name limit 1`,
      [sch[0].org_id, sch[0].campus_id],
    );
    expect(target[0]).toBeTruthy();

    const teacherClone = await query<any>(
      `insert into class_schedule (org_id, campus_id, class_group_id, course_id, teacher_id, start_at, end_at, room, status)
       select org_id, $1, class_group_id, course_id, teacher_id, start_at, end_at, '冲突测试教室T', 'scheduled'
       from class_schedule where id=$2 returning id`,
      [target[0].id, sch[0].id],
    );
    const teacherClash = await api('POST', `/api/ops/schedules/${sch[0].id}/transfer-campus`, {
      campusId: target[0].id,
      room: '自由教室',
    });
    expect(teacherClash.statusCode).toBe(409);
    expect(teacherClash.json().error?.code).toBe('CONFLICT');
    await query(`delete from class_schedule where id=$1`, [teacherClone[0].id]);

    const roomClone = await query<any>(
      `insert into class_schedule (org_id, campus_id, class_group_id, course_id, teacher_id, start_at, end_at, room, status)
       select org_id, $1, class_group_id, course_id, null, start_at, end_at, '冲突测试教室R', 'scheduled'
       from class_schedule where id=$2 returning id`,
      [target[0].id, sch[0].id],
    );
    const before = await query<any>(`select campus_id, room from class_schedule where id=$1`, [sch[0].id]);
    const roomClash = await api('POST', `/api/ops/schedules/${sch[0].id}/transfer-campus`, {
      campusId: target[0].id,
      room: '冲突测试教室R',
    });
    expect(roomClash.statusCode).toBe(409);
    expect(roomClash.json().error?.code).toBe('CONFLICT');
    const after = await query<any>(`select campus_id, room from class_schedule where id=$1`, [sch[0].id]);
    expect(after[0]).toEqual(before[0]);
    await query(`delete from class_schedule where id=$1`, [roomClone[0].id]);
  }, 60000);
});
