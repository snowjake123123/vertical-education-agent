import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { query, withTx } from '../../db/client';
import { ConflictError, ForbiddenError, NotFoundError } from '../../shared/errors';
import { auditRest, requirePermission } from './service';
import { retryDigestRun } from '../push/digest';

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

export function registerB5Routes(app: FastifyInstance) {
  // ------------------------------------------------------- 补课独立排期
  app.post('/api/ops/makeup/:id/schedule', { preHandler: app.authenticate }, async (req) => {
    requirePermission(req.auth, 'makeup:create');
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const body = z
      .object({
        scheduledAt: z.string().datetime({ offset: true }),
        teacherId: z.string().uuid().optional(),
        room: z.string().max(30).optional(),
        note: z.string().max(200).optional(),
      })
      .parse(req.body ?? {});
    const mk = (
      await query<any>(`select * from makeup_lesson where org_id=$1 and id=$2`, [req.auth.orgId, id])
    )[0];
    if (!mk) throw new NotFoundError('补课记录不存在');
    if (mk.status === 'done') throw new ConflictError('该补课已完成，不能再排期');
    if (mk.status === 'cancelled') throw new ConflictError('该补课已取消');

    const start = new Date(body.scheduledAt);
    if (Number.isNaN(start.getTime())) throw new ConflictError('补课时间格式不正确');
    const duration = (
      await query<any>(
        `select co.duration_min from class_group cg left join course co on co.id=cg.course_id where cg.id=$1`,
        [mk.class_group_id],
      )
    )[0]?.duration_min;
    const minutes = Number(duration ?? 60) || 60;
    const end = new Date(start.getTime() + minutes * 60000);

    // 与常规课次冲突：同一学员所在班级在该时段已有课
    const classConflict = await query<any>(
      `select cs.id, cs.start_at, cs.end_at from class_schedule cs
       join student s on s.class_group_id = cs.class_group_id
       where s.id=$1 and cs.status='scheduled' and cs.start_at < $3 and cs.end_at > $2 limit 1`,
      [mk.student_id, start.toISOString(), end.toISOString()],
    );
    if (classConflict[0]) throw new ConflictError('该时段与学员常规课次冲突，请换一个时间');
    // 与其他补课冲突
    const makeupConflict = await query<any>(
      `select id from makeup_lesson where org_id=$1 and student_id=$2 and id<>$3 and status='scheduled'
         and scheduled_at is not null and scheduled_at < ($5::timestamptz + interval '1 minute' * $4)
         and (scheduled_at + interval '1 minute' * $4) > $5::timestamptz
       limit 1`,
      [req.auth.orgId, mk.student_id, id, minutes, start.toISOString()],
    );
    if (makeupConflict[0]) throw new ConflictError('该学员在同一时间已有补课安排');

    await query(
      `update makeup_lesson set status='scheduled', scheduled_at=$1, teacher_id=coalesce($2,teacher_id),
         room=coalesce($3,room), note=coalesce($4,note), updated_at=now() where id=$5 and org_id=$6`,
      [start.toISOString(), body.teacherId ?? null, body.room ?? null, body.note ?? null, id, req.auth.orgId],
    );
    const student = (await query<any>(`select name, parent_user_id from student where id=$1`, [mk.student_id]))[0];
    if (student?.parent_user_id) {
      await query(
        `insert into notification (org_id, user_id, kind, title, body, payload, channel, dedupe_key)
         values ($1,$2,'makeup','补课已排期',$3,$4,'in_app',$5) on conflict do nothing`,
        [
          req.auth.orgId,
          student.parent_user_id,
          `${student.name}的补课安排在 ${start.toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}${body.room ? ` · ${body.room}` : ''}`,
          JSON.stringify({ makeupId: id, scheduledAt: start.toISOString() }),
          `makeup-scheduled:${id}`,
        ],
      );
    }
    await log(req, 'ops.makeup.schedule', 'makeup_lesson', id, {
      scheduledAt: start.toISOString(),
      teacherId: body.teacherId ?? null,
      room: body.room ?? null,
    });
    return { ok: true, makeupId: id, status: 'scheduled', scheduledAt: start.toISOString(), endAt: end.toISOString(), teacherId: body.teacherId ?? mk.teacher_id ?? null, room: body.room ?? mk.room ?? null };
  });

  app.get('/api/ops/makeup/schedule-board', { preHandler: app.authenticate }, async (req) => {
    requirePermission(req.auth, 'makeup:create');
    const rows = await query<any>(
      `select m.id, m.status, m.scheduled_at, m.room, m.note, s.name as student_name,
              cg.name as class_name, u.name as teacher_name
       from makeup_lesson m join student s on s.id=m.student_id
       left join class_group cg on cg.id=m.class_group_id left join app_user u on u.id=m.teacher_id
       where m.org_id=$1 and m.status in ('pending','scheduled') order by m.scheduled_at asc nulls first, m.created_at`,
      [req.auth.orgId],
    );
    return {
      items: rows,
      boundary: '补课独立排期与常规课次分离；冲突检测覆盖本班常规课与同学员其他补课',
    };
  });

  // ------------------------------------------------------- 转班历史与毛利追溯
  app.get('/api/ops/students/:id/class-history', { preHandler: app.authenticate }, async (req) => {
    requirePermission(req.auth, 'student:read');
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const student = (await query<any>(`select id, name, class_group_id from student where org_id=$1 and id=$2`, [req.auth.orgId, id]))[0];
    if (!student) throw new NotFoundError('学员不存在');
    const history = await query<any>(
      `select h.id, h.class_group_id, cg.name as class_name, h.started_at, h.ended_at, h.reason
       from student_class_history h left join class_group cg on cg.id=h.class_group_id
       where h.org_id=$1 and h.student_id=$2 order by h.started_at desc`,
      [req.auth.orgId, id],
    );
    const transfers = await query<any>(
      `select t.id, t.from_class_group_id, fc.name as from_class_name, t.to_class_group_id, tc.name as to_class_name,
              t.price_diff, t.status, t.created_at
       from transfer_record t
       left join class_group fc on fc.id=t.from_class_group_id
       left join class_group tc on tc.id=t.to_class_group_id
       where t.org_id=$1 and t.student_id=$2 order by t.created_at desc`,
      [req.auth.orgId, id],
    );
    const payments = await query<any>(
      `select to_char(p.paid_at,'YYYY-MM') as month, coalesce(p.class_group_id, s.class_group_id) as class_group_id,
              cg.name as class_name, sum(case when p.direction='receipt' then p.amount else -p.amount end)::numeric as amount
       from payment p join student s on s.id=p.student_id
       left join class_group cg on cg.id=coalesce(p.class_group_id, s.class_group_id)
       where p.org_id=$1 and p.student_id=$2 group by 1,2,3 order by 1 desc`,
      [req.auth.orgId, id],
    );
    return {
      student: { id: student.id, name: student.name, currentClassGroupId: student.class_group_id },
      history,
      transfers,
      paymentsByClass: payments.map((p) => ({ ...p, amount: Number(p.amount) })),
      note: '收款时写入 payment.class_group_id 快照，转班后历史毛利仍归属原班级',
    };
  });

  // ------------------------------------------------------- 定时简报执行记录（ops 侧入口）
  app.get('/api/ops/digest-runs', { preHandler: app.authenticate }, async (req) => {
    if (!req.auth.permissions.has('report:read')) throw new ForbiddenError('PERM_DENIED', '只有管理员/校长可以查看简报执行记录');
    const rows = await query<any>(
      `select id, trigger, status, users, sent, skipped, failed, started_at, finished_at, detail
       from digest_run order by started_at desc limit 20`,
    );
    return { items: rows };
  });

  app.post('/api/ops/digest-runs/:id/retry', { preHandler: app.authenticate }, async (req) => {
    if (!req.auth.permissions.has('report:read')) throw new ForbiddenError('PERM_DENIED', '只有管理员/校长可以重跑简报');
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const result = await retryDigestRun(id);
    if (!result) throw new NotFoundError('简报运行记录不存在');
    await log(req, 'ops.digest.retry', 'digest_run', id, result as Record<string, unknown>);
    return result;
  });

  // ------------------------------------------------------- 转班执行时写历史（供终审执行器复用）
  app.post('/api/ops/students/:id/class-history', { preHandler: app.authenticate }, async (req) => {
    requirePermission(req.auth, 'student:update');
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const body = z.object({ classGroupId: z.string().uuid(), reason: z.string().max(100).optional() }).parse(req.body ?? {});
    const student = (await query<any>(`select * from student where org_id=$1 and id=$2`, [req.auth.orgId, id]))[0];
    if (!student) throw new NotFoundError('学员不存在');
    const klass = (await query<any>(`select * from class_group where org_id=$1 and id=$2`, [req.auth.orgId, body.classGroupId]))[0];
    if (!klass) throw new NotFoundError('目标班级不存在');
    await withTx(async (tx) => {
      await closeClassHistory(tx, req.auth.orgId, id, body.reason ?? '手工转班');
      await tx.query(
        `insert into student_class_history (org_id, student_id, class_group_id, reason, created_by)
         values ($1,$2,$3,$4,$5)`,
        [req.auth.orgId, id, body.classGroupId, body.reason ?? '手工转班', req.auth.userId],
      );
      await tx.query(`update student set class_group_id=$1, updated_at=now() where id=$2 and org_id=$3`, [body.classGroupId, id, req.auth.orgId]);
      await tx.query(`update student_course set class_group_id=$1 where org_id=$2 and student_id=$3 and status='active'`, [body.classGroupId, req.auth.orgId, id]);
    });
    await log(req, 'ops.student.class_change', 'student', id, { from: student.class_group_id, to: body.classGroupId });
    return { ok: true, studentId: id, fromClassGroupId: student.class_group_id, toClassGroupId: body.classGroupId };
  });
}

/** 关闭当前打开的班级归属区间（转班前调用） */
export async function closeClassHistory(
  tx: { query<T = any>(sql: string, params?: unknown[]): Promise<T[]> },
  orgId: string,
  studentId: string,
  reason: string,
) {
  await tx.query(
    `update student_class_history set ended_at=now(), reason=coalesce(reason,$1)
     where org_id=$2 and student_id=$3 and ended_at is null`,
    [reason, orgId, studentId],
  );
}
