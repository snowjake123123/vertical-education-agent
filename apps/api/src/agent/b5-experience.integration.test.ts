import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app';
import { closeDb, initDb, query } from '../db/client';
import { resetDemo } from '../db/init';

const ORG = '00000000-0000-0000-0000-000000000001';
const ADMIN_ID = '00000000-0000-0000-0000-000000000201';
const ST_WXM = '00000000-0000-0000-0000-000000001101';
const ST_SK = '00000000-0000-0000-0000-000000001102';
const ST_LDD = '00000000-0000-0000-0000-000000001103';
const CLASS_701 = '00000000-0000-0000-0000-000000000701';
const CLASS_702 = '00000000-0000-0000-0000-000000000702';

let app: FastifyInstance;
let admin = '';
let parent = '';
let seq = 0;

function api(method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown, token = admin) {
  return app.inject({ method, url, payload: payload as any, headers: token ? { authorization: `Bearer ${token}` } : {} });
}

async function newSession(token: string) {
  const res = await api('POST', '/api/sessions', { kind: 'adhoc', title: 'B5 会话' }, token);
  expect(res.statusCode).toBe(200);
  return res.json().id as string;
}

function cardEvents(body: string): any[] {
  const cards: any[] = [];
  for (const block of body.split('\n\n')) {
    if (!block.startsWith('event: card')) continue;
    const dataLine = block.split('\n').find((l) => l.startsWith('data: '));
    if (dataLine) cards.push(JSON.parse(dataLine.slice(6)));
  }
  return cards;
}

async function ask(token: string, sid: string, text: string) {
  seq += 1;
  const res = await app.inject({
    method: 'POST',
    url: `/api/sessions/${sid}/messages`,
    headers: { authorization: `Bearer ${token}`, accept: 'text/event-stream' },
    payload: { clientMsgId: `b5_${Date.now()}_${seq}`, text },
  });
  if (res.statusCode !== 200) throw new Error(res.body);
  return { body: res.body, cards: cardEvents(res.body) };
}

function month() {
  return new Date().toISOString().slice(0, 7);
}

beforeAll(async () => {
  await initDb('memory://');
  await resetDemo();
  app = await buildApp({ logger: false });
  await app.ready();
  const login = async (phone: string) => (await api('POST', '/api/auth/login', { phone, password: 'Demo123456' })).json().token;
  admin = await login('13800000001');
  parent = await login('13800138000');
});

afterAll(async () => {
  await app.close();
  await closeDb();
});

describe('B5 体验与 AI', () => {
  it('多孩绑定与切换：手机号+姓名绑定、切换后数据按孩子隔离', async () => {
    await query(
      `insert into student (id, org_id, campus_id, name, parent_name, parent_phone, class_group_id, status, enrolled_at)
       values ('00000000-0000-0000-0000-000000001201',$1,'00000000-0000-0000-0000-000000000101','王小二','王女士','13800138000',$2,'active',current_date)
       on conflict (id) do nothing`,
      [ORG, CLASS_701],
    );
    await query(
      `insert into student_course (id, org_id, student_id, course_id, class_group_id, total_lessons, used_lessons, remaining_lessons, expires_at, status)
       values ('00000000-0000-0000-0000-000000001205',$1,'00000000-0000-0000-0000-000000001201','00000000-0000-0000-0000-000000000601',$2,10,0,10,current_date+60,'active')
       on conflict (id) do nothing`,
      [ORG, CLASS_701],
    );

    const before = await api('GET', '/api/parent/children', undefined, parent);
    expect(before.statusCode).toBe(200);
    expect(before.json().items.length).toBe(1);
    expect(before.json().boundary).toContain('短信');
    expect(before.json().activeStudentId).toBe(ST_WXM);

    const bound = await api('POST', '/api/parent/children/bind', { phone: '13800138000', name: '王小二' }, parent);
    expect(bound.statusCode).toBe(200);
    expect(bound.json().studentId).toBe('00000000-0000-0000-0000-000000001201');
    expect(bound.json().replayed).toBe(false);
    const replay = await api('POST', '/api/parent/children/bind', { phone: '13800138000', name: '王小二' }, parent);
    expect(replay.json().replayed).toBe(true);

    const after = await api('GET', '/api/parent/children', undefined, parent);
    expect(after.json().items.length).toBe(2);
    expect(after.json().activeStudentId).toBe('00000000-0000-0000-0000-000000001201');

    const overview2 = await api('GET', '/api/parent/overview', undefined, parent);
    expect(overview2.json().children.length).toBe(1);
    expect(overview2.json().children[0].name).toBe('王小二');
    expect(overview2.json().activeStudentId).toBe('00000000-0000-0000-0000-000000001201');

    const switched = await api('POST', '/api/parent/active-child', { studentId: ST_WXM }, parent);
    expect(switched.statusCode).toBe(200);
    const overview1 = await api('GET', '/api/parent/overview', undefined, parent);
    expect(overview1.json().children[0].name).toBe('王小明');
    expect(overview1.json().activeStudentId).toBe(ST_WXM);

    const denied = await api('POST', '/api/parent/active-child', { studentId: ST_SK }, parent);
    expect(denied.statusCode).toBe(403);
    const notFound = await api('POST', '/api/parent/children/bind', { phone: '13800138000', name: '不存在的孩子' }, parent);
    expect(notFound.statusCode).toBe(404);
  });

  it('会话内指代承接：先查学员，再用「他」安排补课能落到同一学员', async () => {
    const sid = await newSession(admin);
    const first = await ask(admin, sid, '看下王小明最近的点评');
    expect(first.cards.length).toBeGreaterThan(0);

    const second = await ask(admin, sid, '给他安排补课，明天下午3点');
    expect(second.body).not.toContain('是哪位学员');
    const makeup = await query<any>(
      `select id, status, scheduled_at from makeup_lesson where org_id=$1 and student_id=$2 order by created_at desc limit 1`,
      [ORG, ST_WXM],
    );
    expect(makeup[0]).toBeTruthy();
    expect(makeup[0].status).toBe('scheduled');
    expect(new Date(makeup[0].scheduled_at).getTime()).toBeGreaterThan(Date.now());
  });

  it('兜底建议可点击：未识别指令返回带 reply 动作的卡片', async () => {
    const sid = await newSession(admin);
    const res = await ask(admin, sid, '阿巴阿巴随便说点什么');
    const help = res.cards.find((c) => c.cardType === 'help');
    expect(help).toBeTruthy();
    expect(Array.isArray(help.actions)).toBe(true);
    expect(help.actions.length).toBeGreaterThan(0);
    const action = help.actions[0];
    expect(action.kind).toBe('reply');
    expect(action.payload.text.length).toBeGreaterThan(0);
  });

  it('定时简报执行记录：真实 run 落库、可查、订阅关闭生效、失败可重跑', async () => {
    const run = await api('POST', '/api/digest/run-all', {});
    expect(run.statusCode).toBe(200);
    expect(run.json().runId).toBeTruthy();
    expect(run.json().failed).toBe(0);

    const list = await api('GET', '/api/ops/digest-runs');
    expect(list.statusCode).toBe(200);
    const row = list.json().items.find((r: any) => r.id === run.json().runId);
    expect(row).toBeTruthy();
    expect(row.status).toBe('success');
    expect(row.users).toBe(run.json().users);
    const digestRun = await api('GET', '/api/digest/runs');
    expect(digestRun.json().scheduler.timezone).toBeTruthy();
    expect(digestRun.json().boundary).toContain('simulated');

    // 关闭订阅后不再给该用户生成简报
    const off = await api('PUT', '/api/digest/subscription', { enabled: false, channel: 'in_app' });
    expect(off.statusCode).toBe(200);
    const sub = await api('GET', '/api/digest/subscription');
    expect(sub.json().enabled).toBe(false);
    const run2 = await api('POST', '/api/digest/run-all', {});
    const detail = run2.json().detail as any[];
    expect(detail.some((d) => d.userId === ADMIN_ID)).toBe(false);
    await api('PUT', '/api/digest/subscription', { enabled: true, channel: 'in_app' });

    // 失败记录可重跑
    const failed = await query<{ id: string }>(
      `insert into digest_run (trigger, status, users, failed, detail, finished_at)
       values ('schedule','failed',1,1,$1::jsonb,now()) returning id`,
      [JSON.stringify([{ userId: ADMIN_ID, name: '平台管理员', status: 'failed', error: '模拟失败' }])],
    );
    const retry = await api('POST', `/api/ops/digest-runs/${failed[0].id}/retry`, {});
    expect(retry.statusCode).toBe(200);
    expect(retry.json().retried).toBe(1);
    expect(retry.json().runId).toBeTruthy();
    expect(retry.json().runId).not.toBe(failed[0].id);
    const retriedRun = await query<any>(`select * from digest_run where id=$1`, [retry.json().runId]);
    expect(retriedRun[0].trigger).toBe('retry');
  });

  it('补课独立排期：可排期、看板可见，常规课次与补课冲突均拦截', async () => {
    const tomorrow = new Date(Date.now() + 86400_000);
    const ymd = tomorrow.toISOString().slice(0, 10);
    await query(
      `insert into class_schedule (id, org_id, campus_id, class_group_id, course_id, teacher_id, start_at, end_at, room, status)
       values ('00000000-0000-0000-0000-000000001309',$1,'00000000-0000-0000-0000-000000000101',$2,
         '00000000-0000-0000-0000-000000000601','00000000-0000-0000-0000-000000000205',$3::timestamptz,$4::timestamptz,'A101','scheduled')
       on conflict (id) do nothing`,
      [ORG, CLASS_701, `${ymd}T15:00:00+08:00`, `${ymd}T16:00:00+08:00`],
    );

    const conflict = await api('POST', `/api/ops/makeup/00000000-0000-0000-0000-000000001801/schedule`, {
      scheduledAt: `${ymd}T15:00:00+08:00`,
    });
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json().error.message).toContain('冲突');

    const ok = await api('POST', `/api/ops/makeup/00000000-0000-0000-0000-000000001801/schedule`, {
      scheduledAt: `${ymd}T18:00:00+08:00`,
      teacherId: '00000000-0000-0000-0000-000000000205',
      room: 'B203',
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().status).toBe('scheduled');

    const board = await api('GET', '/api/ops/makeup/schedule-board');
    expect(board.statusCode).toBe(200);
    const item = board.json().items.find((m: any) => m.id === '00000000-0000-0000-0000-000000001801');
    expect(item.status).toBe('scheduled');
    expect(item.teacher_name).toBe('陈老师');
    expect(board.json().boundary).toContain('冲突检测');

    // 同学员同一时间已有补课：再排一条应 409
    const extra = await query<{ id: string }>(
      `insert into makeup_lesson (org_id, student_id, class_group_id, status, note, created_by)
       values ($1,$2,$3,'pending','B5 冲突测试',$4) returning id`,
      [ORG, ST_LDD, CLASS_701, ADMIN_ID],
    );
    const dup = await api('POST', `/api/ops/makeup/${extra[0].id}/schedule`, { scheduledAt: `${ymd}T18:00:00+08:00` });
    expect(dup.statusCode).toBe(409);
  });

  it('毛利历史转课追溯：收款按班级快照归属，转班后原班级毛利不变', async () => {
    const before = await api('GET', `/api/ops/profitability?month=${month()}`);
    const oldClass = before.json().items.find((i: any) => i.id === CLASS_701);
    expect(oldClass.revenue).toBeGreaterThan(0);

    const moved = await api('POST', `/api/ops/students/${ST_WXM}/class-history`, { classGroupId: CLASS_702, reason: 'B5 转班测试' });
    expect(moved.statusCode).toBe(200);
    expect(moved.json().fromClassGroupId).toBe(CLASS_701);

    const after = await api('GET', `/api/ops/profitability?month=${month()}`);
    const oldAfter = after.json().items.find((i: any) => i.id === CLASS_701);
    expect(oldAfter.revenue).toBe(oldClass.revenue);

    const history = await api('GET', `/api/ops/students/${ST_WXM}/class-history`);
    expect(history.statusCode).toBe(200);
    expect(history.json().history.length).toBe(2);
    expect(history.json().history[0].class_group_id).toBe(CLASS_702);
    expect(history.json().history[1].ended_at).toBeTruthy();
    const paid = history.json().paymentsByClass.find((p: any) => p.class_group_id === CLASS_701);
    expect(paid.amount).toBe(4800);
    expect(history.json().note).toContain('快照');
  });

  it('终审转班执行器：两级审批后真实换班、写历史与转班记录、补差价账单', async () => {
    const created = await api('POST', '/api/ops/approvals', {
      rtype: 'transfer',
      payload: { studentId: ST_LDD, toClassGroupId: CLASS_702, priceDiff: 500 },
    });
    expect(created.statusCode).toBe(200);
    const id = created.json().id;
    const stage1 = await api('POST', `/api/ops/approvals/${id}/decide`, { approve: true });
    expect(stage1.json().status).toBe('pending_group');
    const stage2 = await api('POST', `/api/ops/approvals/${id}/decide`, { approve: true });
    expect(stage2.statusCode).toBe(200);
    expect(stage2.json().status).toBe('approved');
    expect(stage2.json().effect.rtype).toBe('transfer');
    expect(stage2.json().effect.toClassGroupId).toBe(CLASS_702);

    const student = await query<any>(`select class_group_id from student where id=$1`, [ST_LDD]);
    expect(student[0].class_group_id).toBe(CLASS_702);
    const course = await query<any>(`select class_group_id from student_course where student_id=$1 and status='active'`, [ST_LDD]);
    expect(course[0].class_group_id).toBe(CLASS_702);
    const transfer = await query<any>(`select status, price_diff from transfer_record where student_id=$1 order by created_at desc limit 1`, [ST_LDD]);
    expect(transfer[0].status).toBe('done');
    expect(Number(transfer[0].price_diff)).toBe(500);
    const bill = await query<any>(`select amount_due, status from finance_bill where student_id=$1 and title like '%转班补差价%'`, [ST_LDD]);
    expect(Number(bill[0].amount_due)).toBe(500);
    const history = await query<any>(`select class_group_id, ended_at from student_class_history where student_id=$1 order by started_at desc`, [ST_LDD]);
    expect(history[0].class_group_id).toBe(CLASS_702);
    expect(history[0].ended_at).toBeNull();
    expect(history.some((h: any) => h.class_group_id === CLASS_701 && h.ended_at)).toBe(true);
    const change = await query<any>(
      `select * from ops_change_log where entity_type='approval_request' and entity_id=$1 and action='execute_transfer'`,
      [id],
    );
    expect(change.length).toBe(1);
  });
});
