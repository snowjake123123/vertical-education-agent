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
const BILL_WXM = '00000000-0000-0000-0000-000000002001';
const BILL_SK = '00000000-0000-0000-0000-000000002002';
const BILL_LDD = '00000000-0000-0000-0000-000000002003';

let app: FastifyInstance;
let admin = '';
let parent = '';

function api(method: 'GET' | 'POST', url: string, payload?: unknown, token = admin) {
  return app.inject({ method, url, payload: payload as any, headers: token ? { authorization: `Bearer ${token}` } : {} });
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

describe('B6 收费增值', () => {
  it('电子钱包：充值入账、预存金抵扣账单、余额不足拦截，家长可查', async () => {
    const denied = await api('GET', '/api/ops/wallets', undefined, parent);
    expect(denied.statusCode).toBe(403);

    const topup = await api('POST', `/api/ops/wallets/${ST_SK}/topup`, { amount: 1000, method: 'wechat', note: '家长预存' });
    expect(topup.statusCode).toBe(200);
    expect(topup.json().balance).toBe(1000);
    const pay = await query<any>(`select direction, amount from payment where id=$1`, [topup.json().paymentId]);
    expect(pay[0].direction).toBe('receipt');
    expect(Number(pay[0].amount)).toBe(1000);

    const wallet = await api('GET', `/api/ops/wallets/${ST_SK}`);
    expect(wallet.statusCode).toBe(200);
    expect(wallet.json().balance).toBe(1000);
    expect(wallet.json().items[0].type).toBe('topup');

    const used = await api('POST', `/api/ops/wallets/${ST_SK}/pay-bill`, { billId: BILL_SK, amount: 400 });
    expect(used.statusCode).toBe(200);
    expect(used.json().paid).toBe(400);
    expect(used.json().balance).toBe(600);
    const bill = await query<any>(`select amount_paid from finance_bill where id=$1`, [BILL_SK]);
    expect(Number(bill[0].amount_paid)).toBe(3400);

    await api('POST', `/api/ops/wallets/${ST_SK}/pay-bill`, { billId: BILL_SK, amount: 600 });
    const empty = await api('POST', `/api/ops/wallets/${ST_SK}/pay-bill`, { billId: BILL_SK, amount: 100 });
    expect(empty.statusCode).toBe(409);
    expect(empty.json().error.message).toContain('余额不足');

    await api('POST', `/api/ops/wallets/${ST_WXM}/topup`, { amount: 500 });
    const parentView = await api('GET', '/api/parent/wallet', undefined, parent);
    expect(parentView.statusCode).toBe(200);
    expect(parentView.json().items.some((w: any) => w.studentId === ST_WXM && w.balance === 500)).toBe(true);
    expect(parentView.json().boundary).toContain('支付通道未配置');
  });

  it('优惠券中心：建券、发放、核销抵扣账单，重复核销与门槛校验拦截', async () => {
    const created = await api('POST', '/api/ops/coupons', {
      name: 'B6 满 1000 减 300',
      kind: 'amount',
      value: 300,
      minAmount: 1000,
      total: 50,
    });
    expect(created.statusCode).toBe(200);
    const couponId = created.json().id;

    const issued = await api('POST', `/api/ops/coupons/${couponId}/issue`, { studentIds: [ST_LDD, ST_WXM] });
    expect(issued.statusCode).toBe(200);
    expect(issued.json().issued).toBe(2);
    const again = await api('POST', `/api/ops/coupons/${couponId}/issue`, { studentIds: [ST_LDD] });
    expect(again.json().issued).toBe(0);

    const list = await api('GET', '/api/ops/coupons');
    const row = list.json().items.find((c: any) => c.id === couponId);
    expect(row.unused).toBe(2);
    expect(list.json().boundary).toContain('unconfigured');

    const issue = await query<any>(`select id from coupon_issue where coupon_id=$1 and student_id=$2`, [couponId, ST_LDD]);
    const redeem = await api('POST', `/api/ops/coupon-issues/${issue[0].id}/redeem`, { billId: BILL_LDD });
    expect(redeem.statusCode).toBe(200);
    expect(redeem.json().discount).toBe(300);
    expect(redeem.json().remainingDue).toBe(2100);
    const dup = await api('POST', `/api/ops/coupon-issues/${issue[0].id}/redeem`, { billId: BILL_LDD });
    expect(dup.statusCode).toBe(409);

    const parentCoupons = await api('GET', '/api/parent/coupons', undefined, parent);
    expect(parentCoupons.statusCode).toBe(200);
    expect(parentCoupons.json().items.some((c: any) => c.student_name === '王小明')).toBe(true);
  });

  it('退费按剩余课时试算：账单实收÷总课时×剩余有效课时', async () => {
    const quote = await api('GET', `/api/ops/refunds/quote?studentId=${ST_WXM}&billId=${BILL_WXM}`);
    expect(quote.statusCode).toBe(200);
    const body = quote.json();
    expect(body.totalLessons).toBe(30);
    expect(body.billPaid).toBe(4800);
    expect(body.lines[0].unitPrice).toBe(160);
    expect(body.lines[0].remainingLessons).toBe(25);
    expect(body.estimatedTotal).toBe(4000);
    expect(body.basis).toContain('实收金额');
    expect(body.boundary).toContain('两级审批');
  });

  it('课时有效期：过期课时签到不扣课并标注异常，可查询与批量过期', async () => {
    await query(`update student_course set expires_at=current_date - 1 where id=$1`, [COURSE_LDD]);
    const link = await api('GET', `/api/ops/checkin-link/${ST_LDD}`);
    const token = new URL(link.json().url).searchParams.get('token')!;
    const before = (await query<any>(`select remaining_lessons from student_course where id=$1`, [COURSE_LDD]))[0];
    const checkin = await api('POST', `/api/public/checkin/${ST_LDD}`, { token }, '');
    expect(checkin.statusCode).toBe(200);
    expect(checkin.json().anomaly).toBe('LESSON_EXPIRED');
    expect(checkin.json().lessonDeducted).toBe(0);
    const after = (await query<any>(`select remaining_lessons from student_course where id=$1`, [COURSE_LDD]))[0];
    expect(Number(after.remaining_lessons)).toBe(Number(before.remaining_lessons));

    const validity = await api('GET', `/api/ops/lessons/validity?days=30`);
    expect(validity.statusCode).toBe(200);
    const line = validity.json().items.find((i: any) => i.id === COURSE_LDD);
    expect(line.expired).toBe(true);
    expect(validity.json().boundary).toContain('拦截');

    const dry = await api('POST', '/api/ops/lessons/expire-sweep', { dryRun: true });
    expect(dry.json().count).toBeGreaterThanOrEqual(1);
    const sweep = await api('POST', '/api/ops/lessons/expire-sweep', {});
    expect(sweep.statusCode).toBe(200);
    expect(sweep.json().expired).toBeGreaterThanOrEqual(1);
    const expired = (await query<any>(`select status from student_course where id=$1`, [COURSE_LDD]))[0];
    expect(expired.status).toBe('expired');
  });

  it('短信通道：未配置时如实标注 simulated，不伪装已发送', async () => {
    const status = await api('GET', '/api/ops/sms/status');
    expect(status.statusCode).toBe(200);
    expect(status.json().configured).toBe(false);
    expect(status.json().provider).toBe('unconfigured');
    expect(status.json().boundary).toContain('simulated');

    const send = await api('POST', '/api/ops/sms/send', { phone: '13800138000', template: 'class_reminder', content: '王小明今天 15:00 有课' });
    expect(send.statusCode).toBe(200);
    expect(send.json().status).toBe('simulated');
    expect(send.json().boundary).toContain('未真实下发');
    const row = await query<any>(`select status, provider from sms_log where id=$1`, [send.json().id]);
    expect(row[0].status).toBe('simulated');
    expect(row[0].provider).toBe('unconfigured');
  });

  it('课前/欠费提醒：真实执行记录、站内通知、重复运行去重，外部通道标注 simulated', async () => {
    // 固定造一节 2 小时后的课，避免依赖演示课次的时间点（晚于 15:00 运行时无未来课）
    await query(
      `insert into class_schedule (id, org_id, campus_id, class_group_id, course_id, teacher_id, start_at, end_at, room, status)
       values ('00000000-0000-0000-0000-000000001399',$1,'00000000-0000-0000-0000-000000000101','00000000-0000-0000-0000-000000000701',
         '00000000-0000-0000-0000-000000000601','00000000-0000-0000-0000-000000000205',now() + interval '2 hours',now() + interval '3 hours','A101','scheduled')
       on conflict (id) do nothing`,
      [ORG],
    );
    const preview = await api('GET', '/api/ops/reminders/preview?kind=class&hours=48');
    expect(preview.statusCode).toBe(200);
    expect(preview.json().count).toBeGreaterThan(0);

    const run = await api('POST', '/api/ops/reminders/run', { kind: 'class', hours: 48 });
    expect(run.statusCode).toBe(200);
    expect(run.json().runId).toBeTruthy();
    expect(run.json().sent).toBeGreaterThan(0);
    expect(run.json().boundary).toContain('simulated');
    const notice = await query<any>(
      `select id from notification where user_id='00000000-0000-0000-0000-000000000206' and kind='trial_reminder'`,
    );
    expect(notice.length).toBeGreaterThan(0);

    const rerun = await api('POST', '/api/ops/reminders/run', { kind: 'class', hours: 48 });
    expect(rerun.json().sent).toBe(0);
    expect(rerun.json().skipped).toBeGreaterThan(0);

    const arrears = await api('POST', '/api/ops/reminders/run', { kind: 'arrears' });
    expect(arrears.statusCode).toBe(200);
    expect(arrears.json().runId).toBeTruthy();

    const runs = await api('GET', '/api/ops/reminders/runs');
    expect(runs.statusCode).toBe(200);
    expect(runs.json().items.length).toBeGreaterThanOrEqual(3);
    const sms = await query<any>(`select count(*)::int as c from sms_log`);
    expect(sms[0].c).toBeGreaterThan(0);
  });
});
