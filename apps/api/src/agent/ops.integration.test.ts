import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { AuthContext } from '../shared/permissions';
import { buildApp } from '../app';
import { closeDb, initDb, query } from '../db/client';
import { resetDemo } from '../db/init';
import { ensureInbox, getOwnedSession, type SessionRow } from '../modules/sessions/service';
import { runAgentTurn } from './runtime';

let app: FastifyInstance;
let seq = 0;

async function authFor(roleKey: string, name?: string): Promise<AuthContext> {
  const rows = await query<any>(
    `select u.id, u.name, u.org_id, r.code as role_key, r.name as role_name, ur.scope, ur.campus_ids
     from app_user u join user_role ur on ur.user_id=u.id join app_role r on r.id=ur.role_id
     where r.code=$1 ${name ? 'and u.name=$2' : ''} order by u.id limit 1`,
    name ? [roleKey, name] : [roleKey],
  );
  const row = rows[0];
  const perms = await query<{ code: string }>(
    `select p.code from role_permission rp join permission p on p.id=rp.permission_id
     join app_role r on r.id=rp.role_id where r.code=$1`,
    [roleKey],
  );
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

async function turn(auth: AuthContext, sessionId: string, text: string) {
  const session = (await getOwnedSession(auth, sessionId)) as SessionRow;
  seq += 1;
  return runAgentTurn({
    auth,
    session,
    text,
    clientMsgId: `ops_${Date.now()}_${seq}`,
    requestId: `ops_req_${seq}`,
  });
}

/** 高风险操作必须先出确认卡；这里模拟用户点“确认”后再次执行 */
async function turnConfirmed(auth: AuthContext, sessionId: string, text: string) {
  const first = await turn(auth, sessionId, text);
  if (first.cards.some((c) => c.cardType === 'confirm')) {
    return turn(auth, sessionId, '确认');
  }
  return first;
}

const SCHEDULE_TODAY = '00000000-0000-0000-0000-000000001301';

beforeAll(async () => {
  await initDb('memory://');
  await resetDemo();
  app = await buildApp({ logger: false });
}, 120000);

afterAll(async () => {
  await app.close();
  await closeDb();
});

describe('考勤点名与课消', () => {
  it('老师按课次点名：到场扣课、请假生成待补课', async () => {
    const auth = await authFor('teacher', '陈老师');
    const session = await ensureInbox(auth);
    const r = await turn(auth, session.id, '给今天的趣味数学A班点名，王小明到了，郑多多请假');
    expect(r.cards[0]?.cardType).toBe('confirm');
    const before = await query<any>(`select count(*)::int as c from class_attendance where class_schedule_id=$1`, [SCHEDULE_TODAY]);
    expect(before[0].c).toBe(0);
    const done = await turn(auth, session.id, '确认');
    const card = done.cards.find((c) => c.cardType === 'attendance_list');
    expect(card).toBeTruthy();
    expect(card!.meta?.tables.some((t) => t.table === 'class_attendance' && t.op === 'write')).toBe(true);
    expect(card!.meta?.audited).toBe(true);

    const att = await query<any>(
      `select student_id, status from class_attendance where class_schedule_id=$1 order by status`,
      [SCHEDULE_TODAY],
    );
    expect(att.length).toBe(2);
    expect(att.some((a) => a.status === 'present')).toBe(true);
    expect(att.some((a) => a.status === 'leave')).toBe(true);

    const sc = await query<any>(
      `select remaining_lessons, used_lessons from student_course
       where id='00000000-0000-0000-0000-000000001501'`,
    );
    expect(sc[0].remaining_lessons).toBe(24);
    expect(sc[0].used_lessons).toBe(6);

    const makeup = await query<any>(
      `select id from makeup_lesson where student_id='00000000-0000-0000-0000-000000001103' and status='pending'`,
    );
    expect(makeup.length).toBeGreaterThan(0);

    const audit = await query<any>(
      `select decision from audit_log where action='attendance.mark' order by id desc limit 1`,
    );
    expect(audit[0].decision).toBe('allow');
  });

  it('课时不足时拒绝扣课并回滚课消', async () => {
    await query(
      `update student_course set used_lessons=40, remaining_lessons=0 where id='00000000-0000-0000-0000-000000001502'`,
    );
    const auth = await authFor('principal', '王校长');
    const session = await ensureInbox(auth);
    const r = await turnConfirmed(auth, session.id, '给明天的少儿编程入门班点名，孙可到了');
    expect(r.text).toContain('剩余课时不足');
    const sc = await query<any>(
      `select remaining_lessons from student_course where id='00000000-0000-0000-0000-000000001502'`,
    );
    expect(sc[0].remaining_lessons).toBe(0);
    const att = await query<any>(
      `select count(*)::int as c from class_attendance where class_schedule_id='00000000-0000-0000-0000-000000001302'`,
    );
    expect(att[0].c).toBe(0);
    await query(
      `update student_course set used_lessons=0, remaining_lessons=40 where id='00000000-0000-0000-0000-000000001502'`,
    );
  });

  it('家长只能看到自己孩子的考勤与课消', async () => {
    const auth = await authFor('parent', '王女士');
    const session = await ensureInbox(auth);
    const att = await turn(auth, session.id, '孩子的考勤记录');
    expect(att.cards[0]?.cardType).toBe('attendance_list');
    const rows = (att.cards[0]!.data as any).items as Array<{ studentName: string }>;
    expect(rows.every((x) => x.studentName === '王小明')).toBe(true);

    const lesson = await turn(auth, session.id, '孩子还剩多少课时');
    expect(lesson.cards[0]?.cardType).toBe('lesson_balance');
    const items = (lesson.cards[0]!.data as any).items as Array<{ studentName: string }>;
    expect(items.length).toBe(1);
    expect(items[0].studentName).toBe('王小明');

    const pay = await turn(auth, session.id, '孩子的缴费记录');
    expect(pay.cards[0]?.cardType).toBe('finance_reconcile');
    const billItems = (pay.cards[0]!.data as any).billItems as Array<{ studentName: string }>;
    expect(billItems.every((x) => x.studentName === '王小明')).toBe(true);
  });
});

describe('记账式收款与财务对账', () => {
  it('校长登记收款并更新账单', async () => {
    const auth = await authFor('principal', '王校长');
    const session = await ensureInbox(auth);
    const r = await turnConfirmed(auth, session.id, '收到孙可学费3000元，微信转账');
    expect(r.cards[0]?.cardType).toBe('finance_payment');
    const pay = await query<any>(
      `select amount, direction, method from payment where student_id='00000000-0000-0000-0000-000000001102'
       order by created_at desc limit 1`,
    );
    expect(Number(pay[0].amount)).toBe(3000);
    expect(pay[0].direction).toBe('receipt');
    expect(pay[0].method).toBe('wechat');
    const bill = await query<any>(
      `select amount_paid, status from finance_bill where id='00000000-0000-0000-0000-000000002002'`,
    );
    expect(Number(bill[0].amount_paid)).toBe(6000);
    expect(bill[0].status).toBe('partial');
  });

  it('校长查看欠费对账，金额来自真实账单', async () => {
    const auth = await authFor('principal', '王校长');
    const session = await ensureInbox(auth);
    const r = await turn(auth, session.id, '查一下当前欠费对账');
    const card = r.cards[0];
    expect(card?.cardType).toBe('finance_reconcile');
    const d = card!.data as any;
    expect(Number(d.due)).toBe(14000);
    expect(Number(d.paid)).toBe(10800);
    expect(Number(d.outstanding)).toBe(3200);
  });

  it('退费金额不能超过已收金额', async () => {
    const auth = await authFor('principal', '王校长');
    const session = await ensureInbox(auth);
    const r = await turn(auth, session.id, '给孙可退费10000元');
    expect(r.text).toContain('退费金额不能超过已收金额');
  });
});

describe('电子合同与预收费合规', () => {
  it('超过 60 课时拒绝签约', async () => {
    const auth = await authFor('principal', '王校长');
    const session = await ensureInbox(auth);
    const r = await turn(auth, session.id, '给王小明签合同，金额4800，80课时');
    expect(r.text).toContain('不能超过 60 课时');
  });

  it('合规合同签署成功并写入签署记录', async () => {
    const auth = await authFor('principal', '王校长');
    const session = await ensureInbox(auth);
    const r = await turnConfirmed(auth, session.id, '给王小明签合同，金额4800，30课时');
    const card = r.cards.find((c) => c.cardType === 'contract_created');
    expect(card).toBeTruthy();
    const row = await query<any>(
      `select status, signed_by, total_lessons from student_contract
       where student_id='00000000-0000-0000-0000-000000001101' order by created_at desc limit 1`,
    );
    expect(row[0].status).toBe('signed');
    expect(row[0].total_lessons).toBe(30);
    expect(row[0].signed_by).toBeTruthy();
  });

  it('合同到期提醒返回即将到期合同', async () => {
    const auth = await authFor('principal', '王校长');
    const session = await ensureInbox(auth);
    const r = await turn(auth, session.id, '查一下即将到期的合同');
    const card = r.cards.find((c) => c.cardType === 'contract_list');
    expect(card).toBeTruthy();
    const items = (card!.data as any).items as Array<{ studentName: string }>;
    expect(items.some((i) => i.studentName === '孙可')).toBe(true);
  });
});

describe('家长端 H5 聚合接口', () => {
  it('家长登录后可获取本人孩子的课表/考勤/课消/缴费/合同', async () => {
    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { phone: '13800138000', password: 'Demo123456' },
    });
    expect(login.statusCode).toBe(200);
    const token = login.json().token as string;
    const res = await app.inject({
      method: 'GET',
      url: '/api/parent/overview',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.children.length).toBe(1);
    expect(body.children[0].name).toBe('王小明');
    expect(body.lessons.length).toBeGreaterThan(0);
    expect(body.attendance.length).toBeGreaterThan(0);
    expect(body.bills.length).toBe(1);
    expect(body.contracts.length).toBeGreaterThan(0);
    expect(body.schedules.length).toBeGreaterThan(0);
    expect(body.bills.every((b: any) => b.student_name === '王小明')).toBe(true);
  });

  it('家长无法通过数据视图看到其他学员账单', async () => {
    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { phone: '13800138000', password: 'Demo123456' },
    });
    const token = login.json().token as string;
    const res = await app.inject({
      method: 'GET',
      url: '/api/views/finance_bills?pageSize=50',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(200);
    const rows = res.json().rows as Array<{ studentName: string }>;
    expect(rows.length).toBe(1);
    expect(rows[0].studentName).toBe('王小明');
  });
});
