import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app';
import { closeDb, initDb, query } from '../db/client';
import { resetDemo } from '../db/init';

const ORG = '00000000-0000-0000-0000-000000000001';
const ST_WXM = '00000000-0000-0000-0000-000000001101';
const ST_SK = '00000000-0000-0000-0000-000000001102';
const ST_LDD = '00000000-0000-0000-0000-000000001103';
const COURSE_WXM = '00000000-0000-0000-0000-000000001501';
const COURSE_LDD = '00000000-0000-0000-0000-000000001503';
const CLASS_701 = '00000000-0000-0000-0000-000000000701';
const SCHEDULE = '00000000-0000-0000-0000-000000001301';
const BILL_SK = '00000000-0000-0000-0000-000000002002';
const BILL_LDD = '00000000-0000-0000-0000-000000002003';
const LEAD_WXM = '00000000-0000-0000-0000-000000000801';

let app: FastifyInstance;
let admin = '';
let parent = '';

function api(method: 'GET' | 'POST', url: string, payload?: unknown, token = admin) {
  return app.inject({ method, url, payload: payload as any, headers: token ? { authorization: `Bearer ${token}` } : {} });
}

function monthRange() {
  const now = new Date();
  const m = now.toISOString().slice(0, 7);
  const end = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  return { month: m, start: `${m}-01`, end: `${m}-${String(end).padStart(2, '0')}` };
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

describe('B4 财务与运营一致性', () => {
  it('签到回写考勤与课消：幂等、无课次/无课时异常可追溯', async () => {
    const link = await api('GET', `/api/ops/checkin-link/${ST_WXM}`);
    expect(link.statusCode).toBe(200);
    const wxmToken = new URL(link.json().url).searchParams.get('token')!;
    // 王小明今天已有签到事件（演示数据），重复扫码只回放，不重复扣课
    const beforeWxm = (await query<any>(`select remaining_lessons from student_course where id=$1`, [COURSE_WXM]))[0];
    const replayWxm = await api('POST', `/api/public/checkin/${ST_WXM}`, { token: wxmToken, event: 'arrive' }, '');
    expect(replayWxm.statusCode).toBe(200);
    expect(replayWxm.json().replayed).toBe(true);
    const afterWxm = (await query<any>(`select remaining_lessons from student_course where id=$1`, [COURSE_WXM]))[0];
    expect(Number(afterWxm.remaining_lessons)).toBe(Number(beforeWxm.remaining_lessons));

    const lddLink = await api('GET', `/api/ops/checkin-link/${ST_LDD}`);
    const token = new URL(lddLink.json().url).searchParams.get('token')!;
    const before = (await query<any>(`select remaining_lessons, used_lessons from student_course where id=$1`, [COURSE_LDD]))[0];
    const ok = await api('POST', `/api/public/checkin/${ST_LDD}`, { token, event: 'arrive' }, '');
    expect(ok.statusCode).toBe(200);
    expect(ok.json().attendance).toBe('present');
    expect(ok.json().lessonDeducted).toBe(1);
    expect(ok.json().anomaly).toBeNull();

    const att = await query<any>(`select status from class_attendance where class_schedule_id=$1 and student_id=$2`, [SCHEDULE, ST_LDD]);
    expect(att[0].status).toBe('present');
    const after = (await query<any>(`select remaining_lessons, used_lessons from student_course where id=$1`, [COURSE_LDD]))[0];
    expect(Number(after.remaining_lessons)).toBe(Number(before.remaining_lessons) - 1);
    expect(Number(after.used_lessons)).toBe(Number(before.used_lessons) + 1);
    const consume = await query<any>(`select lessons from lesson_consumption where student_id=$1 and schedule_id=$2 and type='normal'`, [ST_LDD, SCHEDULE]);
    expect(Number(consume[0].lessons)).toBe(1);
    const notice = await query<any>(`select title from notification where user_id='00000000-0000-0000-0000-000000000205' and kind='arrival'`);
    expect(notice.length).toBeGreaterThan(0);

    const replay = await api('POST', `/api/public/checkin/${ST_LDD}`, { token, event: 'arrive' }, '');
    expect(replay.json().replayed).toBe(true);
    const afterReplay = (await query<any>(`select remaining_lessons from student_course where id=$1`, [COURSE_LDD]))[0];
    expect(Number(afterReplay.remaining_lessons)).toBe(Number(after.remaining_lessons));

    const bad = await api('POST', `/api/public/checkin/${ST_LDD}`, { token: 'bad-token' }, '');
    expect(bad.statusCode).toBe(403);

    // 无班级学员：签到仍记账，但标注 NO_SCHEDULE，不扣课
    const skLink = await api('GET', `/api/ops/checkin-link/${ST_SK}`);
    const skToken = new URL(skLink.json().url).searchParams.get('token')!;
    const noSchedule = await api('POST', `/api/public/checkin/${ST_SK}`, { token: skToken }, '');
    expect(noSchedule.statusCode).toBe(200);
    expect(noSchedule.json().anomaly).toBe('NO_SCHEDULE');
    expect(noSchedule.json().lessonDeducted).toBe(0);
  });

  it('转介绍奖励台账：结算生成应付款、抵扣账单、付款留流水，重复操作幂等或拒绝', async () => {
    await query(`update referral set status='enrolled' where id='00000000-0000-0000-0000-000000003101'`);
    await query(
      `insert into referral (id, org_id, referrer_student_id, code, status, reward_amount, reward_status)
       values ('00000000-0000-0000-0000-000000003103',$1,$2,'LDD2026','enrolled',300,'pending')
       on conflict (id) do nothing`,
      [ORG, ST_LDD],
    );

    const settled = await api('POST', '/api/ops/referrals/settle', {});
    expect(settled.statusCode).toBe(200);
    expect(settled.json().settled).toBe(2);
    expect(settled.json().amount).toBe(500);

    const again = await api('POST', '/api/ops/referrals/settle', {});
    expect(again.json().settled).toBe(0);

    const list = await api('GET', '/api/ops/referral-rewards');
    expect(list.statusCode).toBe(200);
    expect(list.json().items.length).toBe(2);
    const rewardWxm = list.json().items.find((r: any) => r.student_id === ST_WXM);
    const rewardLdd = list.json().items.find((r: any) => r.student_id === ST_LDD);
    expect(rewardWxm).toBeTruthy();
    expect(rewardLdd).toBeTruthy();

    // 抵扣：300 元奖励冲郑多多未收款账单
    const offset = await api('POST', `/api/ops/referral-rewards/${rewardLdd.id}/offset`, { billId: BILL_LDD });
    expect(offset.statusCode).toBe(200);
    expect(offset.json().applied).toBe(300);
    expect(offset.json().remainingDue).toBe(2100);
    const bill = (await query<any>(`select amount_due, status from finance_bill where id=$1`, [BILL_LDD]))[0];
    expect(Number(bill.amount_due)).toBe(2100);
    const offsetAgain = await api('POST', `/api/ops/referral-rewards/${rewardLdd.id}/offset`, { billId: BILL_LDD });
    expect(offsetAgain.statusCode).toBe(409);

    // 付款：写 refund 流水，重放不重复写
    const pay = await api('POST', `/api/ops/referral-rewards/${rewardWxm.id}/pay`, { note: '现金发放' });
    expect(pay.statusCode).toBe(200);
    expect(pay.json().amount).toBe(200);
    const replay = await api('POST', `/api/ops/referral-rewards/${rewardWxm.id}/pay`, {});
    expect(replay.json().replayed).toBe(true);
    const payments = await query<any>(`select amount from payment where student_id=$1 and direction='refund' and note='转介绍奖励付款'`, [ST_WXM]);
    expect(payments.length).toBe(1);
    expect(Number(payments[0].amount)).toBe(200);
    const paidOffset = await api('POST', `/api/ops/referral-rewards/${rewardWxm.id}/offset`, { billId: BILL_LDD });
    expect(paidOffset.statusCode).toBe(409);
  });

  it('停课生成待补课并通知，补课完成扣课回写课消，重复销账拒绝', async () => {
    const cancel = await api('POST', `/api/ops/schedules/${SCHEDULE}/cancel`, { reason: '暴雨红色预警', createMakeup: true });
    expect(cancel.statusCode).toBe(200);
    expect(cancel.json().makeupCreated).toBe(2);
    const makeups = await query<any>(`select * from makeup_lesson where class_group_id=$1 and status='pending' and note like '%停课%' order by student_id`, [CLASS_701]);
    expect(makeups.length).toBe(2);
    const parentNotice = await query<any>(`select title from notification where user_id='00000000-0000-0000-0000-000000000206' and kind='schedule'`);
    expect(parentNotice.length).toBe(1);
    const teacherNotice = await query<any>(`select title from notification where user_id='00000000-0000-0000-0000-000000000205' and kind='schedule'`);
    expect(teacherNotice.length).toBeGreaterThan(0);

    const target = makeups.find((m: any) => m.student_id === ST_WXM);
    const before = (await query<any>(`select remaining_lessons, used_lessons from student_course where id=$1`, [COURSE_WXM]))[0];
    const done = await api('POST', `/api/ops/makeup/${target.id}/complete`, { note: '周六补课已上' });
    expect(done.statusCode).toBe(200);
    expect(done.json().lessonDeducted).toBe(1);
    const after = (await query<any>(`select remaining_lessons, used_lessons from student_course where id=$1`, [COURSE_WXM]))[0];
    expect(Number(after.remaining_lessons)).toBe(Number(before.remaining_lessons) - 1);
    const consume = await query<any>(`select lessons from lesson_consumption where student_id=$1 and type='makeup'`, [ST_WXM]);
    expect(Number(consume[0].lessons)).toBe(1);
    const doneNotice = await query<any>(`select title from notification where user_id='00000000-0000-0000-0000-000000000206' and kind='makeup'`);
    expect(doneNotice.length).toBe(1);
    const replay = await api('POST', `/api/ops/makeup/${target.id}/complete`, {});
    expect(replay.statusCode).toBe(409);
  });

  it('统一指标口径：/api/ops/metrics 与看板 KPI 一致并返回口径说明', async () => {
    const { month, start, end } = monthRange();
    const metrics = await api('GET', `/api/ops/metrics?start=${start}&end=${end}`);
    expect(metrics.statusCode).toBe(200);
    const m = metrics.json();
    expect(m.definitions.revenue).toContain('收款金额 − 退款金额');
    expect(typeof m.revenue).toBe('number');
    expect(m.period).toEqual({ start, end });

    const overview = await api('GET', `/api/ops/overview?month=${month}`);
    expect(overview.statusCode).toBe(200);
    const k = overview.json().kpis;
    expect(k.revenue).toBe(m.revenue);
    expect(k.conversionRate).toBe(m.conversionRate);
    expect(k.attendanceRate).toBe(m.attendanceRate);
    expect(k.consumptionRate).toBe(m.lessonRate);
    expect(overview.json().metricDefinitions.revenue).toContain('收款金额');
  });

  it('班级毛利：收入按收款−退款、成本按实际点名与当月课酬均价', async () => {
    const { month } = monthRange();
    const res = await api('GET', `/api/ops/profitability?month=${month}`);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.rate).toBe(160);
    const klass = body.items.find((i: any) => i.id === CLASS_701);
    expect(klass).toBeTruthy();
    expect(klass.lessons).toBeGreaterThan(0);
    expect(klass.cost).toBe(klass.lessons * 160);
    expect(klass.profit).toBe(Number((klass.revenue - klass.cost).toFixed(2)));
  });

  it('跟进正文清洗：入库展示清洗后正文，原始输入留痕', async () => {
    const raw = '家长说，的招生招生活动';
    const res = await api('POST', `/api/ops/leads/${LEAD_WXM}/followups`, { content: raw, channel: 'call' });
    expect(res.statusCode).toBe(200);
    expect(res.json().content).not.toContain('的招生招生活动');
    expect(res.json().contentRaw).toBe(raw);
    const row = (await query<any>(`select content, content_raw from lead_followup where lead_id=$1 order by created_at desc limit 1`, [LEAD_WXM]))[0];
    expect(row.content_raw).toBe(raw);
    expect(row.content).not.toBe(raw);
    expect(row.content).toContain('家长说');
  });

  it('同名对象二次选择：返回候选列表并要求选择', async () => {
    await query(
      `insert into student (id, org_id, campus_id, name, parent_name, parent_phone, status, enrolled_at)
       values ('00000000-0000-0000-0000-000000001199',$1,'00000000-0000-0000-0000-000000000102','王小明','王先生','13700137009','active',current_date)
       on conflict (id) do nothing`,
      [ORG],
    );
    const res = await api('GET', '/api/ops/entities/resolve?type=student&name=%E7%8E%8B%E5%B0%8F%E6%98%8E');
    expect(res.statusCode).toBe(200);
    expect(res.json().ambiguous).toBe(true);
    expect(res.json().candidates.length).toBeGreaterThanOrEqual(2);
    expect(res.json().message).toContain('请选择');
    const classes = await api('GET', '/api/ops/entities/resolve?type=class&name=%E6%95%B0%E5%AD%A6');
    expect(classes.statusCode).toBe(200);
    expect(classes.json().candidates.length).toBeGreaterThan(0);
  });

  it('集团终审执行器：调价真实生效并写 ops_change_log', async () => {
    const created = await api('POST', '/api/ops/approvals', {
      rtype: 'price_adjust',
      payload: { studentId: ST_SK, billId: BILL_SK, newAmount: 6000 },
    });
    expect(created.statusCode).toBe(200);
    const id = created.json().id;
    const stage1 = await api('POST', `/api/ops/approvals/${id}/decide`, { approve: true });
    expect(stage1.statusCode).toBe(200);
    expect(stage1.json().status).toBe('pending_group');
    const stage2 = await api('POST', `/api/ops/approvals/${id}/decide`, { approve: true });
    expect(stage2.statusCode).toBe(200);
    expect(stage2.json().status).toBe('approved');
    expect(stage2.json().effect.toAmount).toBe(6000);
    const bill = (await query<any>(`select amount_due from finance_bill where id=$1`, [BILL_SK]))[0];
    expect(Number(bill.amount_due)).toBe(6000);
    const change = await query<any>(`select * from ops_change_log where entity_type='approval_request' and entity_id=$1 and action='execute_price_adjust'`, [id]);
    expect(change.length).toBe(1);
  });

  it('退学联动：冻结课时、关闭未结清账单、终止合同、移出班级并通知家长', async () => {
    await query(
      `insert into finance_bill (id, org_id, student_id, title, amount_due, amount_paid, status)
       values ('00000000-0000-0000-0000-000000002099',$1,$2,'退学前未结清',$3,0,'unpaid')
       on conflict (id) do nothing`,
      [ORG, ST_WXM, 1200],
    );
    await query(
      `insert into student_contract (id, org_id, student_id, title, total_amount, total_lessons, start_date, end_date, status)
       values ('00000000-0000-0000-0000-000000002199',$1,$2,'退学测试合同',4800,30,current_date - 30,current_date + 300,'signed')
       on conflict (id) do nothing`,
      [ORG, ST_WXM],
    );
    const before = (await query<any>(`select remaining_lessons from student_course where id=$1`, [COURSE_WXM]))[0];

    const res = await api('POST', `/api/ops/students/${ST_WXM}/status`, { status: 'left', reason: '家庭搬迁' });
    expect(res.statusCode).toBe(200);
    expect(res.json().frozenCourses).toBe(1);
    expect(res.json().closedBills).toBe(1);
    expect(res.json().terminatedContracts).toBeGreaterThanOrEqual(1);
    expect(Number(res.json().remainingLessons)).toBe(Number(before.remaining_lessons));

    const course = (await query<any>(`select status from student_course where id=$1`, [COURSE_WXM]))[0];
    expect(course.status).toBe('expired');
    const bill = (await query<any>(`select status from finance_bill where id='00000000-0000-0000-0000-000000002099'`))[0];
    expect(bill.status).toBe('cancelled');
    const contract = (await query<any>(`select status from student_contract where id='00000000-0000-0000-0000-000000002199'`))[0];
    expect(contract.status).toBe('terminated');
    const student = (await query<any>(`select class_group_id from student where id=$1`, [ST_WXM]))[0];
    // 保留班级历史归属，点名名单由 status='active' 过滤，退学后不再出现
    expect(student.class_group_id).not.toBeNull();
    const notice = await query<any>(`select title from notification where user_id='00000000-0000-0000-0000-000000000206' and kind='withdrawal'`);
    expect(notice.length).toBe(1);
  });
});
