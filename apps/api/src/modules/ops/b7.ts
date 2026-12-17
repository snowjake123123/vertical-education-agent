import crypto from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { query, withTx } from '../../db/client';
import { ConflictError, ForbiddenError, NotFoundError } from '../../shared/errors';
import { auditRest, recordChange, requirePermission } from './service';

const r2 = (n: number) => Number(n.toFixed(2));

async function log(req: FastifyRequest, action: string, resourceType: string, resourceId: string | null, after: Record<string, unknown>) {
  await auditRest({
    auth: req.auth,
    requestId: String(req.id),
    action,
    resourceType,
    resourceId,
    after,
    ip: req.ip,
    userAgent: req.headers['user-agent'] ?? null,
  });
}

function gateSignature(secret: string, deviceId: string, body: { eventId: string; event: string; studentId?: string }) {
  return crypto
    .createHmac('sha256', secret)
    .update(`${deviceId}:${body.eventId}:${body.event}:${body.studentId ?? ''}`)
    .digest('hex');
}

export function registerB7Routes(app: FastifyInstance) {
  // ------------------------------------------------------------ 拍照 / 人脸点名
  app.post('/api/ops/attendance/photo-checkin', { preHandler: app.authenticate }, async (req) => {
    requirePermission(req.auth, 'attendance:create');
    const body = z
      .object({
        scheduleId: z.string().uuid(),
        studentIds: z.array(z.string().uuid()).min(1).max(60),
        method: z.enum(['photo', 'face']).default('photo'),
        imageRef: z.string().max(300).optional(),
      })
      .parse(req.body ?? {});
    const schedule = (await query<any>(`select * from class_schedule where org_id=$1 and id=$2`, [req.auth.orgId, body.scheduleId]))[0];
    if (!schedule) throw new NotFoundError('课次不存在');
    const created = await query<any>(
      `insert into attendance_photo (org_id, schedule_id, student_id, method, provider, status, image_ref, created_by)
       select $1,$2,unnest($3::uuid[]),$4,'unconfigured','pending',$5,$6
       returning id, student_id, status`,
      [req.auth.orgId, body.scheduleId, `{${body.studentIds.join(',')}}`, body.method, body.imageRef ?? null, req.auth.userId],
    );
    await log(req, 'ops.attendance.photo_checkin', 'class_schedule', body.scheduleId, { count: created.length, method: body.method });
    return {
      ok: true,
      scheduleId: body.scheduleId,
      items: created,
      boundary: '人脸/图像识别算法未接入（unconfigured）：当前为老师上传识别名单后确认，置信度不参与自动判断',
    };
  });

  app.post('/api/ops/attendance/photo/:id/confirm', { preHandler: app.authenticate }, async (req) => {
    requirePermission(req.auth, 'attendance:create');
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const photo = (await query<any>(`select * from attendance_photo where org_id=$1 and id=$2`, [req.auth.orgId, id]))[0];
    if (!photo) throw new NotFoundError('拍照点名记录不存在');
    if (photo.status === 'confirmed') return { ok: true, id, status: 'confirmed', replayed: true, lessonDeducted: 0 };
    if (photo.status === 'rejected') throw new ConflictError('该记录已拒绝，不能确认');
    const result = await withTx(async (tx) => {
      await tx.query(`update attendance_photo set status='confirmed' where id=$1 and org_id=$2`, [id, req.auth.orgId]);
      let lessonDeducted = 0;
      if (!photo.student_id) return { attendance: 'unmatched', lessonDeducted };
      const schedule = (await tx.query<any>(`select * from class_schedule where org_id=$1 and id=$2`, [req.auth.orgId, photo.schedule_id]))[0];
      const existing = (
        await tx.query<any>(`select id, status from class_attendance where class_schedule_id=$1 and student_id=$2`, [photo.schedule_id, photo.student_id])
      )[0];
      if (existing) return { attendance: existing.status, lessonDeducted };
      const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Shanghai' });
      await tx.query(
        `insert into class_attendance (org_id, campus_id, class_group_id, class_schedule_id, student_id, teacher_id, class_date, status, lesson_units, note, created_by)
         values ($1,$2,$3,$4,$5,$6,$7::date,'present',1,'拍照点名确认',$6)`,
        [req.auth.orgId, schedule.campus_id, schedule.class_group_id, photo.schedule_id, photo.student_id, schedule.teacher_id, today],
      );
      const account = (
        await tx.query<any>(
          `select * from student_course where org_id=$1 and student_id=$2 and status='active' and remaining_lessons > 0
             and (expires_at is null or expires_at >= current_date)
           order by expires_at asc nulls last limit 1`,
          [req.auth.orgId, photo.student_id],
        )
      )[0];
      if (account) {
        await tx.query(
          `update student_course set used_lessons=used_lessons+1, remaining_lessons=greatest(0, remaining_lessons-1),
             status=case when remaining_lessons-1 <= 0 then 'exhausted' else 'active' end, updated_at=now() where id=$1`,
          [account.id],
        );
        await tx.query(
          `insert into lesson_consumption (org_id, student_id, student_course_id, schedule_id, lessons, type, note, created_by)
           values ($1,$2,$3,$4,1,'normal','拍照点名确认扣课',$5)`,
          [req.auth.orgId, photo.student_id, account.id, photo.schedule_id, req.auth.userId],
        );
        lessonDeducted = 1;
      }
      return { attendance: 'present', lessonDeducted };
    });
    await log(req, 'ops.attendance.photo_confirm', 'attendance_photo', id, { ...result });
    return { ok: true, id, status: 'confirmed', ...result };
  });

  // ------------------------------------------------------------ 闸机回调
  app.get('/api/ops/gate/devices', { preHandler: app.authenticate }, async (req) => {
    requirePermission(req.auth, 'schedule:read');
    const rows = await query<any>(`select id, device_id, name, status, created_at from gate_device where org_id=$1 order by created_at desc`, [req.auth.orgId]);
    return { items: rows, boundary: '闸机硬件厂商未对接（unconfigured），当前提供签名回调协议供硬件联调' };
  });

  app.post('/api/ops/gate/devices', { preHandler: app.authenticate }, async (req) => {
    requirePermission(req.auth, 'schedule:create');
    const body = z.object({ deviceId: z.string().min(2).max(60), name: z.string().min(1).max(40) }).parse(req.body ?? {});
    const secret = crypto.randomBytes(18).toString('hex');
    const row = (
      await query<any>(
        `insert into gate_device (org_id, device_id, name, secret) values ($1,$2,$3,$4)
         on conflict (org_id, device_id) do update set name=$3 returning id, device_id, name, status`,
        [req.auth.orgId, body.deviceId, body.name, secret],
      )
    )[0];
    await log(req, 'ops.gate.device_upsert', 'gate_device', row.id, { deviceId: body.deviceId });
    return { ok: true, ...row, secret, notice: 'secret 仅返回一次，用于闸机侧 HMAC-SHA256 签名' };
  });

  app.post('/api/public/gate/:deviceId', async (req) => {
    const { deviceId } = z.object({ deviceId: z.string() }).parse(req.params);
    const body = z
      .object({
        eventId: z.string().min(4).max(80),
        event: z.enum(['arrive', 'leave']),
        studentId: z.string().uuid().optional(),
        studentNo: z.string().max(30).optional(),
        scheduleId: z.string().uuid().optional(),
        occurredAt: z.string().optional(),
      })
      .parse(req.body ?? {});
    const device = (await query<any>(`select * from gate_device where device_id=$1 and status='active' limit 1`, [deviceId]))[0];
    if (!device) throw new ForbiddenError('PERM_DENIED', '闸机设备未注册或已停用');
    const signature = String(req.headers['x-gate-signature'] ?? '');
    const expected = gateSignature(device.secret, deviceId, body);
    if (!signature || !crypto.timingSafeEqual(Buffer.from(signature.padEnd(64).slice(0, 64)), Buffer.from(expected))) {
      throw new ForbiddenError('PERM_DENIED', '闸机签名校验失败');
    }
    const existed = (await query<any>(`select id, status from gate_event where device_id=$1 and event_id=$2`, [deviceId, body.eventId]))[0];
    if (existed) return { ok: true, status: 'duplicate', eventId: body.eventId, gateEventId: existed.id };

    const student = body.studentId
      ? (await query<any>(`select id, name, parent_user_id, class_group_id, org_id from student where org_id=$1 and id=$2`, [device.org_id, body.studentId]))[0]
      : body.studentNo
        ? (
            await query<any>(
              `select id, name, parent_user_id, class_group_id, org_id from student where org_id=$1 and (parent_phone=$2 or id::text=$2) limit 1`,
              [device.org_id, body.studentNo],
            )
          )[0]
        : null;
    const schedule = body.scheduleId
      ? (await query<any>(`select * from class_schedule where org_id=$1 and id=$2`, [device.org_id, body.scheduleId]))[0]
      : null;
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Shanghai' });
    let attendance = 'none';
    const result = await withTx(async (tx) => {
      const ev = (
        await tx.query<any>(
          `insert into gate_event (org_id, device_id, event_id, event, student_id, schedule_id, payload, status)
           values ($1,$2,$3,$4,$5,$6,$7,'accepted') returning id`,
          [device.org_id, deviceId, body.eventId, body.event, student?.id ?? null, schedule?.id ?? null, JSON.stringify(body)],
        )
      )[0];
      if (!student) return { gateEventId: ev.id, attendance };
      await tx.query(
        `insert into arrival_event (org_id, student_id, schedule_id, event, source) values ($1,$2,$3,$4,'gate')`,
        [device.org_id, student.id, schedule?.id ?? null, body.event],
      );
      if (body.event === 'arrive' && schedule) {
        const current = (await tx.query<any>(`select status from class_attendance where class_schedule_id=$1 and student_id=$2`, [schedule.id, student.id]))[0];
        if (current) attendance = current.status;
        else {
          await tx.query(
            `insert into class_attendance (org_id, campus_id, class_group_id, class_schedule_id, student_id, teacher_id, class_date, status, lesson_units, note, created_by)
             values ($1,$2,$3,$4,$5,$6,$7::date,'present',1,'闸机到校',$6)`,
            [device.org_id, schedule.campus_id, schedule.class_group_id, schedule.id, student.id, schedule.teacher_id, today],
          );
          attendance = 'present';
        }
      }
      if (student.parent_user_id) {
        await tx.query(
          `insert into notification (org_id, user_id, kind, title, body, payload, channel, dedupe_key)
           values ($1,$2,'arrival','闸机通行记录',$3,$4,'in_app',$5) on conflict do nothing`,
          [device.org_id, student.parent_user_id, `${student.name}${body.event === 'arrive' ? '已到校' : '已离校'}（闸机）`, JSON.stringify({ gateEventId: ev.id }), `gate:${body.eventId}`],
        );
      }
      return { gateEventId: ev.id, attendance };
    });
    return { ok: true, status: 'accepted', eventId: body.eventId, studentName: student?.name ?? null, ...result };
  });

  // ------------------------------------------------------------ 教材库存与采购
  app.get('/api/ops/textbooks', { preHandler: app.authenticate }, async (req) => {
    requirePermission(req.auth, 'course:read');
    const rows = await query<any>(`select * from textbook where org_id=$1 order by status, name`, [req.auth.orgId]);
    return {
      items: rows.map((t) => ({ ...t, unit_cost: Number(t.unit_cost), price: Number(t.price) })),
      boundary: '教材库存为本地台账；与出版社/供应商系统未对接（unconfigured）',
    };
  });

  app.post('/api/ops/textbooks', { preHandler: app.authenticate }, async (req) => {
    requirePermission(req.auth, 'course:create');
    const body = z
      .object({ name: z.string().min(1).max(60), sku: z.string().min(1).max(40), stock: z.number().int().min(0).default(0), unitCost: z.number().min(0).default(0), price: z.number().min(0).default(0) })
      .parse(req.body ?? {});
    const row = (
      await query<any>(
        `insert into textbook (org_id, name, sku, stock, unit_cost, price) values ($1,$2,$3,$4,$5,$6)
         on conflict (org_id, sku) do update set name=$2, updated_at=now() returning *`,
        [req.auth.orgId, body.name, body.sku, body.stock, body.unitCost, body.price],
      )
    )[0];
    await log(req, 'ops.textbook.upsert', 'textbook', row.id, { sku: body.sku, stock: body.stock });
    return { ok: true, ...row, unit_cost: Number(row.unit_cost), price: Number(row.price) };
  });

  app.post('/api/ops/textbooks/:id/purchase', { preHandler: app.authenticate }, async (req) => {
    requirePermission(req.auth, 'finance:create');
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const body = z.object({ qty: z.number().int().positive().max(10000), unitCost: z.number().min(0), supplier: z.string().max(60).optional() }).parse(req.body ?? {});
    const result = await withTx(async (tx) => {
      const book = (await tx.query<any>(`select * from textbook where org_id=$1 and id=$2 for update`, [req.auth.orgId, id]))[0];
      if (!book) throw new NotFoundError('教材不存在');
      const total = r2(body.qty * body.unitCost);
      await tx.query(`update textbook set stock=stock+$1, unit_cost=$2, updated_at=now() where id=$3`, [body.qty, body.unitCost, id]);
      const purchase = (
        await tx.query<any>(
          `insert into textbook_purchase (org_id, textbook_id, qty, unit_cost, total, supplier, created_by)
           values ($1,$2,$3,$4,$5,$6,$7) returning id, purchased_at`,
          [req.auth.orgId, id, body.qty, body.unitCost, total, body.supplier ?? null, req.auth.userId],
        )
      )[0];
      return { purchaseId: purchase.id, total, stock: Number(book.stock) + body.qty, textbookId: id };
    });
    await log(req, 'ops.textbook.purchase', 'textbook', id, result);
    return { ok: true, ...result };
  });

  app.get('/api/ops/textbook-purchases', { preHandler: app.authenticate }, async (req) => {
    requirePermission(req.auth, 'finance:read');
    const month = typeof (req.query as any)?.month === 'string' ? String((req.query as any).month) : new Date().toISOString().slice(0, 7);
    const rows = await query<any>(
      `select p.id, p.qty, p.unit_cost, p.total, p.supplier, p.purchased_at, t.name as textbook_name
       from textbook_purchase p join textbook t on t.id=p.textbook_id
       where p.org_id=$1 and to_char(p.purchased_at,'YYYY-MM')=$2 order by p.purchased_at desc`,
      [req.auth.orgId, month],
    );
    return {
      month,
      items: rows.map((r) => ({ ...r, unit_cost: Number(r.unit_cost), total: Number(r.total) })),
      total: r2(rows.reduce((n, r) => n + Number(r.total), 0)),
    };
  });

  // ------------------------------------------------------------ 积分体系
  app.get('/api/ops/points/:studentId', { preHandler: app.authenticate }, async (req) => {
    requirePermission(req.auth, 'student:read');
    const { studentId } = z.object({ studentId: z.string().uuid() }).parse(req.params);
    const student = (await query<any>(`select id, name from student where org_id=$1 and id=$2`, [req.auth.orgId, studentId]))[0];
    if (!student) throw new NotFoundError('学员不存在');
    const account = (await query<any>(`select balance from points_account where student_id=$1`, [studentId]))[0];
    const txns = await query<any>(
      `select id, direction, points, balance_after, reason, ref, created_at from points_txn where org_id=$1 and student_id=$2 order by created_at desc limit 50`,
      [req.auth.orgId, studentId],
    );
    return { studentId, studentName: student.name, balance: Number(account?.balance ?? 0), items: txns };
  });

  app.post('/api/ops/points/:studentId/adjust', { preHandler: app.authenticate }, async (req) => {
    requirePermission(req.auth, 'student:update');
    const { studentId } = z.object({ studentId: z.string().uuid() }).parse(req.params);
    const body = z
      .object({ direction: z.enum(['earn', 'redeem']), points: z.number().int().positive().max(100000), reason: z.string().min(2).max(60), ref: z.string().max(60).optional() })
      .parse(req.body ?? {});
    const result = await withTx(async (tx) => {
      const student = (await tx.query<any>(`select id, name from student where org_id=$1 and id=$2`, [req.auth.orgId, studentId]))[0];
      if (!student) throw new NotFoundError('学员不存在');
      await tx.query(`insert into points_account (student_id, org_id) values ($1,$2) on conflict (student_id) do nothing`, [studentId, req.auth.orgId]);
      const account = (await tx.query<any>(`select * from points_account where student_id=$1 for update`, [studentId]))[0];
      const delta = body.direction === 'earn' ? body.points : -body.points;
      const balance = Number(account.balance) + delta;
      if (balance < 0) throw new ConflictError('积分余额不足，无法兑换');
      await tx.query(`update points_account set balance=$1, updated_at=now() where student_id=$2`, [balance, studentId]);
      const txn = (
        await tx.query<any>(
          `insert into points_txn (org_id, student_id, direction, points, balance_after, reason, ref, created_by)
           values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
          [req.auth.orgId, studentId, body.direction, body.points, balance, body.reason, body.ref ?? null, req.auth.userId],
        )
      )[0];
      return { txnId: txn.id, balance, studentName: student.name };
    });
    await recordChange({ auth: req.auth, entityType: 'points_account', entityId: studentId, action: body.direction, after: result });
    await log(req, 'ops.points.adjust', 'points_account', studentId, { ...result, direction: body.direction, points: body.points });
    return { ok: true, ...result };
  });

  app.get('/api/parent/points', { preHandler: app.authenticate }, async (req) => {
    const qs = z.object({ studentId: z.string().uuid().optional() }).parse(req.query ?? {});
    const students = await query<any>(
      `select id, name from student where org_id=$1 and parent_user_id=$2 ${qs.studentId ? 'and id=$3' : ''} order by created_at`,
      qs.studentId ? [req.auth.orgId, req.auth.userId, qs.studentId] : [req.auth.orgId, req.auth.userId],
    );
    if (!students.length) throw new NotFoundError('没有可查看的孩子');
    const ids = students.map((s) => s.id);
    const accounts = await query<any>(
      `select student_id, balance from points_account where student_id = any($1::uuid[])`,
      [`{${ids.join(',')}}`],
    );
    const txns = await query<any>(
      `select student_id, direction, points, balance_after, reason, created_at from points_txn
       where student_id = any($1::uuid[]) order by created_at desc limit 50`,
      [`{${ids.join(',')}}`],
    );
    const map = new Map(students.map((s) => [s.id, { studentId: s.id, studentName: s.name, balance: 0 }]));
    for (const a of accounts) {
      const item = map.get(a.student_id);
      if (item) item.balance = Number(a.balance);
    }
    return {
      items: [...map.values()],
      transactions: txns.map((t) => ({ ...t, studentName: map.get(t.student_id)?.studentName })),
      boundary: '积分为机构自建体系，暂不支持跨机构/第三方兑换',
    };
  });

  // ------------------------------------------------------------ 商城 / 选课 / 选座
  app.get('/api/ops/shop/items', { preHandler: app.authenticate }, async (req) => {
    requirePermission(req.auth, 'course:read');
    const rows = await query<any>(`select * from shop_item where org_id=$1 order by status, name`, [req.auth.orgId]);
    return {
      items: rows.map((r) => ({ ...r, price: Number(r.price) })),
      boundary: '支付通道未接入（sandbox）：下单支付仅记账，不产生真实扣款',
    };
  });

  app.post('/api/ops/shop/items', { preHandler: app.authenticate }, async (req) => {
    requirePermission(req.auth, 'course:create');
    const body = z
      .object({ name: z.string().min(1).max(60), kind: z.enum(['course', 'goods', 'ticket']).default('goods'), price: z.number().min(0), stock: z.number().int().min(0).default(0), description: z.string().max(300).optional() })
      .parse(req.body ?? {});
    const row = (
      await query<any>(
        `insert into shop_item (org_id, name, kind, price, stock, description) values ($1,$2,$3,$4,$5,$6) returning *`,
        [req.auth.orgId, body.name, body.kind, body.price, body.stock, body.description ?? null],
      )
    )[0];
    await log(req, 'ops.shop.item_create', 'shop_item', row.id, { name: body.name, kind: body.kind });
    return { ok: true, ...row, price: Number(row.price) };
  });

  app.get('/api/ops/shop/sessions', { preHandler: app.authenticate }, async (req) => {
    requirePermission(req.auth, 'course:read');
    const rows = await query<any>(
      `select s.*,
              (select count(*)::int from shop_order o where o.seat_session_id=s.id and o.status in ('paid','verified')) as taken
       from shop_session s where s.org_id=$1 order by s.start_at desc limit 50`,
      [req.auth.orgId],
    );
    return { items: rows };
  });

  app.post('/api/ops/shop/sessions', { preHandler: app.authenticate }, async (req) => {
    requirePermission(req.auth, 'course:create');
    const body = z
      .object({ title: z.string().min(2).max(60), startAt: z.string().datetime({ offset: true }), endAt: z.string().datetime({ offset: true }).optional(), room: z.string().max(30).optional(), capacity: z.number().int().positive().max(500).default(20) })
      .parse(req.body ?? {});
    const row = (
      await query<any>(
        `insert into shop_session (org_id, title, start_at, end_at, room, capacity) values ($1,$2,$3,$4,$5,$6) returning *`,
        [req.auth.orgId, body.title, body.startAt, body.endAt ?? null, body.room ?? null, body.capacity],
      )
    )[0];
    await log(req, 'ops.shop.session_create', 'shop_session', row.id, { title: body.title, capacity: body.capacity });
    return { ok: true, ...row };
  });

  app.get('/api/ops/shop/sessions/:id/seats', { preHandler: app.authenticate }, async (req) => {
    requirePermission(req.auth, 'course:read');
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const session = (await query<any>(`select * from shop_session where org_id=$1 and id=$2`, [req.auth.orgId, id]))[0];
    if (!session) throw new NotFoundError('场次不存在');
    const taken = await query<any>(
      `select o.seat_no, s.name as student_name from shop_order o join student s on s.id=o.student_id
       where o.org_id=$1 and o.seat_session_id=$2 and o.status in ('paid','verified') and o.seat_no is not null`,
      [req.auth.orgId, id],
    );
    return { sessionId: id, capacity: session.capacity, taken, available: session.capacity - taken.length };
  });

  app.get('/api/ops/shop/orders', { preHandler: app.authenticate }, async (req) => {
    requirePermission(req.auth, 'finance:read');
    const rows = await query<any>(
      `select o.*, i.name as item_name, s.name as student_name, ss.title as session_title
       from shop_order o join shop_item i on i.id=o.item_id join student s on s.id=o.student_id
       left join shop_session ss on ss.id=o.seat_session_id
       where o.org_id=$1 order by o.created_at desc limit 100`,
      [req.auth.orgId],
    );
    return { items: rows.map((o) => ({ ...o, amount: Number(o.amount) })) };
  });

  app.post('/api/ops/shop/orders', { preHandler: app.authenticate }, async (req) => {
    requirePermission(req.auth, 'finance:create');
    const body = z
      .object({ studentId: z.string().uuid(), itemId: z.string().uuid(), qty: z.number().int().positive().max(20).default(1), seatSessionId: z.string().uuid().optional(), seatNo: z.number().int().positive().optional() })
      .parse(req.body ?? {});
    const student = (await query<any>(`select id from student where org_id=$1 and id=$2`, [req.auth.orgId, body.studentId]))[0];
    if (!student) throw new NotFoundError('学员不存在');
    const item = (await query<any>(`select * from shop_item where org_id=$1 and id=$2 and status='active'`, [req.auth.orgId, body.itemId]))[0];
    if (!item) throw new NotFoundError('商品不存在或已下架');
    if (item.kind === 'goods' && Number(item.stock) < body.qty) throw new ConflictError('库存不足');
    if (body.seatSessionId) {
      const session = (await query<any>(`select * from shop_session where org_id=$1 and id=$2 and status='open'`, [req.auth.orgId, body.seatSessionId]))[0];
      if (!session) throw new NotFoundError('选座场次不存在或已关闭');
      const taken = (await query<any>(`select count(*)::int as c from shop_order where seat_session_id=$1 and status in ('paid','verified')`, [body.seatSessionId]))[0].c;
      if (Number(taken) >= Number(session.capacity)) throw new ConflictError('该场次座位已满');
      if (body.seatNo && Number(body.seatNo) > Number(session.capacity)) throw new ConflictError('座位号超出场次容量');
      if (body.seatNo) {
        const occupied = (
          await query<any>(
            `select id from shop_order where org_id=$1 and seat_session_id=$2 and seat_no=$3 and status <> 'cancelled' limit 1`,
            [req.auth.orgId, body.seatSessionId, body.seatNo],
          )
        )[0];
        if (occupied) throw new ConflictError('该座位已被占用，请换一个座位');
      }
    }
    const amount = r2(Number(item.price) * body.qty);
    const row = (
      await query<any>(
        `insert into shop_order (org_id, student_id, item_id, qty, amount, seat_session_id, seat_no, created_by)
         values ($1,$2,$3,$4,$5,$6,$7,$8) returning *`,
        [req.auth.orgId, body.studentId, body.itemId, body.qty, amount, body.seatSessionId ?? null, body.seatNo ?? null, req.auth.userId],
      )
    )[0];
    await log(req, 'ops.shop.order_create', 'shop_order', row.id, { amount, itemId: body.itemId, studentId: body.studentId });
    return { ok: true, ...row, amount: Number(row.amount), channel: 'sandbox', boundary: '支付通道未接入，订单待支付状态为本地记账' };
  });

  app.post('/api/ops/shop/orders/:id/pay', { preHandler: app.authenticate }, async (req) => {
    requirePermission(req.auth, 'finance:create');
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const order = (await query<any>(`select * from shop_order where org_id=$1 and id=$2`, [req.auth.orgId, id]))[0];
    if (!order) throw new NotFoundError('订单不存在');
    if (order.status === 'paid' || order.status === 'verified') return { ok: true, id, status: order.status, replayed: true };
    if (order.status === 'cancelled') throw new ConflictError('订单已取消，不能支付');
    const item = (await query<any>(`select * from shop_item where id=$1`, [order.item_id]))[0];
    if (item.kind === 'goods' && Number(item.stock) < Number(order.qty)) throw new ConflictError('库存不足，支付失败');
    const result = await withTx(async (tx) => {
      if (item.kind === 'goods') {
        await tx.query(`update shop_item set stock=stock-$1 where id=$2 and stock >= $1`, [order.qty, item.id]);
      }
      const updated = (
        await tx.query<any>(
          `update shop_order set status='paid', channel='sandbox', paid_at=now() where id=$1 and org_id=$2 returning *`,
          [id, req.auth.orgId],
        )
      )[0];
      return { status: updated.status, amount: Number(updated.amount), seatSessionId: updated.seat_session_id, seatNo: updated.seat_no };
    });
    await log(req, 'ops.shop.order_pay', 'shop_order', id, { ...result, channel: 'sandbox' });
    return { ok: true, id, ...result, channel: 'sandbox', boundary: '支付通道未接入（sandbox）：订单标记已支付但未产生真实扣款' };
  });

  app.post('/api/ops/shop/orders/:id/verify', { preHandler: app.authenticate }, async (req) => {
    requirePermission(req.auth, 'finance:create');
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const order = (await query<any>(`select * from shop_order where org_id=$1 and id=$2`, [req.auth.orgId, id]))[0];
    if (!order) throw new NotFoundError('订单不存在');
    if (order.status === 'verified') return { ok: true, id, status: 'verified', replayed: true };
    if (order.status !== 'paid') throw new ConflictError('只有已支付订单可以核销');
    await query(`update shop_order set status='verified', verified_at=now() where id=$1 and org_id=$2`, [id, req.auth.orgId]);
    await log(req, 'ops.shop.order_verify', 'shop_order', id, { amount: Number(order.amount) });
    return { ok: true, id, status: 'verified', verifiedAt: new Date().toISOString() };
  });

  app.post('/api/ops/shop/orders/:id/cancel', { preHandler: app.authenticate }, async (req) => {
    requirePermission(req.auth, 'finance:create');
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const order = (await query<any>(`select * from shop_order where org_id=$1 and id=$2`, [req.auth.orgId, id]))[0];
    if (!order) throw new NotFoundError('订单不存在');
    if (order.status === 'cancelled') return { ok: true, id, status: 'cancelled', replayed: true };
    if (order.status === 'verified') throw new ConflictError('已核销订单不能取消');
    const item = (await query<any>(`select * from shop_item where id=$1`, [order.item_id]))[0];
    const result = await withTx(async (tx) => {
      if (order.status === 'paid') {
        if (item.kind === 'goods') {
          await tx.query(`update shop_item set stock=stock+$1 where id=$2`, [order.qty, item.id]);
        }
      }
      await tx.query(`update shop_order set status='cancelled', refunded=$1 where id=$2 and org_id=$3`, [order.status === 'paid', id, req.auth.orgId]);
      return { refunded: order.status === 'paid', amount: Number(order.amount) };
    });
    await log(req, 'ops.shop.order_cancel', 'shop_order', id, result);
    return {
      ok: true,
      id,
      status: 'cancelled',
      ...result,
      boundary: result.refunded ? 'sandbox 支付无真实资金，取消即释放库存/座位，不走资金退款通道' : '未支付订单直接取消',
    };
  });

  // ------------------------------------------------------------ 加权成绩单
  app.get('/api/ops/students/:id/report-card', { preHandler: app.authenticate }, async (req) => {
    requirePermission(req.auth, 'student:read');
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const data = await buildReportCard(req.auth.orgId, id);
    if (!data) throw new NotFoundError('学员不存在');
    return data;
  });

  app.get('/api/parent/report-card', { preHandler: app.authenticate }, async (req) => {
    const qs = z.object({ studentId: z.string().uuid().optional() }).parse(req.query ?? {});
    const student = (
      await query<any>(
        `select id from student where org_id=$1 and parent_user_id=$2 ${qs.studentId ? 'and id=$3' : ''} order by created_at limit 1`,
        qs.studentId ? [req.auth.orgId, req.auth.userId, qs.studentId] : [req.auth.orgId, req.auth.userId],
      )
    )[0];
    if (!student) throw new ForbiddenError('SCOPE_DENIED', '只能查看本人孩子的成绩单');
    const data = await buildReportCard(req.auth.orgId, student.id);
    if (!data) throw new NotFoundError('学员不存在');
    return data;
  });
}

/** 加权成绩单：作业 30% + 测评 50% + 出勤 20%（规则计算，非 AI） */
export async function buildReportCard(orgId: string, studentId: string) {
  const student = (await query<any>(`select id, name, class_group_id from student where org_id=$1 and id=$2`, [orgId, studentId]))[0];
  if (!student) return null;
  const homework = (
    await query<any>(
      `select coalesce(avg(score),0)::numeric as avg, count(*)::int as c
       from homework_submission where org_id=$1 and student_id=$2 and status='graded' and score is not null`,
      [orgId, studentId],
    )
  )[0];
  const assessment = (
    await query<any>(
      `select coalesce(avg(score / nullif(full_score,0) * 100),0)::numeric as avg, count(*)::int as c
       from assessment where org_id=$1 and student_id=$2`,
      [orgId, studentId],
    )
  )[0];
  const attendance = (
    await query<any>(
      `select count(*) filter (where status='present')::int as present, count(*)::int as total
       from class_attendance where org_id=$1 and student_id=$2`,
      [orgId, studentId],
    )
  )[0];
  const attendanceRate = Number(attendance.total) > 0 ? (Number(attendance.present) / Number(attendance.total)) * 100 : 0;
  const weights = { homework: 0.3, assessment: 0.5, attendance: 0.2 };
  const hw = Number(homework.avg);
  const as = Number(assessment.avg);
  const total = r2(hw * weights.homework + as * weights.assessment + attendanceRate * weights.attendance);
  return {
    studentId,
    studentName: student.name,
    components: {
      homework: { score: r2(hw), count: Number(homework.c), weight: weights.homework },
      assessment: { score: r2(as), count: Number(assessment.c), weight: weights.assessment },
      attendance: { score: r2(attendanceRate), present: Number(attendance.present), total: Number(attendance.total), weight: weights.attendance },
    },
    weightedTotal: total,
    grade: total >= 90 ? 'A' : total >= 80 ? 'B' : total >= 70 ? 'C' : total >= 60 ? 'D' : 'E',
    method: '加权计算：作业 30% + 测评 50% + 出勤 20%（规则计算，可解释）',
    boundary: '成绩单为机构内数据加权；第三方学业测评/学情算法未接入（unconfigured）',
  };
}
