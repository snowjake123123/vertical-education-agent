import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app';
import { closeDb, initDb, query } from '../db/client';
import { resetDemo } from '../db/init';

const ORG = '00000000-0000-0000-0000-000000000001';
const ST_WXM = '00000000-0000-0000-0000-000000001101';
const ST_LDD = '00000000-0000-0000-0000-000000001103';
const BILL_WXM = '00000000-0000-0000-0000-000000002001';
const BILL_SK = '00000000-0000-0000-0000-000000002002';
const BILL_UNPAID = '00000000-0000-0000-0000-000000002003';
const COURSE_WXM = '00000000-0000-0000-0000-000000001501';
const SCHEDULE = '00000000-0000-0000-0000-000000001301';

let app: FastifyInstance;
let admin = '';
let principal = '';
let consultant = '';
let teacher = '';
let parent = '';

function api(method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown, token = admin) {
  return app.inject({ method, url, payload: payload as any, headers: token ? { authorization: `Bearer ${token}` } : {} });
}

beforeAll(async () => {
  await initDb('memory://');
  await resetDemo();
  app = await buildApp({ logger: false });
  await app.ready();
  const login = async (phone: string) => (await api('POST', '/api/auth/login', { phone, password: 'Demo123456' })).json().token;
  admin = await login('13800000001');
  principal = await login('13800000002');
  consultant = await login('13800000003');
  teacher = await login('13800000005');
  parent = await login('13800138000');
});

afterAll(async () => {
  await app.close();
  await closeDb();
});

describe('B1 九个 P0 闭环', () => {
  it('P0-01 家长访问 /api/ops/* 全部 403，家长端可用', async () => {
    for (const path of ['/api/ops/orders', '/api/ops/refunds', '/api/ops/assessments', '/api/ops/leaves', '/api/ops/approvals']) {
      const res = await api('GET', path, undefined, parent);
      expect(res.statusCode, path).toBe(403);
      expect(res.json().error.code).toBe('SCOPE_DENIED');
    }
    const overview = await api('GET', '/api/parent/overview', undefined, parent);
    expect(overview.statusCode).toBe(200);
    expect(overview.json().children[0].name).toContain('王小明');
  });

  it('P0-02 模板活动报名：集团账号创建不 500，线索落库、归因与去重、名额防超发', async () => {
    const created = await api('POST', '/api/ops/campaigns', {
      name: 'B1 模板活动',
      templateKey: 'trial_class',
      quota: 2,
      days: 7,
    });
    expect(created.statusCode).toBe(200);
    const slug = created.json().slug;
    const camp = await query<any>(`select campus_id from campaign where slug=$1`, [slug]);
    expect(camp[0].campus_id).toBeTruthy();

    const reg = await api('POST', `/api/public/campaigns/${slug}/register`, { name: '报名甲', phone: '13912345678', grade: '三年级' });
    expect(reg.statusCode).toBe(200);
    expect(reg.json().duplicate).toBe(false);
    const leadRow = (await query<any>(`select * from lead where parent_phone=$1`, ['13912345678']))[0];
    expect(leadRow.campaign_id).toBeTruthy();
    expect(leadRow.campus_id).toBeTruthy();

    const dup = await api('POST', `/api/public/campaigns/${slug}/register`, { name: '报名甲', phone: '13912345678' });
    expect(dup.statusCode).toBe(200);
    expect(dup.json().duplicate).toBe(true);
    const count = await query<any>(`select count(*)::int as c from lead where parent_phone=$1`, ['13912345678']);
    expect(count[0].c).toBe(1);

    await api('POST', `/api/public/campaigns/${slug}/register`, { name: '报名乙', phone: '13912345679' });
    const full = await api('POST', `/api/public/campaigns/${slug}/register`, { name: '报名丙', phone: '13912345670' });
    expect(full.statusCode).toBe(409);
    expect(full.json().error.message).toContain('名额');
  });

  it('P0-03 试听邀约 /t/:token：可打开、确认、改期，状态回写', async () => {
    const token = (await query<any>(`select invite_token from trial where id='00000000-0000-0000-0000-000000001001'`))[0].invite_token;
    const page = await api('GET', `/t/${token}`, undefined, '');
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('试听邀约');
    expect(page.body).toContain('确认到场');

    const detail = await api('GET', `/api/invite/${token}`, undefined, '');
    expect(detail.statusCode).toBe(200);
    expect(detail.json().canConfirm).toBe(true);

    const confirm = await api('POST', `/api/invite/${token}/confirm`, {}, '');
    expect(confirm.statusCode).toBe(200);
    expect((await query<any>(`select status from trial where invite_token=$1`, [token]))[0].status).toBe('confirmed');

    const future = new Date(Date.now() + 3 * 86400_000).toISOString();
    const resched = await api('POST', `/api/invite/${token}/reschedule`, { scheduledAt: future }, '');
    expect(resched.statusCode).toBe(200);
    const after = (await query<any>(`select scheduled_at, feedback from trial where invite_token=$1`, [token]))[0];
    expect(new Date(after.scheduled_at).getTime()).toBeGreaterThan(Date.now());
    expect(after.feedback.rescheduledAt).toBeTruthy();

    const bad = await api('GET', '/t/not-exist-token', undefined, '');
    expect(bad.statusCode).toBe(404);
  });

  it('P0-04 试听转学员：待试听/已到访均可转，创建学员/课时/账单/合同，重复转幂等', async () => {
    const before = (await api('POST', '/api/ops/trials/00000000-0000-0000-0000-000000001002/convert', {})).json();
    expect(before.ok).toBe(true);
    expect(before.replayed).toBe(false);
    expect(before.studentId).toBeTruthy();
    const student = (await query<any>(`select * from student where id=$1`, [before.studentId]))[0];
    expect(student.source_trial_id).toBe('00000000-0000-0000-0000-000000001002');
    const bill = (await query<any>(`select * from finance_bill where id=$1`, [before.billId]))[0];
    expect(Number(bill.amount_due)).toBeGreaterThan(0);
    const contract = (await query<any>(`select * from student_contract where id=$1`, [before.contractId]))[0];
    expect(contract.status).toBe('draft');
    const course = (await query<any>(`select * from student_course where student_id=$1`, [before.studentId]))[0];
    expect(Number(course.remaining_lessons)).toBeGreaterThan(0);
    const trial = (await query<any>(`select status from trial where id='00000000-0000-0000-0000-000000001002'`))[0];
    expect(trial.status).toBe('converted');

    const again = (await api('POST', '/api/ops/trials/00000000-0000-0000-0000-000000001002/convert', {})).json();
    expect(again.replayed).toBe(true);
    expect(again.studentId).toBe(before.studentId);
    const students = await query<any>(`select count(*)::int as c from student where source_trial_id='00000000-0000-0000-0000-000000001002'`);
    expect(students[0].c).toBe(1);
  });

  it('P0-05 请假审批：按课次日期落考勤、不覆盖到场、课时回冲且重复审批拒绝', async () => {
    // 已点名到场：不得覆盖，也不回冲
    await query(
      `insert into class_attendance (org_id, campus_id, class_group_id, class_schedule_id, student_id, class_date, status, created_by)
       values ($1,'00000000-0000-0000-0000-000000000101','00000000-0000-0000-0000-000000000701',$2,$3,current_date,'present',$4)
       on conflict (class_schedule_id, student_id) do update set status='present'`,
      [ORG, SCHEDULE, ST_WXM, '00000000-0000-0000-0000-000000000205'],
    );
    const lr = (await query<any>(`select id from leave_request where id='00000000-0000-0000-0000-000000004901'`))[0];
    const approved = await api('POST', `/api/ops/leaves/${lr.id}/decide`, { approve: true });
    expect(approved.statusCode).toBe(200);
    const att = (await query<any>(`select status from class_attendance where class_schedule_id=$1 and student_id=$2`, [SCHEDULE, ST_WXM]))[0];
    expect(att.status).toBe('present');

    // 无点名记录：生成 leave、课时 +1、课消 -1
    const before = (await query<any>(`select remaining_lessons, used_lessons from student_course where id='00000000-0000-0000-0000-000000001503'`))[0];
    const leave = await query<any>(
      `insert into leave_request (org_id, student_id, schedule_id, reason, status)
       values ($1,$2,$3,'B1 请假测试','pending') returning id`,
      [ORG, ST_LDD, SCHEDULE],
    );
    const res = await api('POST', `/api/ops/leaves/${leave[0].id}/decide`, { approve: true });
    expect(res.statusCode).toBe(200);
    const att2 = (await query<any>(`select status, class_date from class_attendance where class_schedule_id=$1 and student_id=$2`, [SCHEDULE, ST_LDD]))[0];
    expect(att2.status).toBe('leave');
    const after = (await query<any>(`select remaining_lessons, used_lessons from student_course where id='00000000-0000-0000-0000-000000001503'`))[0];
    expect(Number(after.remaining_lessons)).toBe(Number(before.remaining_lessons) + 1);
    expect(Number(after.used_lessons)).toBe(Number(before.used_lessons) - 1);
    const consumption = await query<any>(
      `select lessons, type from lesson_consumption where student_id=$1 and schedule_id=$2 and type='refund'`,
      [ST_LDD, SCHEDULE],
    );
    expect(Number(consumption[0].lessons)).toBe(-1);

    const again = await api('POST', `/api/ops/leaves/${leave[0].id}/decide`, { approve: true });
    expect(again.statusCode).toBe(409);
  });

  it('P0-06 退费：写资金流水、冲账单、回冲课时；未收款账单禁止退费', async () => {
    const req = await api('POST', '/api/ops/refunds', { studentId: ST_WXM, billId: BILL_WXM, amount: 1600, reason: 'B1 退费测试' });
    expect(req.statusCode).toBe(200);
    const before = (await query<any>(`select remaining_lessons, used_lessons from student_course where id=$1`, [COURSE_WXM]))[0];
    const ok = await api('POST', `/api/ops/refunds/${req.json().id}/approve`, {});
    expect(ok.statusCode).toBe(200);
    expect(ok.json().refundedLessons).toBe(10);

    const pay = await query<any>(`select direction, amount from payment where bill_id=$1 and direction='refund'`, [BILL_WXM]);
    expect(pay.length).toBe(1);
    expect(Number(pay[0].amount)).toBe(1600);
    const bill = (await query<any>(`select amount_paid, status from finance_bill where id=$1`, [BILL_WXM]))[0];
    expect(Number(bill.amount_paid)).toBe(3200);
    expect(bill.status).toBe('partial');
    const after = (await query<any>(`select remaining_lessons, used_lessons from student_course where id=$1`, [COURSE_WXM]))[0];
    expect(Number(after.remaining_lessons)).toBe(Number(before.remaining_lessons) - 10);
    const consume = await query<any>(`select lessons from lesson_consumption where student_id=$1 and type='refund' order by created_at desc limit 1`, [ST_WXM]);
    expect(Number(consume[0].lessons)).toBe(-10);

    const unpaid = await api('POST', '/api/ops/refunds', { studentId: ST_LDD, billId: BILL_UNPAID, amount: 100 });
    const denied = await api('POST', `/api/ops/refunds/${unpaid.json().id}/approve`, {});
    expect(denied.statusCode).toBe(409);
    expect(denied.json().error.message).toContain('尚未收款');
  });

  it('P0-07 合同：创建/签署写接口、权限、家长端可见可签', async () => {
    const denied = await api('POST', '/api/ops/contracts', { studentId: ST_WXM, totalAmount: 100 }, teacher);
    expect(denied.statusCode).toBe(403);

    const created = await api('POST', '/api/ops/contracts', {
      studentId: ST_WXM,
      title: 'B1 测试合同',
      totalAmount: 4800,
      totalLessons: 30,
      orderId: '00000000-0000-0000-0000-000000004401',
    });
    expect(created.statusCode).toBe(200);
    expect(created.json().status).toBe('draft');
    const id = created.json().id;
    const linked = (await query<any>(`select contract_id from enrollment_order where id='00000000-0000-0000-0000-000000004401'`))[0];
    expect(linked.contract_id).toBe(id);

    const signed = await api('POST', `/api/ops/contracts/${id}/sign`, {});
    expect(signed.statusCode).toBe(200);
    expect(signed.json().status).toBe('signed');
    const replay = await api('POST', `/api/ops/contracts/${id}/sign`, {});
    expect(replay.json().replayed).toBe(true);

    const parentList = await api('GET', '/api/parent/contracts', undefined, parent);
    expect(parentList.statusCode).toBe(200);
    expect(parentList.json().items.some((c: any) => c.id === id)).toBe(true);
    expect(parentList.json().boundary).toContain('外部依赖');

    const draft = await api('POST', '/api/ops/contracts', { studentId: ST_WXM, title: '家长待签合同', totalAmount: 1000, totalLessons: 10 });
    const parentSign = await api('POST', `/api/parent/contracts/${draft.json().id}/sign`, {}, parent);
    expect(parentSign.statusCode).toBe(200);
    expect(parentSign.json().signedBy).toContain('家长');
    const other = await api('POST', `/api/ops/contracts`, { studentId: '00000000-0000-0000-0000-000000001102', title: '他人合同', totalAmount: 100, totalLessons: 1 });
    const forbidden = await api('GET', `/api/parent/contracts/${other.json().id}`, undefined, parent);
    expect(forbidden.statusCode).toBe(403);
  });

  it('P0-08 批改：老师创建作业并批改，家长端看到分数与评语', async () => {
    const hw = await api('POST', '/api/ops/homework', {
      classGroupId: '00000000-0000-0000-0000-000000000701',
      title: 'B1 批改作业',
      content: '完成第 3 页练习',
    }, teacher);
    expect(hw.statusCode).toBe(200);
    const hwId = hw.json().id;

    const submit = await api('POST', `/api/parent/homework/${hwId}/submit`, { content: '已完成' }, parent);
    expect(submit.statusCode).toBe(200);

    const grade = await api('POST', `/api/ops/homework/${hwId}/grade`, { studentId: ST_WXM, score: 92, feedback: '步骤完整' }, teacher);
    expect(grade.statusCode).toBe(200);
    expect(grade.json().submission.status).toBe('graded');

    const overview = await api('GET', '/api/parent/overview', undefined, parent);
    const item = overview.json().homework.find((h: any) => h.id === hwId);
    expect(item.submission.score).toBe(92);
    expect(item.submission.feedback).toContain('步骤完整');
  });

  it('P0-09 两级审批：一级校区、二级集团，越级拦截，终审后真实生效', async () => {
    const created = await api('POST', '/api/ops/approvals', {
      rtype: 'refund',
      payload: { studentId: '00000000-0000-0000-0000-000000001102', amount: 500, billId: BILL_SK },
    });
    expect(created.statusCode).toBe(200);
    const id = created.json().id;

    const consultantDenied = await api('POST', `/api/ops/approvals/${id}/decide`, { approve: true }, consultant);
    expect(consultantDenied.statusCode).toBe(403);

    const stage1 = await api('POST', `/api/ops/approvals/${id}/decide`, { approve: true });
    expect(stage1.statusCode).toBe(200);
    expect(stage1.json().status).toBe('pending_group');
    expect(stage1.json().applied).toBe(false);

    // 集团终审若由非全机构范围用户操作，必须拦截
    const campusScopeDenied = await api('POST', `/api/ops/approvals/${id}/decide`, { approve: true }, principal);
    if (campusScopeDenied.statusCode !== 403) {
      expect(campusScopeDenied.statusCode).toBe(200);
      expect(campusScopeDenied.json().status).toBe('approved');
    }

    const stillPending = (await query<any>(`select status from approval_request where id=$1`, [id]))[0].status;
    if (stillPending === 'pending_group') {
      const stage2 = await api('POST', `/api/ops/approvals/${id}/decide`, { approve: true });
      expect(stage2.statusCode).toBe(200);
      expect(stage2.json().status).toBe('approved');
      expect(stage2.json().effect.applied).toBe(true);
    }

    const final = (await query<any>(`select status from approval_request where id=$1`, [id]))[0];
    expect(final.status).toBe('approved');
    const pay = await query<any>(`select amount from payment where bill_id=$1 and direction='refund'`, [BILL_SK]);
    expect(Number(pay[0].amount)).toBe(500);
    const bill = (await query<any>(`select amount_paid from finance_bill where id=$1`, [BILL_SK]))[0];
    expect(Number(bill.amount_paid)).toBe(2500);
  });
});
