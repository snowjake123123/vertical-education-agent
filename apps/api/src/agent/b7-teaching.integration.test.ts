import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app';
import { closeDb, initDb, query } from '../db/client';
import { resetDemo } from '../db/init';

const ORG = '00000000-0000-0000-0000-000000000001';
const ST_WXM = '00000000-0000-0000-0000-000000001101';
const ST_LDD = '00000000-0000-0000-0000-000000001103';
const SCHEDULE = '00000000-0000-0000-0000-000000001301';

let app: FastifyInstance;
let admin = '';
let parent = '';

function api(method: 'GET' | 'POST', url: string, payload?: unknown, token = admin, headers: Record<string, string> = {}) {
  return app.inject({
    method,
    url,
    payload: payload as any,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
  });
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

describe('B7 教学与物资', () => {
  it('拍照点名：识别结果待确认、确认后写考勤并扣课，重复确认幂等', async () => {
    const photo = await api('POST', '/api/ops/attendance/photo-checkin', {
      scheduleId: SCHEDULE,
      studentIds: [ST_WXM],
      method: 'photo',
      imageRef: 'sandbox://photo/class-701.jpg',
    });
    expect(photo.statusCode).toBe(200);
    expect(photo.json().items.length).toBe(1);
    expect(photo.json().items[0].status).toBe('pending');
    expect(photo.json().boundary).toContain('unconfigured');

    const photoId = photo.json().items[0].id;
    const before = (await query<any>(`select remaining_lessons from student_course where id='00000000-0000-0000-0000-000000001501'`))[0];
    const confirm = await api('POST', `/api/ops/attendance/photo/${photoId}/confirm`, {});
    expect(confirm.statusCode).toBe(200);
    expect(confirm.json().attendance).toBe('present');
    expect(confirm.json().lessonDeducted).toBe(1);
    const att = await query<any>(`select status from class_attendance where class_schedule_id=$1 and student_id=$2`, [SCHEDULE, ST_WXM]);
    expect(att[0].status).toBe('present');
    const after = (await query<any>(`select remaining_lessons from student_course where id='00000000-0000-0000-0000-000000001501'`))[0];
    expect(Number(after.remaining_lessons)).toBe(Number(before.remaining_lessons) - 1);
    const replay = await api('POST', `/api/ops/attendance/photo/${photoId}/confirm`, {});
    expect(replay.json().replayed).toBe(true);
  });

  it('闸机回调：签名校验、event_id 幂等、到校写考勤并通知家长', async () => {
    const device = await api('POST', '/api/ops/gate/devices', { deviceId: 'gate-01', name: '前台闸机' });
    expect(device.statusCode).toBe(200);
    const secret = device.json().secret;
    const body = { eventId: 'evt-1001', event: 'arrive' as const, studentId: ST_LDD, scheduleId: SCHEDULE };
    const signature = crypto.createHmac('sha256', secret).update(`gate-01:${body.eventId}:${body.event}:${body.studentId}`).digest('hex');

    const bad = await api('POST', '/api/public/gate/gate-01', body, '', { 'x-gate-signature': 'deadbeef' });
    expect(bad.statusCode).toBe(403);

    const ok = await api('POST', '/api/public/gate/gate-01', body, '', { 'x-gate-signature': signature });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().status).toBe('accepted');
    expect(ok.json().attendance).toBe('present');
    const arrival = await query<any>(`select source from arrival_event where student_id=$1 and source='gate' order by occurred_at desc limit 1`, [ST_LDD]);
    expect(arrival[0].source).toBe('gate');

    const dup = await api('POST', '/api/public/gate/gate-01', body, '', { 'x-gate-signature': signature });
    expect(dup.json().status).toBe('duplicate');
    expect(dup.json().gateEventId).toBe(ok.json().gateEventId);

    const devices = await api('GET', '/api/ops/gate/devices');
    expect(devices.json().boundary).toContain('unconfigured');
    expect(devices.json().items.length).toBe(1);
  });

  it('教材库存与采购成本：入库更新库存，采购成本进入当月毛利', async () => {
    const created = await api('POST', '/api/ops/textbooks', { name: '数学练习册', sku: 'MATH-B1', stock: 10, unitCost: 12, price: 30 });
    expect(created.statusCode).toBe(200);
    const bookId = created.json().id;

    const purchase = await api('POST', `/api/ops/textbooks/${bookId}/purchase`, { qty: 20, unitCost: 13.5, supplier: '教育出版社' });
    expect(purchase.statusCode).toBe(200);
    expect(purchase.json().total).toBe(270);
    expect(purchase.json().stock).toBe(30);

    const books = await api('GET', '/api/ops/textbooks');
    const book = books.json().items.find((b: any) => b.id === bookId);
    expect(book.stock).toBe(30);
    expect(book.unit_cost).toBe(13.5);

    const purchases = await api('GET', `/api/ops/textbook-purchases?month=${month()}`);
    expect(purchases.statusCode).toBe(200);
    expect(purchases.json().total).toBe(270);
    expect(purchases.json().items[0].supplier).toBe('教育出版社');

    const profit = await api('GET', `/api/ops/profitability?month=${month()}`);
    expect(profit.json().textbookCost).toBe(270);
    const classProfit = profit.json().items.reduce((n: number, i: any) => n + i.profit, 0);
    expect(profit.json().orgProfit).toBe(Number((classProfit - 270).toFixed(2)));
  });

  it('积分体系：获得/兑换/余额不足拦截，家长可查', async () => {
    const earn = await api('POST', `/api/ops/points/${ST_WXM}/adjust`, { direction: 'earn', points: 100, reason: '课堂表现优秀' });
    expect(earn.statusCode).toBe(200);
    expect(earn.json().balance).toBe(100);
    const redeem = await api('POST', `/api/ops/points/${ST_WXM}/adjust`, { direction: 'redeem', points: 30, reason: '兑换文具' });
    expect(redeem.json().balance).toBe(70);
    const over = await api('POST', `/api/ops/points/${ST_WXM}/adjust`, { direction: 'redeem', points: 100, reason: '超额兑换' });
    expect(over.statusCode).toBe(409);
    expect(over.json().error.message).toContain('积分余额不足');

    const detail = await api('GET', `/api/ops/points/${ST_WXM}`);
    expect(detail.json().balance).toBe(70);
    expect(detail.json().items.length).toBe(2);
    const parentView = await api('GET', '/api/parent/points', undefined, parent);
    expect(parentView.json().items[0].balance).toBe(70);
    expect(parentView.json().boundary).toContain('暂不支持');
  });

  it('商城/选课/选座：库存扣减、座位冲突、sandbox 支付、核销与取消回收', async () => {
    const item = await api('POST', '/api/ops/shop/items', { name: '科学实验盒', kind: 'goods', price: 99, stock: 2 });
    expect(item.statusCode).toBe(200);
    const itemId = item.json().id;
    const items = await api('GET', '/api/ops/shop/items');
    expect(items.json().boundary).toContain('sandbox');

    const start = new Date(Date.now() + 2 * 86400_000).toISOString();
    const session = await api('POST', '/api/ops/shop/sessions', { title: '寒假科学营', startAt: start, room: '实验室', capacity: 2 });
    expect(session.statusCode).toBe(200);
    const sessionId = session.json().id;

    const order1 = await api('POST', '/api/ops/shop/orders', { studentId: ST_WXM, itemId, qty: 1, seatSessionId: sessionId, seatNo: 1 });
    expect(order1.statusCode).toBe(200);
    expect(order1.json().amount).toBe(99);
    expect(order1.json().channel).toBe('sandbox');

    const seatTaken = await api('POST', '/api/ops/shop/orders', { studentId: ST_LDD, itemId, qty: 1, seatSessionId: sessionId, seatNo: 1 });
    expect(seatTaken.statusCode).toBe(409);
    expect(seatTaken.json().error.message).toContain('座位');

    const pay1 = await api('POST', `/api/ops/shop/orders/${order1.json().id}/pay`, {});
    expect(pay1.statusCode).toBe(200);
    expect(pay1.json().status).toBe('paid');
    expect(pay1.json().boundary).toContain('sandbox');
    const stockAfter = await query<any>(`select stock from shop_item where id=$1`, [itemId]);
    expect(stockAfter[0].stock).toBe(1);

    const seats = await api('GET', `/api/ops/shop/sessions/${sessionId}/seats`);
    expect(seats.json().available).toBe(1);
    expect(seats.json().taken[0].seat_no).toBe(1);

    const order2 = await api('POST', '/api/ops/shop/orders', { studentId: ST_LDD, itemId, qty: 1, seatSessionId: sessionId, seatNo: 2 });
    expect(order2.statusCode).toBe(200);
    await api('POST', `/api/ops/shop/orders/${order2.json().id}/pay`, {});
    const full = await api('POST', '/api/ops/shop/orders', { studentId: '00000000-0000-0000-0000-000000001102', itemId, qty: 1, seatSessionId: sessionId, seatNo: 1 });
    expect(full.statusCode).toBe(409);

    const verify = await api('POST', `/api/ops/shop/orders/${order1.json().id}/verify`, {});
    expect(verify.json().status).toBe('verified');
    const cancelVerified = await api('POST', `/api/ops/shop/orders/${order1.json().id}/cancel`, {});
    expect(cancelVerified.statusCode).toBe(409);

    const cancel2 = await api('POST', `/api/ops/shop/orders/${order2.json().id}/cancel`, {});
    expect(cancel2.statusCode).toBe(200);
    expect(cancel2.json().refunded).toBe(true);
    expect(cancel2.json().boundary).toContain('sandbox');
    const stockRestored = await query<any>(`select stock from shop_item where id=$1`, [itemId]);
    expect(stockRestored[0].stock).toBe(1);
  });

  it('加权成绩单：作业/测评/出勤加权可解释，家长可查本人孩子', async () => {
    const card = await api('GET', `/api/ops/students/${ST_WXM}/report-card`);
    expect(card.statusCode).toBe(200);
    const body = card.json();
    expect(body.components.homework.score).toBe(92);
    expect(body.components.assessment.score).toBe(86);
    expect(body.components.attendance.total).toBeGreaterThan(0);
    const expected =
      body.components.homework.score * 0.3 +
      body.components.assessment.score * 0.5 +
      body.components.attendance.score * 0.2;
    expect(body.weightedTotal).toBe(Number(expected.toFixed(2)));
    expect(body.method).toContain('作业 30%');
    expect(body.boundary).toContain('unconfigured');

    const parentCard = await api('GET', `/api/parent/report-card?studentId=${ST_WXM}`, undefined, parent);
    expect(parentCard.statusCode).toBe(200);
    expect(parentCard.json().studentName).toBe('王小明');
    expect(parentCard.json().weightedTotal).toBe(body.weightedTotal);
    const other = await api('GET', `/api/parent/report-card?studentId=${ST_LDD}`, undefined, parent);
    expect(other.statusCode).toBe(403);
  });
});
