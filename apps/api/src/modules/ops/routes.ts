import crypto from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { query, withTx } from '../../db/client';
import type { AuthContext } from '../../shared/permissions';
import { ForbiddenError, NotFoundError, ConflictError, AppError } from '../../shared/errors';
import { Params, scopeFragment } from '../../shared/scope-sql';
import { maskPhone } from '../../shared/text';
import {
  auditRest,
  checkinToken,
  createLeadFromChannel,
  landingUrl,
  opsOverview,
  publicCampaign,
  qrSvg,
  recordChange,
  registerCampaign,
  requirePermission,
  undoChange,
  verifyApiKey,
  verifyCheckinToken,
  PUBLIC_BASE_URL,
} from './service';
import { registerExtendedOpsRoutes } from './extended';
import { registerClosureRoutes } from './closure';
import { registerB4Routes } from './b4';
import { registerB5Routes } from './b5';
import { registerB6Routes } from './b6';
import { registerB7Routes } from './b7';
import { EVENT_CATALOG, dispatchEvent, retryDelivery, retryDueDeliveries } from '../push/webhook';

function guard(auth: AuthContext, code: string) {
  requirePermission(auth, code);
}

async function log(
  req: FastifyRequest,
  action: string,
  resourceType: string,
  resourceId?: string | null,
  after?: Record<string, unknown> | null,
  before?: Record<string, unknown> | null,
) {
  await auditRest({
    auth: req.auth,
    requestId: String(req.id),
    action,
    resourceType,
    resourceId,
    after,
    before,
    ip: req.ip,
    userAgent: req.headers['user-agent'] ?? null,
  });
}

async function scopedStudent(auth: AuthContext, studentId: string) {
  const p = new Params();
  const rows = await query<any>(
    `select s.* from student s where ${scopeFragment('student', 's', auth, p)} and s.id = ${p.add(studentId)} limit 1`,
    p.values,
  );
  if (!rows[0]) throw new ForbiddenError('SCOPE_DENIED', '学员不在你的数据范围内');
  return rows[0];
}

function svgPage(title: string, body: string, width = 420, height = 640) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
<stop offset="0%" stop-color="#1d4ed8"/><stop offset="100%" stop-color="#0ea5e9"/></linearGradient></defs>
<rect width="100%" height="100%" fill="url(#g)"/>
<rect x="20" y="20" width="${width - 40}" height="${height - 40}" rx="20" fill="#ffffff" opacity="0.96"/>
<text x="40" y="64" font-size="22" font-weight="700" fill="#0f172a">${title}</text>
${body}
<text x="40" y="${height - 36}" font-size="11" fill="#94a3b8">启明教育 · 教育业务 Agent 生成</text>
</svg>`;
}

const CAMPAIGN_TEMPLATES: Record<string, { headline: string; bullets: string[]; days: number }> = {
  trial_class: { headline: '0 元试听，先体验再决定', bullets: ['小班教学', '课后学情反馈', '到店礼品'], days: 14 },
  group_buy: { headline: '3 人成团，立减 1000 元', bullets: ['团长额外赠课', '7 天内成团', '支持转赠'], days: 10 },
  limited_discount: { headline: '限时 8 折，仅剩 3 天', bullets: ['限额 30 名', '老生续费同享', '不满意可退'], days: 7 },
  referral: { headline: '老带新，双方各得 200 元课时', bullets: ['推荐即得', '报名后结算', '可叠加'], days: 30 },
};

export function registerOpsRoutes(app: FastifyInstance) {
  // /api/ops/* 是经营/教务接口：家长（scope=self）只能走 /api/parent/*
  app.addHook('onRequest', async (req) => {
    const url = req.raw.url ?? '';
    if (!url.startsWith('/api/ops/')) return;
    const raw = req.headers.authorization;
    if (!raw || !raw.startsWith('Bearer ')) return;
    let payload: { scope?: string } | null = null;
    try {
      payload = app.jwt.verify(raw.slice(7)) as { scope?: string };
    } catch {
      return; // 交给 authenticate 返回 401
    }
    if (payload?.scope === 'self') {
      throw new ForbiddenError('SCOPE_DENIED', '家长账号只能访问本人子女的家长端接口，经营数据接口已隔离');
    }
  });

  // ============================================================ 公开落地页
  app.get('/api/public/campaigns/:slug', async (req) => {
    const { slug } = z.object({ slug: z.string().min(1).max(80) }).parse(req.params);
    const row = await publicCampaign(slug);
    if (!row) throw new NotFoundError('活动不存在或已结束');
    return {
      id: row.id,
      name: row.name,
      slug: row.slug,
      headline: row.settings?.headline ?? '限时招生活动',
      bullets: row.settings?.bullets ?? [],
      price: Number(row.price ?? 0),
      originalPrice: Number(row.original_price ?? 0),
      quota: row.quota,
      joined: row.joined,
      startsAt: row.starts_at,
      endsAt: row.ends_at,
      courseName: row.course_name,
      campusName: row.campus_name,
      orgName: row.org_name,
      campaignType: row.campaign_type,
      settings: row.settings ?? {},
      shareUrl: landingUrl(row.slug),
    };
  });

  app.get('/api/public/campaigns/:slug/qr.svg', async (req, reply) => {
    const { slug } = z.object({ slug: z.string().min(1).max(80) }).parse(req.params);
    const row = await publicCampaign(slug);
    if (!row) throw new NotFoundError('活动不存在');
    const ref = typeof (req.query as any)?.ref === 'string' ? (req.query as any).ref : null;
    const svg = await qrSvg(landingUrl(row.slug, ref), 320);
    return reply.type('image/svg+xml').header('cache-control', 'public, max-age=300').send(svg);
  });

  app.post('/api/public/campaigns/:slug/register', async (req) => {
    const { slug } = z.object({ slug: z.string().min(1).max(80) }).parse(req.params);
    const body = z
      .object({
        name: z.string().min(1).max(30),
        phone: z.string().regex(/^1\d{10}$/, '请输入 11 位手机号'),
        grade: z.string().max(20).optional(),
        ref: z.string().max(30).optional(),
      })
      .parse(req.body ?? {});
    const res = await registerCampaign({
      slug,
      name: body.name,
      phone: body.phone,
      grade: body.grade ?? null,
      ref: body.ref ?? (typeof (req.query as any)?.ref === 'string' ? (req.query as any).ref : null),
      ip: req.ip,
    });
    if (!res.duplicate) {
      await dispatchEvent(res.orgId, 'lead.created', {
        source: 'campaign',
        leadId: res.leadId,
        campaignId: res.campaignId,
        referralCode: res.referralCode,
      }).catch(() => undefined);
    }
    return { ...res, public: true };
  });

  app.post('/api/public/channel/leads', async (req) => {
    const token = String(req.headers['x-channel-token'] ?? '');
    const body = z
      .object({
        externalId: z.string().min(1).max(80),
        name: z.string().min(1).max(30),
        phone: z.string().regex(/^1\d{10}$/),
        grade: z.string().max(20).optional(),
        channel: z.string().max(20).optional(),
        note: z.string().max(200).optional(),
      })
      .parse(req.body ?? {});
    if (!token) throw new ForbiddenError('PERM_DENIED', '缺少渠道令牌');
    const result = await createLeadFromChannel({ token, ...body });
    if (!result.duplicate) {
      await dispatchEvent(result.orgId, 'lead.created', {
        source: 'channel',
        leadId: result.leadId,
        channel: body.channel ?? 'channel',
        externalId: body.externalId,
      }).catch(() => undefined);
    }
    return result;
  });

  // Webhook 自检回执：订阅地址填 self://webhook-echo 时，投递会真实打到本端点并留下回执
  app.post('/api/public/webhook-echo', async (req) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const org = await query<any>(`select id from org order by created_at limit 1`);
    await query(
      `insert into webhook_echo_log (org_id, event, payload, signature) values ($1,$2,$3,$4)`,
      [
        org[0]?.id ?? null,
        String(body.event ?? 'unknown'),
        JSON.stringify(body),
        String(req.headers['x-va-signature'] ?? ''),
      ],
    );
    return { ok: true, received: true, event: body.event ?? null, at: new Date().toISOString() };
  });

  app.get('/api/public/checkin/:studentId', async (req) => {
    const { studentId } = z.object({ studentId: z.string().uuid() }).parse(req.params);
    const token = z.object({ token: z.string().min(8) }).parse(req.query).token;
    const student = await query<any>(`select id, org_id, name from student where id=$1 limit 1`, [studentId]);
    if (!student[0] || !verifyCheckinToken(student[0].org_id, studentId, token)) {
      throw new ForbiddenError('PERM_DENIED', '签到链接无效');
    }
    return { studentId, studentName: student[0].name, valid: true };
  });

  app.post('/api/public/checkin/:studentId', async (req) => {
    const { studentId } = z.object({ studentId: z.string().uuid() }).parse(req.params);
    const body = z
      .object({ token: z.string().min(8), event: z.enum(['arrive', 'leave']).default('arrive'), scheduleId: z.string().uuid().optional() })
      .parse(req.body ?? {});
    const student = await query<any>(`select id, org_id, name, parent_user_id, class_group_id from student where id=$1 limit 1`, [studentId]);
    if (!student[0] || !verifyCheckinToken(student[0].org_id, studentId, body.token)) {
      throw new ForbiddenError('PERM_DENIED', '签到链接无效');
    }
    const orgId = student[0].org_id;

    // 定位课次：显式传入，否则取本班当天最近一节课
    let schedule: any = null;
    if (body.scheduleId) {
      schedule = (await query<any>(`select * from class_schedule where org_id=$1 and id=$2`, [orgId, body.scheduleId]))[0] ?? null;
    } else if (student[0].class_group_id) {
      schedule = (
        await query<any>(
          `select * from class_schedule where org_id=$1 and class_group_id=$2 and status='scheduled'
             and (start_at at time zone 'Asia/Shanghai')::date=(now() at time zone 'Asia/Shanghai')::date
           order by abs(extract(epoch from (start_at-now()))) limit 1`,
          [orgId, student[0].class_group_id],
        )
      )[0] ?? null;
    }
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Shanghai' });

    // 幂等：同一学员/课次/事件/日期只记一次
    const existed = (
      await query<any>(
        `select id from arrival_event where org_id=$1 and student_id=$2 and event=$3
           and coalesce(schedule_id,'00000000-0000-0000-0000-000000000000')=coalesce($4::uuid,'00000000-0000-0000-0000-000000000000')
           and (occurred_at at time zone 'Asia/Shanghai')::date=$5::date limit 1`,
        [orgId, studentId, body.event, schedule?.id ?? null, today],
      )
    )[0];
    if (existed) {
      return { ok: true, eventId: existed.id, event: body.event, studentName: student[0].name, replayed: true, attendance: 'unchanged' };
    }
    const event = await query<{ id: string }>(
      `insert into arrival_event (org_id, student_id, schedule_id, event, source) values ($1,$2,$3,$4,'qr') returning id`,
      [orgId, studentId, schedule?.id ?? null, body.event],
    );

    let attendance = 'none';
    let lessonDeducted = 0;
    let anomaly: string | null = schedule ? null : 'NO_SCHEDULE';
    if (body.event === 'arrive' && schedule) {
      const current = (
        await query<any>(`select * from class_attendance where class_schedule_id=$1 and student_id=$2`, [schedule.id, studentId])
      )[0];
      if (current && ['leave', 'absent'].includes(current.status)) {
        // 已有请假/缺勤记录不覆盖，交给老师处理，保留异常可追溯
        anomaly = current.status === 'leave' ? 'LEAVE_CONFLICT' : 'ABSENT_CONFLICT';
        attendance = current.status;
      } else if (current) {
        attendance = current.status;
      } else {
        const att = await query<any>(
          `insert into class_attendance (org_id, campus_id, class_group_id, class_schedule_id, student_id, teacher_id, class_date, status, lesson_units, note, created_by)
           values ($1,$2,$3,$4,$5,$6,$7::date,'present',1,'扫码签到',$6) returning *`,
          [orgId, schedule.campus_id, schedule.class_group_id, schedule.id, studentId, schedule.teacher_id, today],
        );
        attendance = 'present';
        const account = (
          await query<any>(
            `select * from student_course where org_id=$1 and student_id=$2 and status='active' and remaining_lessons > 0
               and (expires_at is null or expires_at >= current_date)
             order by expires_at asc nulls last limit 1`,
            [orgId, studentId],
          )
        )[0];
        if (account) {
          const consumed = (
            await query<any>(`select id from lesson_consumption where org_id=$1 and attendance_id=$2 and lessons > 0 limit 1`, [orgId, att[0].id])
          )[0];
          if (!consumed) {
            await query(
              `update student_course set used_lessons=used_lessons+1, remaining_lessons=greatest(0, remaining_lessons-1),
                 status=case when remaining_lessons-1 <= 0 then 'exhausted' else 'active' end, updated_at=now()
               where id=$1`,
              [account.id],
            );
            await query(
              `insert into lesson_consumption (org_id, student_id, student_course_id, attendance_id, schedule_id, lessons, type, note, created_by)
               values ($1,$2,$3,$4,$5,1,'normal','扫码签到扣减课时',$6)`,
              [orgId, studentId, account.id, att[0].id, schedule.id, schedule.teacher_id],
            );
            lessonDeducted = 1;
          }
        } else {
          const expired = (
            await query<any>(
              `select id from student_course where org_id=$1 and student_id=$2 and status='active'
                 and remaining_lessons > 0 and expires_at is not null and expires_at < current_date limit 1`,
              [orgId, studentId],
            )
          )[0];
          anomaly = expired ? 'LESSON_EXPIRED' : 'NO_LESSON';
        }
      }
    }

    if (student[0].parent_user_id) {
      await query(
        `insert into notification (org_id, user_id, kind, title, body, payload, channel, dedupe_key)
         values ($1,$2,'arrival',$3,$4,$5,'in_app',$6) on conflict do nothing`,
        [
          orgId,
          student[0].parent_user_id,
          body.event === 'arrive' ? '孩子已到校' : '孩子已离校',
          `${student[0].name} ${body.event === 'arrive' ? '已签到' : '已签退'}${anomaly ? `（${anomaly}）` : ''}`,
          JSON.stringify({ studentId, event: body.event, scheduleId: schedule?.id ?? null, anomaly }),
          `arrival:${event[0].id}`,
        ],
      );
      await query(
        `insert into wechat_notify_log (org_id, user_id, template, payload, status)
         values ($1,$2,$3,$4,'simulated')`,
        [orgId, student[0].parent_user_id, body.event === 'arrive' ? 'attendance_arrived' : 'attendance_left', JSON.stringify({ studentId, scheduleId: schedule?.id ?? null, source: 'qr' })],
      );
    }
    if (schedule?.teacher_id) {
      await query(
        `insert into notification (org_id, user_id, kind, title, body, payload, channel, dedupe_key)
         values ($1,$2,'arrival','签到提醒',$3,$4,'in_app',$5) on conflict do nothing`,
        [
          orgId,
          schedule.teacher_id,
          `${student[0].name}已签到${lessonDeducted ? '并扣减 1 课时' : ''}`,
          JSON.stringify({ studentId, scheduleId: schedule.id, anomaly }),
          `arrival-teacher:${event[0].id}`,
        ],
      );
    }
    return { ok: true, eventId: event[0].id, event: body.event, studentName: student[0].name, attendance, lessonDeducted, anomaly, replayed: false };
  });

  // ============================================================ 开放 API
  const openAuth = async (req: FastifyRequest) => {
    const raw = String(req.headers['x-api-key'] ?? '');
    if (!raw) throw new ForbiddenError('PERM_DENIED', '缺少 X-API-Key');
    const key = await verifyApiKey(raw);
    (req as any).apiKey = key;
    return key;
  };
  const needScope = (key: any, scope: string) => {
    if (!Array.isArray(key.scopes) || !key.scopes.includes(scope)) {
      throw new ForbiddenError('PERM_DENIED', `API Key 缺少 ${scope} 权限`);
    }
  };

  app.get('/open/v1/leads', async (req) => {
    const key = await openAuth(req);
    needScope(key, 'lead:read');
    const limit = Math.min(100, Number((req.query as any)?.limit ?? 20));
    const rows = await query<any>(
      `select id, student_name, parent_phone, grade, status, channel, created_at
       from lead where org_id=$1 and merged_into is null order by created_at desc limit $2`,
      [key.org_id, limit],
    );
    return { data: rows.map((r) => ({ ...r, parent_phone: maskPhone(r.parent_phone) })), total: rows.length };
  });

  app.post('/open/v1/leads', async (req) => {
    const key = await openAuth(req);
    needScope(key, 'lead:write');
    const body = z
      .object({
        name: z.string().min(1),
        phone: z.string().regex(/^1\d{10}$/),
        grade: z.string().optional(),
        channel: z.string().optional(),
      })
      .parse(req.body ?? {});
    const lead = await query<{ id: string }>(
      `insert into lead (org_id, campus_id, student_name, parent_phone, grade, source, status,
         intention_level, score, channel, next_action, tags, created_by)
       values ($1,(select id from campus where org_id=$1 order by created_at limit 1),$2,$3,$4,
         'campaign','new','medium',55,$5,'开放 API 创建',$6,null)
       returning id`,
      [key.org_id, body.name, body.phone, body.grade ?? null, body.channel ?? 'open_api', '{开放API}'],
    );
    await query(
      `insert into audit_log (org_id, actor_role, request_id, action, resource_type, resource_id, decision, reason, after)
       values ($1,'api',$2,'open.lead.create','lead',$3,'allow','api_key',$4)`,
      [key.org_id, `open_${req.id}`, lead[0].id, JSON.stringify({ name: body.name })],
    );
    return { data: { id: lead[0].id, name: body.name, phone: maskPhone(body.phone), status: 'new' } };
  });

  app.get('/open/v1/students', async (req) => {
    const key = await openAuth(req);
    needScope(key, 'student:read');
    const rows = await query<any>(
      `select s.id, s.name, s.status, c.name as class_name, s.balance
       from student s left join class_group c on c.id=s.class_group_id
       where s.org_id=$1 order by s.created_at desc limit 100`,
      [key.org_id],
    );
    return { data: rows, total: rows.length };
  });

  app.get('/open/v1/schedules', async (req) => {
    const key = await openAuth(req);
    needScope(key, 'schedule:read');
    const rows = await query<any>(
      `select s.id, s.start_at, s.end_at, s.room, cg.name as class_name, co.name as course_name
       from class_schedule s join class_group cg on cg.id=s.class_group_id join course co on co.id=s.course_id
       where s.org_id=$1 order by s.start_at limit 100`,
      [key.org_id],
    );
    return { data: rows, total: rows.length };
  });

  app.get('/open/v1/orders', async (req) => {
    const key = await openAuth(req);
    needScope(key, 'order:read');
    const limit = Math.min(100, Number((req.query as any)?.limit ?? 20));
    const rows = await query<any>(
      `select o.id, o.title, o.amount, o.discount_amount, o.final_amount, o.paid_amount, o.status,
              o.created_at, s.name as student_name
       from enrollment_order o join student s on s.id=o.student_id
       where o.org_id=$1 order by o.created_at desc limit $2`,
      [key.org_id, limit],
    );
    return { data: rows, total: rows.length };
  });

  app.post('/open/v1/orders', async (req) => {
    const key = await openAuth(req);
    needScope(key, 'order:write');
    const body = z
      .object({
        studentId: z.string().uuid(),
        title: z.string().min(2).max(60),
        amount: z.coerce.number().positive(),
        discountAmount: z.coerce.number().min(0).default(0),
        courseId: z.string().uuid().optional(),
        dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      })
      .parse(req.body ?? {});
    const students = await query<any>(`select id, name from student where org_id=$1 and id=$2`, [key.org_id, body.studentId]);
    if (!students[0]) throw new NotFoundError('学员不存在');
    const finalAmount = Math.max(0, Number(body.amount) - Number(body.discountAmount));
    const result = await withTx(async (tx) => {
      const bill = await tx.query<{ id: string }>(
        `insert into finance_bill (org_id, student_id, title, amount_due, status, due_date)
         values ($1,$2,$3,$4,'unpaid',coalesce($5::date,current_date+7)) returning id`,
        [key.org_id, body.studentId, body.title, finalAmount, body.dueDate ?? null],
      );
      const order = await tx.query<{ id: string }>(
        `insert into enrollment_order (org_id, student_id, course_id, title, amount, discount_amount,
           final_amount, paid_amount, status, bill_id)
         values ($1,$2,$3,$4,$5,$6,$7,0,'pending',$8) returning id`,
        [key.org_id, body.studentId, body.courseId ?? null, body.title, body.amount, body.discountAmount, finalAmount, bill[0].id],
      );
      await tx.query(
        `insert into audit_log (org_id, actor_role, request_id, action, resource_type, resource_id, decision, reason, after)
         values ($1,'api',$2,'open.order.create','finance',$3,'allow','api_key',$4)`,
        [key.org_id, `open_${req.id}`, order[0].id, JSON.stringify({ amount: body.amount, finalAmount })],
      );
      return { orderId: order[0].id, billId: bill[0].id };
    });
    return { data: { ...result, studentName: students[0].name, finalAmount, status: 'pending' } };
  });

  app.get('/open/v1/lessons', async (req) => {
    const key = await openAuth(req);
    needScope(key, 'lesson:read');
    const studentId = (req.query as any)?.studentId as string | undefined;
    const rows = await query<any>(
      `select sc.id, sc.student_id, sc.course_id, s.name as student_name, co.name as course_name, sc.total_lessons,
              sc.used_lessons, sc.remaining_lessons, sc.status
       from student_course sc join student s on s.id=sc.student_id join course co on co.id=sc.course_id
       where sc.org_id=$1 and ($2::uuid is null or sc.student_id=$2)
       order by sc.created_at desc limit 100`,
      [key.org_id, studentId ?? null],
    );
    return { data: rows, total: rows.length };
  });

  app.post('/open/v1/lessons/consume', async (req) => {
    const key = await openAuth(req);
    needScope(key, 'lesson:write');
    const body = z
      .object({
        studentId: z.string().uuid(),
        courseId: z.string().uuid(),
        lessons: z.coerce.number().min(0.5).max(4),
        note: z.string().max(120).optional(),
      })
      .parse(req.body ?? {});
    const result = await withTx(async (tx) => {
      const rows = await tx.query<any>(
        `select * from student_course where org_id=$1 and student_id=$2 and course_id=$3 and status='active' limit 1`,
        [key.org_id, body.studentId, body.courseId],
      );
      const course = rows[0];
      if (!course) throw new NotFoundError('学员课时账户不存在');
      if (Number(course.remaining_lessons) < body.lessons) throw new ConflictError('剩余课时不足，不能扣减');
      await tx.query(
        `update student_course set used_lessons=used_lessons+$1, remaining_lessons=remaining_lessons-$1,
           updated_at=now() where id=$2`,
        [body.lessons, course.id],
      );
      const log = await tx.query<{ id: string }>(
        `insert into lesson_consumption (org_id, student_id, student_course_id, lessons, type, note)
         values ($1,$2,$3,$4,'normal',$5) returning id`,
        [key.org_id, body.studentId, course.id, body.lessons, body.note ?? '开放 API 扣课'],
      );
      await tx.query(
        `insert into audit_log (org_id, actor_role, request_id, action, resource_type, resource_id, decision, reason, after)
         values ($1,'api',$2,'open.lesson.consume','lesson',$3,'allow','api_key',$4)`,
        [key.org_id, `open_${req.id}`, log[0].id, JSON.stringify({ lessons: body.lessons, studentId: body.studentId })],
      );
      return { consumptionId: log[0].id, remaining: Number(course.remaining_lessons) - body.lessons };
    });
    return { data: result };
  });

  app.post('/open/v1/sandbox/echo', async (req) => {
    const key = await openAuth(req);
    return {
      ok: true,
      key: { name: key.name, prefix: key.key_prefix, scopes: key.scopes, rateLimit: key.rate_limit },
      received: req.body ?? {},
      at: new Date().toISOString(),
      note: '沙箱仅回显请求，不写业务表；生产调用请使用 /open/v1/* 正式端点',
    };
  });

  app.get('/open/docs', async (_req, reply) => {
    const base = PUBLIC_BASE_URL;
    const sample = `curl -s ${base}/open/v1/leads -H "X-API-Key: YOUR_API_KEY"`;
    const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>启明教育开放平台文档</title>
<style>body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Helvetica Neue",Arial,"PingFang SC","Microsoft YaHei",sans-serif;background:#f8fafc;color:#0f172a;margin:0}
.wrap{max-width:960px;margin:0 auto;padding:32px 20px 80px}h1{font-size:24px;margin:0 0 6px}h2{font-size:17px;margin:28px 0 10px}
p,li{font-size:13.5px;line-height:1.75;color:#334155}code,pre{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
pre{background:#0f172a;color:#e2e8f0;padding:14px 16px;border-radius:12px;overflow:auto;font-size:12px;line-height:1.7}
table{width:100%;min-width:640px;border-collapse:collapse;background:#fff}
.table-wrap{overflow-x:auto;border:1px solid #e2e8f0;border-radius:12px;background:#fff}
th,td{text-align:left;font-size:12.5px;padding:9px 12px;border-bottom:1px solid #f1f5f9}th{background:#f8fafc;color:#64748b;font-weight:600}
.tag{display:inline-block;background:#eff6ff;color:#1d4ed8;border-radius:999px;padding:1px 8px;font-size:11px;margin-right:4px}
.note{background:#fffbeb;border:1px solid #fde68a;border-radius:12px;padding:12px 14px;font-size:12.5px;color:#92400e}
.grid{display:grid;gap:10px;grid-template-columns:repeat(auto-fit,minmax(220px,1fr))}
.card{background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:12px 14px}.card b{font-size:13px}
</style></head><body><div class="wrap">
<h1>启明教育 · 开放平台 API 文档</h1>
<p>版本 1.1.0 · 基础地址 <code>${base}</code> · <a href="/api/openapi.json">OpenAPI JSON</a> · <a href="/open/sandbox">沙箱说明</a></p>
<div class="note">鉴权：所有 <code>/open/v1/*</code> 请求需带 <code>X-API-Key</code>。Key 在「经营中心 → 平台与开放 → API Key」创建，仅显示一次；可停用、可配 scopes 与速率上限。第三方渠道线索同步使用独立 <code>x-channel-token</code>。演示环境不会把任何 API Key 下发到浏览器，平台面板的「服务端沙箱自检」由服务端完成鉴权。</div>
<h2>1. 能力矩阵</h2>
<div class="table-wrap"><table><thead><tr><th>端点</th><th>方法</th><th>Scope</th><th>说明</th></tr></thead><tbody>
<tr><td><code>/open/v1/leads</code></td><td>GET</td><td>lead:read</td><td>读取线索（手机号脱敏）</td></tr>
<tr><td><code>/open/v1/leads</code></td><td>POST</td><td>lead:write</td><td>创建线索，写审计</td></tr>
<tr><td><code>/open/v1/students</code></td><td>GET</td><td>student:read</td><td>读取学员与班级余额</td></tr>
<tr><td><code>/open/v1/schedules</code></td><td>GET</td><td>schedule:read</td><td>读取排课</td></tr>
<tr><td><code>/open/v1/orders</code></td><td>GET / POST</td><td>order:read / order:write</td><td>报名订单读写，创建时同时生成应收账单</td></tr>
<tr><td><code>/open/v1/lessons</code></td><td>GET</td><td>lesson:read</td><td>查询课时账户</td></tr>
<tr><td><code>/open/v1/lessons/consume</code></td><td>POST</td><td>lesson:write</td><td>扣减课时并写课消流水</td></tr>
<tr><td><code>/open/v1/sandbox/echo</code></td><td>POST</td><td>任意有效 Key</td><td>沙箱回显，不写业务表</td></tr>
<tr><td><code>/api/public/channel/leads</code></td><td>POST</td><td>x-channel-token</td><td>第三方渠道线索同步，同手机号自动归并</td></tr>
</tbody></table></div>
<h2>2. 快速开始</h2>
<pre>${sample}

curl -s -X POST ${base}/open/v1/orders \\
  -H "X-API-Key: &lt;your-key&gt;" -H "content-type: application/json" \\
  -d '{"studentId":"&lt;uuid&gt;","title":"秋季数学续费","amount":4800,"discountAmount":0}'

curl -s -X POST ${base}/open/v1/lessons/consume \\
  -H "X-API-Key: &lt;your-key&gt;" -H "content-type: application/json" \\
  -d '{"studentId":"&lt;uuid&gt;","courseId":"&lt;uuid&gt;","lessons":1}'</pre>
<h2>3. Webhook 订阅</h2>
<p>在「平台与开放 → Webhook 订阅」创建订阅，选择事件并设置 secret。我们会对请求体做 HMAC-SHA256，放入 <code>x-va-signature: sha256=...</code>；同时带 <code>x-va-event</code> 与 <code>x-va-delivery</code>。失败自动记录 <code>webhook_delivery</code>，5 分钟后重试，最多 5 次，可在面板手动重试。</p>
<p>订阅地址填写 <code>self://webhook-echo</code> 可指向内置回执端点，用于联调与验收（会真实发起 HTTP 投递）。</p>
<pre>事件：${EVENT_CATALOG.map((e) => e.event).join('、')}</pre>
<h2>4. 第三方集成</h2>
<div class="grid">
<div class="card"><b>抖音渠道</b><p>渠道线索同步 + webhookToken 鉴权，已接入沙箱。</p></div>
<div class="card"><b>ClassIn 教学平台</b><p>沙箱模式：生成学员/排课同步载荷并留痕；真实下发需机构 ClassIn 账号与 API 凭证。</p></div>
<div class="card"><b>企业微信自建应用</b><p>支持 CorpID/AgentId/Secret 配置与 OAuth 免登；真实授权需企业微信管理员资质。</p></div>
<div class="card"><b>微信小程序</b><p>提供 <a href="/mp">/mp 小程序演示容器</a> 与订阅消息模拟日志；真实下发需企业主体 AppID 与模板审核。</p></div>
</div>
<h2>5. 错误码</h2>
<p><code>PERM_DENIED</code> Key/scopes 不满足 · <code>VALIDATION_FAILED</code> 参数不合法 · <code>NOT_FOUND</code> 对象不存在 · <code>CONFLICT</code> 状态冲突（如课时不足）。响应体统一为 <code>{ error: { code, message, requestId } }</code>。</p>
</div></body></html>`;
    return reply.type('text/html; charset=utf-8').send(html);
  });

  app.get('/open/sandbox', async (_req, reply) => {
    const base = PUBLIC_BASE_URL;
    return reply.type('text/html; charset=utf-8').send(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/><title>开放平台沙箱</title>
<style>body{font-family:-apple-system,"PingFang SC",sans-serif;background:#f8fafc;color:#0f172a;margin:0}.wrap{max-width:760px;margin:0 auto;padding:32px 20px}
pre{background:#0f172a;color:#e2e8f0;padding:14px;border-radius:12px;font-size:12px;line-height:1.7;overflow:auto}.note{background:#eff6ff;border:1px solid #bfdbfe;border-radius:12px;padding:12px;color:#1e40af;font-size:13px}</style>
</head><body><div class="wrap"><h1>开放平台沙箱</h1>
<div class="note">沙箱只回显请求并校验 Key/scopes，不写任何业务表。正式写入请调用 /open/v1/orders、/open/v1/lessons/consume。示例中的 Key 请替换为你自己创建的 Key；演示环境不会在页面暴露内置 Key。</div>
<pre>curl -s -X POST ${base}/open/v1/sandbox/echo \\
  -H "X-API-Key: YOUR_API_KEY" \\
  -H "content-type: application/json" \\
  -d '{"hello":"sandbox"}'</pre>
<p>返回示例：<code>{"ok":true,"key":{"scopes":["lead:read",...]},"received":{"hello":"sandbox"}}</code></p>
<p><a href="/open/docs">← 返回完整文档</a></p></div></body></html>`);
  });

  app.get('/api/openapi.json', async () => ({
    openapi: '3.0.0',
    info: { title: '启明教育开放 API', version: '1.1.0' },
    servers: [{ url: PUBLIC_BASE_URL }],
    security: [{ ApiKeyAuth: [] }],
    components: { securitySchemes: { ApiKeyAuth: { type: 'apiKey', in: 'header', name: 'X-API-Key' } } },
    paths: {
      '/open/v1/leads': { get: { summary: '读取线索' }, post: { summary: '创建线索' } },
      '/open/v1/students': { get: { summary: '读取学员' } },
      '/open/v1/schedules': { get: { summary: '读取排课' } },
      '/open/v1/orders': { get: { summary: '读取报名订单' }, post: { summary: '创建报名订单与应收账单' } },
      '/open/v1/lessons': { get: { summary: '读取课时账户' } },
      '/open/v1/lessons/consume': { post: { summary: '扣减课时并写课消流水' } },
      '/open/v1/sandbox/echo': { post: { summary: '沙箱回显（不写业务表）' } },
      '/api/public/channel/leads': { post: { summary: '第三方渠道线索同步（X-Channel-Token，同手机号归并）' } },
    },
    'x-webhooks': EVENT_CATALOG,
  }));

  // ============================================================ 经营看板
  app.get('/api/ops/overview', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'report:read');
    const qs = z
      .object({ month: z.string().regex(/^\d{4}-\d{2}$/).optional(), campusId: z.string().uuid().optional() })
      .parse(req.query ?? {});
    if (qs.campusId && req.auth.scope === 'campus' && !req.auth.campusIds.includes(qs.campusId)) {
      throw new ForbiddenError('SCOPE_DENIED', '该校区不在你的数据范围内');
    }
    return opsOverview(req.auth, qs.month, qs.campusId ?? null);
  });

  app.get('/api/ops/alerts', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'report:read');
    const ov = await opsOverview(req.auth);
    return {
      items: ov.alerts.filter((a) => a.count > 0),
      lowLessons: ov.lowLessons,
      expiringContracts: ov.expiringContracts,
      generatedAt: new Date().toISOString(),
    };
  });

  // ============================================================ 招生活动
  app.get('/api/ops/campaigns', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'lead:read');
    const rows = await query<any>(
      `select ca.*, co.name as course_name,
              (select count(*)::int from lead l where l.campaign_id=ca.id) as lead_count,
              (select count(*)::int from lead l where l.campaign_id=ca.id and l.status='converted') as converted_count
       from campaign ca left join course co on co.id=ca.course_id
       where ca.org_id=$1 order by ca.created_at desc`,
      [req.auth.orgId],
    );
    return {
      items: rows.map((r) => ({
        ...r,
        price: Number(r.price),
        original_price: Number(r.original_price ?? 0),
        landingUrl: landingUrl(r.slug),
        qrUrl: `${PUBLIC_BASE_URL}/api/public/campaigns/${r.slug}/qr.svg`,
      })),
    };
  });

  app.post('/api/ops/campaigns', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'lead:create');
    const body = z
      .object({
        name: z.string().min(2).max(40),
        templateKey: z.enum(['trial_class', 'group_buy', 'limited_discount', 'referral']).default('trial_class'),
        courseId: z.string().uuid().optional(),
        price: z.coerce.number().min(0).default(0),
        originalPrice: z.coerce.number().min(0).optional(),
        quota: z.coerce.number().int().min(1).max(500).default(30),
        days: z.coerce.number().int().min(1).max(90).default(14),
        slug: z
          .string()
          .regex(/^[a-z0-9-]{3,60}$/)
          .optional(),
        headline: z.string().max(80).optional(),
        campusId: z.string().uuid().optional(),
      })
      .parse(req.body ?? {});
    const tpl = CAMPAIGN_TEMPLATES[body.templateKey];
    const slug = body.slug ?? `camp-${crypto.randomBytes(4).toString('hex')}`;
    // 集团管理员没有 campusIds，必须落到一个真实校区，否则公开报名会因 campus_id 为空 500
    const campusId =
      body.campusId ??
      req.auth.campusIds[0] ??
      (await query<any>(`select id from campus where org_id=$1 order by created_at limit 1`, [req.auth.orgId]))[0]?.id ??
      null;
    if (!campusId) throw new ConflictError('机构下还没有校区，无法创建活动');
    const rows = await query<{ id: string; slug: string }>(
      `insert into campaign (org_id, campus_id, name, slug, template_key, campaign_type, course_id,
         price, original_price, quota, starts_at, ends_at, status, settings, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,current_date,current_date+($11::int),'active',$12,$13)
       returning id, slug`,
      [
        req.auth.orgId,
        body.campusId ?? req.auth.campusIds[0] ?? campusId,
        body.name,
        slug,
        body.templateKey,
        body.templateKey === 'group_buy' ? 'group_buy' : body.templateKey === 'limited_discount' ? 'limited' : 'template',
        body.courseId ?? null,
        body.price,
        body.originalPrice ?? null,
        body.quota,
        body.days,
        JSON.stringify({ headline: body.headline ?? tpl.headline, bullets: tpl.bullets }),
        req.auth.userId,
      ],
    );
    await log(req, 'ops.campaign.create', 'campaign', rows[0].id, { name: body.name, slug: rows[0].slug });
    return {
      id: rows[0].id,
      slug: rows[0].slug,
      name: body.name,
      landingUrl: landingUrl(rows[0].slug),
      qrUrl: `${PUBLIC_BASE_URL}/api/public/campaigns/${rows[0].slug}/qr.svg`,
      plan: { headline: body.headline ?? tpl.headline, bullets: tpl.bullets, days: body.days },
    };
  });

  app.post('/api/ops/campaigns/:id/status', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'lead:update');
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const { status } = z.object({ status: z.enum(['active', 'ended', 'draft']) }).parse(req.body ?? {});
    const old = await query<any>(`select id, status from campaign where org_id=$1 and id=$2`, [req.auth.orgId, id]);
    if (!old[0]) throw new NotFoundError('活动不存在');
    await query(`update campaign set status=$1 where id=$2 and org_id=$3`, [status, id, req.auth.orgId]);
    await recordChange({ auth: req.auth, entityType: 'campaign', entityId: id, action: 'status', before: { status: old[0].status }, after: { status } });
    await log(req, 'ops.campaign.status', 'campaign', id, { status }, { status: old[0].status });
    return { ok: true, id, status };
  });

  app.post('/api/ops/preview', { preHandler: app.authenticate }, async (req) => {
    const body = z
      .object({ action: z.string().min(2), payload: z.record(z.any()).default({}) })
      .parse(req.body ?? {});
    if (body.action === 'student.status') {
      const status = String(body.payload.status ?? '');
      if (!['active', 'paused', 'left'].includes(status)) throw new AppError('VALIDATION_FAILED', '状态不合法', 400);
      const students = Array.isArray(body.payload.studentIds) ? body.payload.studentIds : [];
      const rows = await query<{ c: number }>(
        `select count(*)::int as c from student where org_id=$1 and id = any($2::uuid[])`,
        [req.auth.orgId, `{${students.join(',')}}`],
      );
      return { action: body.action, affected: rows[0]?.c ?? 0, summary: `将 ${rows[0]?.c ?? 0} 名学员状态改为 ${status}`, reversible: true };
    }
    if (body.action === 'refund.approve') {
      const amount = Number(body.payload.amount ?? 0);
      return { action: body.action, affected: amount > 0 ? 1 : 0, summary: `将退款 ¥${amount}，并写入一条退款流水`, reversible: true };
    }
    if (body.action === 'homework.assign') {
      const cls = String(body.payload.classGroupId ?? '');
      const rows = await query<{ c: number }>(`select count(*)::int as c from student where org_id=$1 and class_group_id=$2 and status='active'`, [
        req.auth.orgId,
        cls,
      ]);
      return { action: body.action, affected: rows[0]?.c ?? 0, summary: `将给 ${rows[0]?.c ?? 0} 名在读学员布置作业`, reversible: false };
    }
    return { action: body.action, affected: 0, summary: '该操作没有可预览的影响范围', reversible: false };
  });

  app.post('/api/ops/changes/:id/undo', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'org:manage');
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const res = await undoChange(req.auth, id);
    await log(req, 'ops.change.undo', 'ops', id, res);
    return res;
  });

  // ============================================================ 转介绍
  app.get('/api/ops/referrals', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'lead:read');
    const rows = await query<any>(
      `select r.*, s.name as referrer_name, l.student_name as invitee_name
       from referral r join student s on s.id=r.referrer_student_id
       left join lead l on l.id=r.invitee_lead_id
       where r.org_id=$1 order by r.created_at desc limit 100`,
      [req.auth.orgId],
    );
    return { items: rows };
  });

  app.post('/api/ops/referrals', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'lead:create');
    const { studentId, rewardAmount } = z
      .object({ studentId: z.string().uuid(), rewardAmount: z.coerce.number().min(0).default(200) })
      .parse(req.body ?? {});
    await scopedStudent(req.auth, studentId);
    const existing = await query<any>(`select * from referral where org_id=$1 and referrer_student_id=$2 and status<>'enrolled' order by created_at desc limit 1`, [
      req.auth.orgId,
      studentId,
    ]);
    const code = existing[0]?.code ?? `R${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    if (!existing[0]) {
      await query(`insert into referral (org_id, referrer_student_id, code, reward_amount) values ($1,$2,$3,$4)`, [
        req.auth.orgId,
        studentId,
        code,
        rewardAmount,
      ]);
    }
    const counts = await query<any>(
      `select count(*) filter (where referrer_student_id=$2)::int as mine, count(*)::int as total
       from referral where org_id=$1`,
      [req.auth.orgId, studentId],
    );
    const studentSequence = Number(counts[0]?.mine ?? 0);
    const orgTotal = Number(counts[0]?.total ?? 0);
    const link = `${PUBLIC_BASE_URL}/c/referral-2026?ref=${code}`;
    await log(req, 'ops.referral.create', 'referral', studentId, { code, rewardAmount, studentSequence, orgTotal });
    return {
      code,
      link,
      qrUrl: `${PUBLIC_BASE_URL}/api/public/campaigns/referral-2026/qr.svg?ref=${code}`,
      rewardAmount,
      created: !existing[0],
      studentSequence,
      orgTotal,
      message: `这是该学员的第 ${studentSequence} 条转介绍记录（本机构累计 ${orgTotal} 条）`,
    };
  });

  // 转介绍奖励结算由 B4 的 referral_reward 台账承接（/api/ops/referrals/settle）

  // ============================================================ 外呼记录
  app.get('/api/ops/calls', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'lead:read');
    const rows = await query<any>(
      `select c.*, l.student_name, u.name as user_name from call_log c
       left join lead l on l.id=c.lead_id left join app_user u on u.id=c.user_id
       where c.org_id=$1 order by c.created_at desc limit 100`,
      [req.auth.orgId],
    );
    return { items: rows };
  });

  app.post('/api/ops/calls', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'lead:update');
    const body = z
      .object({
        leadId: z.string().uuid().optional(),
        phone: z.string().max(20).optional(),
        durationSec: z.coerce.number().int().min(0).default(0),
        result: z.string().max(30).default('connected'),
        note: z.string().max(200).optional(),
      })
      .parse(req.body ?? {});
    let phone = body.phone ?? null;
    let lead: any = null;
    if (body.leadId) {
      const rows = await query<any>(`select * from lead where org_id=$1 and id=$2`, [req.auth.orgId, body.leadId]);
      lead = rows[0];
      if (!lead) throw new NotFoundError('线索不存在');
      phone = phone ?? lead.parent_phone;
    }
    const rows = await query<{ id: string }>(
      `insert into call_log (org_id, lead_id, user_id, phone, duration_sec, result, note)
       values ($1,$2,$3,$4,$5,$6,$7) returning id`,
      [req.auth.orgId, body.leadId ?? null, req.auth.userId, phone, body.durationSec, body.result, body.note ?? null],
    );
    if (lead) {
      await query(`update lead set call_count=call_count+1, last_follow_at=now() where id=$1`, [lead.id]);
      await query(
        `insert into lead_followup (org_id, lead_id, user_id, channel, content) values ($1,$2,$3,'call',$4)`,
        [req.auth.orgId, lead.id, req.auth.userId, body.note ?? `外呼结果：${body.result}`],
      );
    }
    await log(req, 'ops.call.create', 'lead', body.leadId ?? null, { phone: maskPhone(phone), durationSec: body.durationSec, result: body.result });
    return { id: rows[0].id, tel: phone ? `tel:${phone}` : null, phone: maskPhone(phone), result: body.result };
  });

  // ============================================================ 学员状态 / 转班 / 标签
  app.get('/api/ops/students/risk', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'student:read');
    const p = new Params();
    const scope = scopeFragment('student', 's', req.auth, p);
    const rows = await query<any>(
      `select s.id, s.name, s.status, cg.name as class_name,
              count(a.id) filter (where a.status in ('absent','leave'))::int as miss_count,
              array_agg(distinct t.tag) filter (where t.tag is not null) as tags
       from student s
       left join class_group cg on cg.id=s.class_group_id
       left join class_attendance a on a.student_id=s.id and a.class_date >= current_date - 30
       left join student_tag t on t.student_id=s.id
       where ${scope} and s.status='active'
       group by s.id, s.name, s.status, cg.name
       having count(a.id) filter (where a.status in ('absent','leave')) >= 2
          or '需关注' = any(coalesce(array_agg(distinct t.tag) filter (where t.tag is not null), '{}'))
       order by miss_count desc limit 50`,
      p.values,
    );
    return { items: rows };
  });

  app.post('/api/ops/students/:id/status', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'student:update');
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const { status, reason } = z
      .object({ status: z.enum(['active', 'paused', 'left']), reason: z.string().max(200).optional() })
      .parse(req.body ?? {});
    const s = await scopedStudent(req.auth, id);
    const link = await withTx(async (tx) => {
      await tx.query(`update student set status=$1, updated_at=now() where id=$2 and org_id=$3`, [status, id, req.auth.orgId]);
      await tx.query(
        `insert into student_status_log (org_id, student_id, from_status, to_status, reason, created_by)
         values ($1,$2,$3,$4,$5,$6)`,
        [req.auth.orgId, id, s.status, status, reason ?? null, req.auth.userId],
      );
      if (status === 'left') {
        // 退学联动：课时冻结/标记、未收款账单关闭、合同终止、班级名单移除
        const courses = await tx.query<any>(
          `update student_course set status='expired', updated_at=now()
           where org_id=$1 and student_id=$2 and status='active' returning id, remaining_lessons`,
          [req.auth.orgId, id],
        );
        const bills = await tx.query<any>(
          `update finance_bill set status='cancelled', amount_due=amount_paid, updated_at=now()
           where org_id=$1 and student_id=$2 and status in ('unpaid','partial') returning id`,
          [req.auth.orgId, id],
        );
        const contracts = await tx.query<any>(
          `update student_contract set status='terminated'
           where org_id=$1 and student_id=$2 and status in ('draft','signed') returning id`,
          [req.auth.orgId, id],
        );
        // 保留班级归属作为历史记录；点名名单按 status='active' 过滤，退学后自然不在名单
        await tx.query(`update student set updated_at=now() where id=$1 and org_id=$2`, [id, req.auth.orgId]);
        await tx.query(
          `insert into notification (org_id, user_id, kind, title, body, payload, channel, dedupe_key)
           select $1, parent_user_id, 'withdrawal', '退学办理完成', '退学手续已完成，剩余课时与账单已冻结/关闭',$2,'in_app',$3
           from student where id=$4 and org_id=$1 and parent_user_id is not null
           on conflict do nothing`,
          [req.auth.orgId, JSON.stringify({ studentId: id, reason: reason ?? null }), `withdrawal:${id}`, id],
        );
        return {
          frozenCourses: courses.length,
          closedBills: bills.length,
          terminatedContracts: contracts.length,
          remainingLessons: courses.reduce((n, c) => n + Number(c.remaining_lessons), 0),
        };
      }
      return { frozenCourses: 0, closedBills: 0, terminatedContracts: 0, remainingLessons: 0 };
    });
    await recordChange({ auth: req.auth, entityType: 'student', entityId: id, action: 'status', before: { status: s.status }, after: { status, ...link } });
    await log(req, 'ops.student.status', 'student', id, { status, reason, ...link }, { status: s.status });
    return { ok: true, studentId: id, status, ...link };
  });

  app.post('/api/ops/students/:id/tags', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'student:update');
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const { tags } = z.object({ tags: z.array(z.string().min(1).max(12)).min(1).max(6) }).parse(req.body ?? {});
    await scopedStudent(req.auth, id);
    for (const tag of tags) {
      await query(
        `insert into student_tag (org_id, student_id, tag, created_by) values ($1,$2,$3,$4)
         on conflict (student_id, tag) do nothing`,
        [req.auth.orgId, id, tag, req.auth.userId],
      );
    }
    await log(req, 'ops.student.tags', 'student', id, { tags });
    return { ok: true, studentId: id, tags };
  });

  app.post('/api/ops/students/batch-class', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'student:update');
    const body = z
      .object({ studentIds: z.array(z.string().uuid()).min(1).max(100), classGroupId: z.string().uuid().nullable() })
      .parse(req.body ?? {});
    const cls = body.classGroupId
      ? await query<any>(`select id, name from class_group where org_id=$1 and id=$2`, [req.auth.orgId, body.classGroupId])
      : [];
    if (body.classGroupId && !cls[0]) throw new NotFoundError('班级不存在');
    const results: Array<{ studentId: string; ok: boolean; reason?: string }> = [];
    for (const studentId of body.studentIds) {
      try {
        await scopedStudent(req.auth, studentId);
        await query(`update student set class_group_id=$1, updated_at=now() where id=$2 and org_id=$3`, [
          body.classGroupId,
          studentId,
          req.auth.orgId,
        ]);
        results.push({ studentId, ok: true });
      } catch (err) {
        results.push({ studentId, ok: false, reason: (err as Error).message });
      }
    }
    if (body.classGroupId) {
      await query(
        `update class_group set enrolled_count=(select count(*) from student where class_group_id=$1 and status='active') where id=$1 and org_id=$2`,
        [body.classGroupId, req.auth.orgId],
      );
    }
    await log(req, 'ops.student.batch_class', 'student', body.classGroupId, { total: body.studentIds.length, ok: results.filter((r) => r.ok).length });
    return { results, okCount: results.filter((r) => r.ok).length, failedCount: results.filter((r) => !r.ok).length };
  });

  app.post('/api/ops/students/:id/transfer', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'student:update');
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const body = z
      .object({ toClassGroupId: z.string().uuid(), priceDiff: z.coerce.number().default(0), reason: z.string().max(200).optional() })
      .parse(req.body ?? {});
    const s = await scopedStudent(req.auth, id);
    const cls = await query<any>(`select * from class_group where org_id=$1 and id=$2`, [req.auth.orgId, body.toClassGroupId]);
    if (!cls[0]) throw new NotFoundError('目标班级不存在');
    let billId: string | null = null;
    if (body.priceDiff > 0) {
      const bill = await query<{ id: string }>(
        `insert into finance_bill (org_id, student_id, title, amount_due, status, due_date, created_by)
         values ($1,$2,$3,$4,'unpaid',current_date+7,$5) returning id`,
        [req.auth.orgId, id, `转班补差价 → ${cls[0].name}`, body.priceDiff, req.auth.userId],
      );
      billId = bill[0].id;
    }
    const record = await query<{ id: string }>(
      `insert into transfer_record (org_id, student_id, from_class_group_id, to_class_group_id, price_diff, bill_id, status, created_by)
       values ($1,$2,$3,$4,$5,$6,'done',$7) returning id`,
      [req.auth.orgId, id, s.class_group_id, body.toClassGroupId, body.priceDiff, billId, req.auth.userId],
    );
    await query(`update student set class_group_id=$1, updated_at=now() where id=$2 and org_id=$3`, [
      body.toClassGroupId,
      id,
      req.auth.orgId,
    ]);
    await query(
      `update student_course set class_group_id=$1 where student_id=$2 and org_id=$3 and status='active'`,
      [body.toClassGroupId, id, req.auth.orgId],
    );
    await log(req, 'ops.student.transfer', 'student', id, { toClassGroupId: body.toClassGroupId, priceDiff: body.priceDiff, billId });
    return { ok: true, transferId: record[0].id, billId, priceDiff: body.priceDiff, toClass: cls[0].name };
  });

  // ============================================================ 排课变更 / 补课完成销账
  app.post('/api/ops/schedules/:id/reschedule', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'schedule:create');
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const body = z
      .object({ startAt: z.string().datetime({ offset: true }), endAt: z.string().datetime({ offset: true }), room: z.string().max(40).optional(), reason: z.string().max(200).optional() })
      .parse(req.body ?? {});
    const rows = await query<any>(`select * from class_schedule where org_id=$1 and id=$2`, [req.auth.orgId, id]);
    const sch = rows[0];
    if (!sch) throw new NotFoundError('课次不存在');
    const conflict = await query<any>(
      `select id, start_at from class_schedule where org_id=$1 and id<>$2 and status='scheduled'
         and teacher_id=$3 and start_at < $4 and end_at > $5 limit 1`,
      [req.auth.orgId, id, sch.teacher_id, body.endAt, body.startAt],
    );
    if (conflict[0]) throw new ConflictError('该老师在同一时段已有课程');
    await query(`update class_schedule set start_at=$1, end_at=$2, room=coalesce($3,room), status='scheduled', updated_at=now() where id=$4 and org_id=$5`, [
      body.startAt,
      body.endAt,
      body.room ?? null,
      id,
      req.auth.orgId,
    ]);
    await query(
      `insert into schedule_change (org_id, schedule_id, change_type, from_start_at, to_start_at, reason, created_by)
       values ($1,$2,'reschedule',$3,$4,$5,$6)`,
      [req.auth.orgId, id, sch.start_at, body.startAt, body.reason ?? null, req.auth.userId],
    );
    await recordChange({
      auth: req.auth,
      entityType: 'schedule',
      entityId: id,
      action: 'reschedule',
      before: { start_at: sch.start_at, end_at: sch.end_at, status: sch.status },
      after: { start_at: body.startAt, end_at: body.endAt },
    });
    await log(req, 'ops.schedule.reschedule', 'schedule', id, { startAt: body.startAt, endAt: body.endAt });
    await dispatchEvent(req.auth.orgId, 'schedule.rescheduled', {
      scheduleId: id,
      fromStartAt: sch.start_at,
      toStartAt: body.startAt,
      room: body.room ?? null,
    }).catch(() => undefined);
    return { ok: true, scheduleId: id, startAt: body.startAt, endAt: body.endAt, conflict: false };
  });

  app.post('/api/ops/schedules/:id/cancel', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'schedule:create');
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const body = z.object({ reason: z.string().max(200).optional(), createMakeup: z.boolean().default(true) }).parse(req.body ?? {});
    const rows = await query<any>(`select * from class_schedule where org_id=$1 and id=$2`, [req.auth.orgId, id]);
    const sch = rows[0];
    if (!sch) throw new NotFoundError('课次不存在');
    await query(`update class_schedule set status='cancelled', updated_at=now() where id=$1`, [id]);
    await query(
      `insert into schedule_change (org_id, schedule_id, change_type, from_start_at, reason, created_by)
       values ($1,$2,'cancel',$3,$4,$5)`,
      [req.auth.orgId, id, sch.start_at, body.reason ?? null, req.auth.userId],
    );
    let makeupCreated = 0;
    if (body.createMakeup) {
      const students = await query<any>(`select id, name, parent_user_id from student where org_id=$1 and class_group_id=$2 and status='active'`, [
        req.auth.orgId,
        sch.class_group_id,
      ]);
      for (const st of students) {
        const exists = await query<any>(
          `select id from makeup_lesson where org_id=$1 and student_id=$2 and status in ('pending','scheduled') and note like '%停课%' limit 1`,
          [req.auth.orgId, st.id],
        );
        if (!exists[0]) {
          await query(
            `insert into makeup_lesson (org_id, student_id, class_group_id, schedule_id, status, note, created_by)
             values ($1,$2,$3,$4,'pending','停课自动生成待补课',$5)`,
            [req.auth.orgId, st.id, sch.class_group_id, id, req.auth.userId],
          );
          makeupCreated += 1;
        }
        if (st.parent_user_id) {
          await query(
            `insert into notification (org_id, user_id, kind, title, body, payload, channel, dedupe_key)
             values ($1,$2,'schedule','课程停课通知',$3,$4,'in_app',$5) on conflict do nothing`,
            [
              req.auth.orgId,
              st.parent_user_id,
              `${st.name}的课程已停课，将安排补课${body.reason ? `：${body.reason}` : ''}`,
              JSON.stringify({ scheduleId: id, studentId: st.id, makeup: true }),
              `schedule-cancel:${id}:${st.id}`,
            ],
          );
        }
      }
    }
    if (sch.teacher_id) {
      await query(
        `insert into notification (org_id, user_id, kind, title, body, payload, channel, dedupe_key)
         values ($1,$2,'schedule','课程停课通知',$3,$4,'in_app',$5) on conflict do nothing`,
        [req.auth.orgId, sch.teacher_id, `你的课程已停课，待补课 ${makeupCreated} 人次`, JSON.stringify({ scheduleId: id }), `schedule-cancel-teacher:${id}`],
      );
    }
    await recordChange({
      auth: req.auth,
      entityType: 'schedule',
      entityId: id,
      action: 'cancel',
      before: { start_at: sch.start_at, end_at: sch.end_at, status: sch.status },
      after: { status: 'cancelled' },
    });
    await log(req, 'ops.schedule.cancel', 'schedule', id, { makeupCreated, reason: body.reason ?? null });
    return { ok: true, scheduleId: id, status: 'cancelled', makeupCreated };
  });

  app.get('/api/ops/schedules/:id/roster', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'attendance:read');
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const rows = await query<any>(
      `select s.id as student_id, s.name, s.status, sc.remaining_lessons,
              a.status as attendance_status
       from class_schedule sch
       join student s on s.class_group_id = sch.class_group_id and s.status='active'
       left join student_course sc on sc.student_id=s.id and sc.course_id=sch.course_id and sc.status='active'
       left join class_attendance a on a.class_schedule_id=sch.id and a.student_id=s.id
       where sch.org_id=$1 and sch.id=$2 order by s.name`,
      [req.auth.orgId, id],
    );
    return { scheduleId: id, items: rows };
  });

  app.post('/api/ops/makeup/:id/complete', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'makeup:create');
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const body = z.object({ note: z.string().max(200).optional(), scheduleId: z.string().uuid().optional() }).parse(req.body ?? {});
    const rows = await query<any>(`select * from makeup_lesson where org_id=$1 and id=$2`, [req.auth.orgId, id]);
    const mk = rows[0];
    if (!mk) throw new NotFoundError('补课记录不存在');
    if (mk.status === 'done') throw new ConflictError('该补课已完成销账');
    const result = await withTx(async (tx) => {
      const exists = (
        await tx.query<any>(
          `select id from lesson_consumption where org_id=$1 and student_id=$2 and schedule_id=$3 and type='makeup' limit 1`,
          [req.auth.orgId, mk.student_id, body.scheduleId ?? mk.schedule_id ?? null],
        )
      )[0];
      if (exists) throw new ConflictError('该补课课时已扣减，不能重复销账');
      await tx.query(`update makeup_lesson set status='done', schedule_id=coalesce($1,schedule_id), note=coalesce($2,note), updated_at=now() where id=$3`, [
        body.scheduleId ?? null,
        body.note ?? '补课完成销账',
        id,
      ]);
      const account = (
        await tx.query<any>(
          `select * from student_course where org_id=$1 and student_id=$2 and status='active'
             and (expires_at is null or expires_at >= current_date)
           order by expires_at asc nulls last limit 1`,
          [req.auth.orgId, mk.student_id],
        )
      )[0];
      if (!account) {
        const expired = (
          await tx.query<any>(
            `select id from student_course where org_id=$1 and student_id=$2 and status='active'
               and expires_at is not null and expires_at < current_date limit 1`,
            [req.auth.orgId, mk.student_id],
          )
        )[0];
        if (expired) throw new ConflictError('该学员课时已过期，请先办理延期或续费后再销账');
      }
      await tx.query(
        `insert into lesson_consumption (org_id, student_id, student_course_id, attendance_id, schedule_id, lessons, type, note, created_by)
         values ($1,$2,$3,$4,$5,1,'makeup','补课完成，扣减 1 课时',$6)`,
        [req.auth.orgId, mk.student_id, account?.id ?? null, mk.attendance_id, body.scheduleId ?? mk.schedule_id, req.auth.userId],
      );
      if (account) {
        await tx.query(
          `update student_course set used_lessons=used_lessons+1, remaining_lessons=greatest(0, remaining_lessons-1),
             status=case when remaining_lessons-1 <= 0 then 'exhausted' else 'active' end, updated_at=now() where id=$1`,
          [account.id],
        );
      }
      const stu = (await tx.query<any>(`select name, parent_user_id from student where id=$1 and org_id=$2`, [mk.student_id, req.auth.orgId]))[0];
      if (stu?.parent_user_id) {
        await tx.query(
          `insert into notification (org_id, user_id, kind, title, body, payload, channel, dedupe_key)
           values ($1,$2,'makeup','补课完成',$3,$4,'in_app',$5) on conflict do nothing`,
          [req.auth.orgId, stu.parent_user_id, `${stu.name}的补课已完成，扣减 1 课时`, JSON.stringify({ makeupId: id, studentId: mk.student_id }), `makeup-done:${id}`],
        );
      }
      const teacher = mk.schedule_id
        ? (await tx.query<any>(`select teacher_id from class_schedule where id=$1`, [mk.schedule_id]))[0]?.teacher_id
        : null;
      if (teacher) {
        await tx.query(
          `insert into notification (org_id, user_id, kind, title, body, payload, channel, dedupe_key)
           values ($1,$2,'makeup','补课完成销账',$3,$4,'in_app',$5) on conflict do nothing`,
          [req.auth.orgId, teacher, `${stu?.name ?? '学员'}的补课已销账`, JSON.stringify({ makeupId: id }), `makeup-done-teacher:${id}`],
        );
      }
      return { accountId: account?.id ?? null, studentName: stu?.name ?? null };
    });
    await log(req, 'ops.makeup.complete', 'makeup', id, { studentId: mk.student_id, note: body.note ?? null, ...result });
    return { ok: true, makeupId: id, status: 'done', studentId: mk.student_id, lessonDeducted: 1, ...result };
  });

  // ============================================================ 成长报告 / 分享海报
  app.get('/api/ops/students/:id/growth-report', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'student:read');
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const s = await scopedStudent(req.auth, id);
    const comments = await query<any>(`select content, score, created_at from student_comment where org_id=$1 and student_id=$2 order by created_at desc limit 5`, [req.auth.orgId, id]);
    const att = await query<any>(
      `select count(*) filter (where status='present')::int as present, count(*)::int as total
       from class_attendance where org_id=$1 and student_id=$2 and class_date >= current_date - 60`,
      [req.auth.orgId, id],
    );
    const lessons = await query<any>(`select sum(used_lessons)::int as used, sum(remaining_lessons)::int as remaining from student_course where org_id=$1 and student_id=$2`, [req.auth.orgId, id]);
    const assessments = await query<any>(`select title, score, full_score, weak_points, report from assessment where org_id=$1 and student_id=$2 order by created_at desc limit 3`, [req.auth.orgId, id]);
    return {
      student: { id, name: s.name, className: s.class_name ?? null },
      comments: comments.map((c) => ({ content: c.content, score: c.score, at: c.created_at })),
      attendance: { present: att[0]?.present ?? 0, total: att[0]?.total ?? 0 },
      lessons: { used: lessons[0]?.used ?? 0, remaining: lessons[0]?.remaining ?? 0 },
      assessments,
      shareText: `${s.name} 近 60 天出勤 ${att[0]?.present ?? 0}/${att[0]?.total ?? 0} 次，剩余 ${lessons[0]?.remaining ?? 0} 课时。`,
    };
  });

  app.get('/api/ops/students/:id/poster.svg', { preHandler: app.authenticate }, async (req, reply) => {
    guard(req.auth, 'student:read');
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const s = await scopedStudent(req.auth, id);
    const ref = await query<any>(`select code from referral where org_id=$1 and referrer_student_id=$2 order by created_at desc limit 1`, [req.auth.orgId, id]);
    const code = ref[0]?.code ?? `S${id.slice(-4).toUpperCase()}`;
    const url = `${PUBLIC_BASE_URL}/c/referral-2026?ref=${code}`;
    const qr = await qrSvg(url, 180);
    const inner = qr.replace(/^<\?xml[^>]*>/, '').replace(/<svg[^>]*>/, '').replace(/<\/svg>$/, '');
    const body = `
<text x="40" y="108" font-size="14" fill="#475569">${s.name} 的成长档案</text>
<text x="40" y="142" font-size="13" fill="#334155">推荐好友试听，双方各得 200 元课时</text>
<g transform="translate(40,180)">${inner}</g>
<text x="250" y="250" font-size="13" fill="#0f172a">扫码报名 / 推荐</text>
<text x="250" y="276" font-size="11" fill="#64748b">推荐码：${code}</text>
<text x="250" y="300" font-size="10" fill="#94a3b8">${PUBLIC_BASE_URL.replace(/^https?:\/\//, '').slice(0, 30)}</text>`;
    return reply.type('image/svg+xml').send(svgPage(`把好课分享给朋友`, body, 440, 560));
  });

  // ============================================================ 跨校区调度 / 集团定价
  app.get('/api/ops/campus-resources', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'schedule:read');
    const qs = z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).parse(req.query ?? {});
    const date = qs.date ?? new Date().toISOString().slice(0, 10);
    const rows = await query<any>(
      `select s.id, s.start_at, s.end_at, s.room, s.teacher_id,
              c.id as campus_id, c.name as campus_name,
              cg.name as class_name, co.name as course_name, te.name as teacher_name
       from class_schedule s
       join campus c on c.id=s.campus_id
       join class_group cg on cg.id=s.class_group_id
       join course co on co.id=s.course_id
       left join app_user te on te.id=s.teacher_id
       where s.org_id=$1 and s.start_at >= $2::date and s.start_at < ($2::date + interval '1 day')
         and s.status <> 'cancelled'
       order by c.name, s.start_at`,
      [req.auth.orgId, date],
    );
    const campusRows = await query<any>(`select id, name from campus where org_id=$1 order by name`, [req.auth.orgId]);
    const byCampus = new Map<string, any>();
    for (const c of campusRows) {
      byCampus.set(c.id, { id: c.id, name: c.name, schedules: [], teachers: new Set<string>() });
    }
    const teacherCampuses = new Map<string, { name: string; campuses: Set<string> }>();
    for (const r of rows) {
      if (!byCampus.has(r.campus_id)) {
        byCampus.set(r.campus_id, { id: r.campus_id, name: r.campus_name, schedules: [], teachers: new Set<string>() });
      }
      const c = byCampus.get(r.campus_id);
      c.schedules.push({
        id: r.id,
        startAt: r.start_at,
        endAt: r.end_at,
        room: r.room,
        className: r.class_name,
        courseName: r.course_name,
        teacherName: r.teacher_name ?? '待定',
      });
      if (r.teacher_id) c.teachers.add(r.teacher_id);
      if (r.teacher_id) {
        const t = teacherCampuses.get(r.teacher_id) ?? { name: r.teacher_name ?? '', campuses: new Set<string>() };
        t.campuses.add(r.campus_name);
        teacherCampuses.set(r.teacher_id, t);
      }
    }
    const campuses = [...byCampus.values()].map((c) => ({
      id: c.id,
      name: c.name,
      scheduleCount: c.schedules.length,
      teacherCount: c.teachers.size,
      schedules: c.schedules,
    }));
    const crossCampusTeachers = [...teacherCampuses.entries()]
      .filter(([, t]) => t.campuses.size > 1)
      .map(([id, t]) => ({ id, name: t.name, campuses: [...t.campuses] }));
    return { date, campuses, crossCampusTeachers, totalSchedules: rows.length };
  });

  app.post('/api/ops/schedules/:id/transfer-campus', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'schedule:create');
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const body = z
      .object({
        campusId: z.string().uuid(),
        room: z.string().max(40).optional(),
        reason: z.string().max(200).optional(),
      })
      .parse(req.body ?? {});
    if (req.auth.scope === 'campus' && !req.auth.campusIds.includes(body.campusId)) {
      throw new ForbiddenError('SCOPE_DENIED', '目标校区不在你的数据范围内');
    }
    const rows = await query<any>(`select * from class_schedule where org_id=$1 and id=$2`, [req.auth.orgId, id]);
    const sch = rows[0];
    if (!sch) throw new NotFoundError('课次不存在');
    const campus = await query<any>(`select id, name from campus where org_id=$1 and id=$2`, [req.auth.orgId, body.campusId]);
    if (!campus[0]) throw new NotFoundError('目标校区不存在');
    if (sch.teacher_id) {
      const clash = await query<any>(
        `select id from class_schedule where org_id=$1 and id<>$2 and status='scheduled'
           and teacher_id=$3 and start_at < $5 and end_at > $4 limit 1`,
        [req.auth.orgId, id, sch.teacher_id, sch.start_at, sch.end_at],
      );
      if (clash[0]) throw new ConflictError('该老师在目标时段已有课程，跨校区调课被拦截');
    }
    const targetRoom = body.room ?? sch.room;
    if (targetRoom) {
      const roomClash = await query<any>(
        `select id from class_schedule where org_id=$1 and id<>$2 and status='scheduled'
           and campus_id=$3 and room=$4 and start_at < $6 and end_at > $5 limit 1`,
        [req.auth.orgId, id, body.campusId, targetRoom, sch.start_at, sch.end_at],
      );
      if (roomClash[0]) throw new ConflictError('目标教室在该时段已被占用，跨校区调课被拦截');
    }
    const fromCampus = await query<any>(`select name from campus where id=$1`, [sch.campus_id]);
    await withTx(async (tx) => {
      await tx.query(`update class_schedule set campus_id=$1, room=coalesce($2,room), updated_at=now() where id=$3`, [
        body.campusId,
        body.room ?? null,
        id,
      ]);
      await tx.query(
        `insert into schedule_change (org_id, schedule_id, change_type, from_start_at, to_start_at, reason, created_by)
         values ($1,$2,'reschedule',$3,$3,$4,$5)`,
        [
          req.auth.orgId,
          id,
          sch.start_at,
          body.reason ?? `跨校区调课：${fromCampus[0]?.name ?? '原校区'} → ${campus[0].name}`,
          req.auth.userId,
        ],
      );
      const parents = await tx.query<any>(
        `select distinct u.id from student s join app_user u on u.id=s.parent_user_id
         where s.org_id=$1 and s.class_group_id=$2 and s.status='active'`,
        [req.auth.orgId, sch.class_group_id],
      );
      for (const p of parents) {
        await tx.query(
          `insert into notification (org_id, user_id, kind, title, body, payload, dedupe_key)
           values ($1,$2,'system','上课校区调整',$3,$4,$5) on conflict do nothing`,
          [req.auth.orgId, p.id, `课程调整至${campus[0].name}，请留意教室变化`, JSON.stringify({ scheduleId: id, campusId: body.campusId }), `campus_change:${id}:${p.id}`],
        );
      }
    });
    await recordChange({
      auth: req.auth,
      entityType: 'schedule',
      entityId: id,
      action: 'transfer_campus',
      before: { campus_id: sch.campus_id },
      after: { campus_id: body.campusId },
    });
    await log(req, 'ops.schedule.transfer_campus', 'schedule', id, {
      fromCampusId: sch.campus_id,
      toCampusId: body.campusId,
      room: body.room ?? null,
    });
    await dispatchEvent(req.auth.orgId, 'schedule.campus_changed', {
      scheduleId: id,
      fromCampusId: sch.campus_id,
      toCampusId: body.campusId,
      campusName: campus[0].name,
    }).catch(() => undefined);
    return { ok: true, scheduleId: id, campusId: body.campusId, campusName: campus[0].name, conflict: false };
  });

  app.get('/api/ops/plans/campus-pricing', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'finance:read');
    const plans = await query<any>(
      `select p.*, co.name as course_name from charge_plan p left join course co on co.id=p.course_id
       where p.org_id=$1 order by p.created_at desc`,
      [req.auth.orgId],
    );
    const prices = await query<any>(
      `select pc.*, c.name as campus_name from plan_campus_price pc join campus c on c.id=pc.campus_id
       where pc.org_id=$1`,
      [req.auth.orgId],
    );
    return {
      plans: plans.map((p) => ({
        ...p,
        price: Number(p.price),
        campusPrices: prices
          .filter((x) => x.plan_id === p.id)
          .map((x) => ({ campusId: x.campus_id, campusName: x.campus_name, price: Number(x.price), note: x.note })),
      })),
      campuses: await query<any>(`select id, name from campus where org_id=$1 order by name`, [req.auth.orgId]),
    };
  });

  app.post('/api/ops/plans/:id/campus-pricing', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'finance:create');
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const body = z
      .object({ campusId: z.string().uuid(), price: z.coerce.number().min(0), note: z.string().max(80).optional() })
      .parse(req.body ?? {});
    const plan = await query<any>(`select id, name, price from charge_plan where org_id=$1 and id=$2`, [req.auth.orgId, id]);
    if (!plan[0]) throw new NotFoundError('收费方案不存在');
    const campus = await query<any>(`select id, name from campus where org_id=$1 and id=$2`, [req.auth.orgId, body.campusId]);
    if (!campus[0]) throw new NotFoundError('校区不存在');
    await query(
      `insert into plan_campus_price (org_id, plan_id, campus_id, price, note) values ($1,$2,$3,$4,$5)
       on conflict (plan_id, campus_id) do update set price=excluded.price, note=excluded.note, updated_at=now()`,
      [req.auth.orgId, id, body.campusId, body.price, body.note ?? null],
    );
    await log(req, 'ops.plan.campus_price', 'finance', id, {
      planName: plan[0].name,
      campusId: body.campusId,
      campusName: campus[0].name,
      basePrice: Number(plan[0].price),
      price: body.price,
    });
    return {
      ok: true,
      planId: id,
      campusId: body.campusId,
      campusName: campus[0].name,
      price: body.price,
      basePrice: Number(plan[0].price),
      diff: Number((body.price - Number(plan[0].price)).toFixed(2)),
    };
  });

  // ============================================================ 微信服务通知 / 第三方集成
  app.get('/api/admin/wechat', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'org:manage');
    const cfg = await query<any>(
      `select config, status, updated_at from integration_config where org_id=$1 and provider='wechat_mp'`,
      [req.auth.orgId],
    );
    const logs = await query<any>(
      `select l.*, u.name as user_name from wechat_notify_log l left join app_user u on u.id=l.user_id
       where l.org_id=$1 order by l.created_at desc limit 20`,
      [req.auth.orgId],
    );
    return {
      config: cfg[0] ? { ...cfg[0].config, status: cfg[0].status, updatedAt: cfg[0].updated_at } : null,
      logs,
      boundary: '微信订阅消息真实下发需要企业主体小程序 AppID、模板 ID 与用户授权；未配置时仅落 simulated 日志，不伪装为已发送。',
    };
  });

  app.put('/api/admin/wechat', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'org:manage');
    const body = z
      .object({
        appId: z.string().max(64).optional(),
        secret: z.string().max(120).optional(),
        templateId: z.string().max(80).optional(),
        status: z.enum(['enabled', 'disabled']).default('disabled'),
      })
      .parse(req.body ?? {});
    const old = await query<any>(`select config from integration_config where org_id=$1 and provider='wechat_mp'`, [req.auth.orgId]);
    const prev = old[0]?.config ?? {};
    const config = {
      ...prev,
      appId: body.appId ?? prev.appId ?? '',
      secret: body.secret ? body.secret : prev.secret ?? '',
      templateId: body.templateId ?? prev.templateId ?? '',
    };
    await query(
      `insert into integration_config (org_id, provider, config, status) values ($1,'wechat_mp',$2,$3)
       on conflict (org_id, provider) do update set config=excluded.config, status=excluded.status, updated_at=now()`,
      [req.auth.orgId, JSON.stringify(config), body.status],
    );
    await log(req, 'platform.wechat.update', 'org', req.auth.orgId, { appId: config.appId, status: body.status });
    return { ok: true, config: { ...config, secret: config.secret ? '***' : '' }, status: body.status };
  });

  app.post('/api/ops/wechat-notify', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'student:read');
    const body = z
      .object({
        studentId: z.string().uuid(),
        template: z.string().min(2).max(40).default('lesson_remind'),
        data: z.record(z.any()).default({}),
      })
      .parse(req.body ?? {});
    const st = await query<any>(`select id, name, parent_user_id from student where org_id=$1 and id=$2`, [req.auth.orgId, body.studentId]);
    if (!st[0]) throw new NotFoundError('学员不存在');
    const cfg = await query<any>(
      `select config, status from integration_config where org_id=$1 and provider='wechat_mp'`,
      [req.auth.orgId],
    );
    const configured = Boolean(cfg[0]?.status === 'enabled' && cfg[0]?.config?.appId && cfg[0]?.config?.secret && cfg[0]?.config?.templateId);
    let status = 'simulated';
    let error: string | null = null;
    let via: string | null = null;
    const cfgData = cfg[0]?.config ?? {};
    if (configured) {
      try {
        via = 'wechat-mp';
        const tokenRes = await fetch(
          `https://api.weixin.qq.com/cgi-bin/token?grant_type=client_credential&appid=${encodeURIComponent(String(cfgData.appId))}&secret=${encodeURIComponent(String(cfgData.secret))}`,
          { signal: AbortSignal.timeout(6000) },
        );
        const tokenJson: any = await tokenRes.json().catch(() => ({}));
        if (!tokenJson.access_token) {
          status = 'failed';
          error = `access_token: ${tokenJson.errmsg ?? '获取失败'}`;
        } else {
          const parent = st[0].parent_user_id
            ? await query<any>(`select wechat_openid from app_user where id=$1`, [st[0].parent_user_id])
            : [];
          const openid = parent[0]?.wechat_openid;
          if (!openid) {
            status = 'failed';
            error = 'missing_openid：家长尚未绑定微信 openid';
          } else {
            const data = Object.keys(body.data).length
              ? Object.fromEntries(Object.entries(body.data).map(([k, v]) => [k, { value: String(v) }]))
              : { thing1: { value: st[0].name.slice(0, 20) }, thing2: { value: body.template.slice(0, 20) } };
            const sendRes = await fetch(
              `https://api.weixin.qq.com/cgi-bin/message/subscribe/send?access_token=${encodeURIComponent(String(tokenJson.access_token))}`,
              {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                  touser: openid,
                  template_id: String(cfgData.templateId),
                  page: `pages/index?studentId=${st[0].id}`,
                  miniprogram_state: 'developer',
                  lang: 'zh_CN',
                  data,
                }),
                signal: AbortSignal.timeout(6000),
              },
            );
            const sendJson: any = await sendRes.json().catch(() => ({}));
            if (sendJson.errcode === 0) status = 'sent';
            else {
              status = 'failed';
              error = `send: ${sendJson.errcode} ${sendJson.errmsg ?? ''}`;
            }
          }
        }
      } catch (err) {
        status = 'failed';
        error = (err as Error).message;
      }
    }
    const rows = await query<{ id: string }>(
      `insert into wechat_notify_log (org_id, user_id, template, payload, status)
       values ($1,$2,$3,$4,$5) returning id`,
      [
        req.auth.orgId,
        st[0].parent_user_id ?? null,
        body.template,
        JSON.stringify({ studentId: st[0].id, ...body.data, via, error }),
        status,
      ],
    );
    await log(req, 'ops.wechat.notify', 'student', st[0].id, { template: body.template, status, error });
    return {
      ok: true,
      logId: rows[0].id,
      status,
      via,
      error,
      boundary: configured
        ? status === 'sent'
          ? '已通过微信订阅消息接口真实下发。'
          : `已配置微信参数，但本次未送达：${error ?? '未知原因'}。`
        : '未配置企业主体小程序 AppID/Secret/模板 ID，本次仅记录 simulated 日志，未真实下发。',
    };
  });

  app.post('/api/ops/integrations/:provider/sync', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'org:manage');
    const { provider } = z.object({ provider: z.string().min(2).max(30) }).parse(req.params);
    const rows = await query<any>(
      `select * from integration_config where org_id=$1 and provider=$2`,
      [req.auth.orgId, provider],
    );
    const cfg = rows[0];
    if (!cfg) throw new NotFoundError('集成未配置');
    if (cfg.status !== 'enabled') throw new ConflictError('集成未启用');
    const students = await query<any>(
      `select s.id, s.name, s.status, cg.name as class_name, co.name as course_name,
              sc.total_lessons, sc.remaining_lessons
       from student s left join class_group cg on cg.id=s.class_group_id
       left join student_course sc on sc.student_id=s.id and sc.status='active'
       left join course co on co.id=sc.course_id
       where s.org_id=$1 and s.status='active' limit 200`,
      [req.auth.orgId],
    );
    const schedules = await query<any>(
      `select s.id, s.start_at, s.end_at, s.room, cg.name as class_name, co.name as course_name
       from class_schedule s join class_group cg on cg.id=s.class_group_id join course co on co.id=s.course_id
       where s.org_id=$1 and s.start_at >= now() and s.status='scheduled' order by s.start_at limit 100`,
      [req.auth.orgId],
    );
    const mode = cfg.config?.status === 'sandbox' || !cfg.config?.token ? 'sandbox' : 'real';
    const payload = { provider, students: students.length, schedules: schedules.length, sample: students.slice(0, 2) };
    await query(
      `insert into ops_change_log (org_id, entity_type, entity_id, action, after, created_by)
       values ($1,'integration',$2,'sync',$3,$4)`,
      [req.auth.orgId, cfg.id, JSON.stringify(payload), req.auth.userId],
    );
    await log(req, 'platform.integration.sync', 'org', cfg.id, { provider, mode, students: students.length });
    return {
      ok: true,
      provider,
      mode,
      pushed: { students: students.length, schedules: schedules.length },
      payload,
      boundary:
        mode === 'sandbox'
          ? '沙箱模式：已生成并留痕同步载荷，未调用第三方真实接口；接入真实 ClassIn 需机构账号与 API 凭证。'
          : '已生成同步载荷；真实下发依赖第三方接口可用性与凭证白名单。',
    };
  });

  app.post('/api/admin/wecom/test', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'org:manage');
    const cfg = await query<any>(`select * from wecom_config where org_id=$1`, [req.auth.orgId]);
    if (!cfg[0]) throw new NotFoundError('企业微信尚未配置');
    const org = await query<any>(`select settings from org where id=$1`, [req.auth.orgId]);
    const hook = org[0]?.settings?.webhook ?? {};
    let status = 'simulated';
    let error: string | null = null;
    if (hook.enabled && hook.url) {
      try {
        const res = await fetch(String(hook.url), {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ msgtype: 'text', text: { content: '启明教育 · 企微连通性测试' } }),
          signal: AbortSignal.timeout(3000),
        });
        status = res.ok ? 'sent' : 'failed';
        error = res.ok ? null : `HTTP ${res.status}`;
      } catch (err) {
        status = 'failed';
        error = (err as Error).message.slice(0, 160);
      }
    }
    await query(
      `insert into wechat_notify_log (org_id, user_id, template, payload, status)
       values ($1,null,'wecom_test',$2,$3)`,
      [req.auth.orgId, JSON.stringify({ corpId: cfg[0].corp_id, agentId: cfg[0].agent_id }), status],
    );
    return {
      ok: status === 'sent',
      status,
      error,
      boundary:
        status === 'simulated'
          ? '未配置企微群机器人 Webhook，测试消息未外发，仅保留日志；真实企微应用消息需企业管理员授权 Secret。'
          : undefined,
    };
  });

  app.post('/api/admin/webhooks/:id/test', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'org:manage');
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const sub = await query<any>(`select * from webhook_subscription where org_id=$1 and id=$2`, [req.auth.orgId, id]);
    if (!sub[0]) throw new NotFoundError('订阅不存在');
    const inserted = await query<{ id: string }>(
      `insert into webhook_delivery (org_id, subscription_id, event, payload, status, attempts)
       values ($1,$2,'webhook.test',$3,'pending',0) returning id`,
      [req.auth.orgId, id, JSON.stringify({ hello: 'webhook test', at: new Date().toISOString() })],
    );
    const result = await retryDelivery(req.auth.orgId, inserted[0].id);
    await log(req, 'platform.webhook.test', 'org', id, { ok: result?.ok ?? false });
    return { ok: result?.ok ?? false, deliveryId: inserted[0].id, ...result };
  });

  app.post('/api/admin/webhooks/retry-due', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'org:manage');
    const result = await retryDueDeliveries(req.auth.orgId);
    await log(req, 'platform.webhook.retry_due', 'org', req.auth.orgId, result);
    return result;
  });

  registerExtendedOpsRoutes(app);
  registerClosureRoutes(app);
  registerB4Routes(app);
  registerB5Routes(app);
  registerB6Routes(app);
  registerB7Routes(app);
}
