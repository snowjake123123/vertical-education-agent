import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { query, withTx } from '../../db/client';
import type { AuthContext } from '../../shared/permissions';
import { ConflictError, ForbiddenError, NotFoundError } from '../../shared/errors';
import { Params, scopeFragment } from '../../shared/scope-sql';
import { auditRest, requirePermission } from './service';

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

async function scopedStudent(auth: AuthContext, studentId: string) {
  const p = new Params();
  const rows = await query<any>(
    `select s.* from student s where ${scopeFragment('student', 's', auth, p)} and s.id=${p.add(studentId)} limit 1`,
    p.values,
  );
  if (!rows[0]) throw new ForbiddenError('SCOPE_DENIED', '学员不在你的数据范围内');
  return rows[0];
}

async function defaultTemplate(db: { query<T = any>(sql: string, params?: unknown[]): Promise<T[]> }, orgId: string) {
  const rows = await db.query<any>(`select * from contract_template where org_id=$1 order by created_at limit 1`, [orgId]);
  return rows[0] ?? null;
}

function mapContract(c: any) {
  return {
    id: c.id,
    studentId: c.student_id,
    studentName: c.student_name,
    title: c.title,
    totalAmount: Number(c.total_amount),
    totalLessons: Number(c.total_lessons),
    startDate: c.start_date,
    endDate: c.end_date,
    status: c.status,
    signedAt: c.signed_at,
    signedBy: c.signed_by,
    orderId: c.order_id,
    source: c.source,
    terms: c.terms,
  };
}

export function registerClosureRoutes(app: FastifyInstance) {
  // ---------------------------------------------------------------- 合同
  app.get('/api/ops/contracts', { preHandler: app.authenticate }, async (req) => {
    requirePermission(req.auth, 'contract:read');
    const qs = z.object({ status: z.enum(['draft', 'signed', 'expired', 'terminated']).optional(), studentId: z.string().uuid().optional() }).parse(req.query ?? {});
    const p = new Params();
    const where = [scopeFragment('student', 's', req.auth, p)];
    if (qs.status) where.push(`c.status=${p.add(qs.status)}`);
    if (qs.studentId) where.push(`c.student_id=${p.add(qs.studentId)}`);
    const rows = await query<any>(
      `select c.*, s.name as student_name from student_contract c join student s on s.id=c.student_id
       where ${where.join(' and ')} order by c.created_at desc limit 100`,
      p.values,
    );
    return { items: rows.map(mapContract) };
  });

  app.post('/api/ops/contracts', { preHandler: app.authenticate }, async (req) => {
    requirePermission(req.auth, 'contract:create');
    const body = z
      .object({
        studentId: z.string().uuid(),
        title: z.string().min(2).max(80).optional(),
        totalAmount: z.coerce.number().min(0).optional(),
        totalLessons: z.coerce.number().int().min(0).optional(),
        startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        templateId: z.string().uuid().optional(),
        orderId: z.string().uuid().optional(),
        terms: z.string().max(4000).optional(),
        signNow: z.boolean().default(false),
      })
      .parse(req.body ?? {});
    const student = await scopedStudent(req.auth, body.studentId);
    const template = body.templateId
      ? (await query<any>(`select * from contract_template where org_id=$1 and id=$2`, [req.auth.orgId, body.templateId]))[0]
      : await defaultTemplate({ query }, req.auth.orgId);
    let amount = body.totalAmount;
    let lessons = body.totalLessons;
    let order: any = null;
    if (body.orderId) {
      order = (await query<any>(`select * from enrollment_order where org_id=$1 and id=$2 and student_id=$3`, [req.auth.orgId, body.orderId, body.studentId]))[0];
      if (!order) throw new NotFoundError('关联订单不存在或不属于该学员');
      amount = amount ?? Number(order.final_amount);
      if (lessons === undefined && order.plan_id) {
        const plan = (await query<any>(`select lessons from charge_plan where id=$1`, [order.plan_id]))[0];
        lessons = plan ? Number(plan.lessons) : undefined;
      }
    }
    if (amount === undefined) {
      const latest = (
        await query<any>(`select final_amount from enrollment_order where org_id=$1 and student_id=$2 order by created_at desc limit 1`, [req.auth.orgId, body.studentId])
      )[0];
      amount = latest ? Number(latest.final_amount) : 0;
    }
    if (lessons === undefined) {
      const sc = (
        await query<any>(`select total_lessons from student_course where org_id=$1 and student_id=$2 order by created_at desc limit 1`, [req.auth.orgId, body.studentId])
      )[0];
      lessons = sc ? Number(sc.total_lessons) : 0;
    }
    const rows = await query<any>(
      `insert into student_contract (org_id, student_id, template_id, title, total_amount, total_lessons,
         start_date, end_date, status, signed_at, signed_by, terms, created_by, order_id, source)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'manual') returning *`,
      [
        req.auth.orgId,
        body.studentId,
        template?.id ?? null,
        body.title ?? `${student.name}培训服务合同`,
        amount,
        lessons,
        body.startDate ?? new Date().toISOString().slice(0, 10),
        body.endDate ?? new Date(Date.now() + 365 * 86400_000).toISOString().slice(0, 10),
        body.signNow ? 'signed' : 'draft',
        body.signNow ? new Date().toISOString() : null,
        body.signNow ? `${req.auth.name}（机构代签）` : null,
        body.terms ?? template?.content ?? null,
        req.auth.userId,
        body.orderId ?? null,
      ],
    );
    if (body.orderId) {
      await query(`update enrollment_order set contract_id=$1 where org_id=$2 and id=$3`, [rows[0].id, req.auth.orgId, body.orderId]);
    }
    await log(req, 'contract.create', 'contract', rows[0].id, { studentId: body.studentId, amount, lessons, signed: body.signNow });
    return { ...mapContract({ ...rows[0], student_name: student.name }), boundary: '电子签名为落库留痕，第三方 CA 签章属于外部依赖' };
  });

  app.post('/api/ops/contracts/:id/sign', { preHandler: app.authenticate }, async (req) => {
    requirePermission(req.auth, 'contract:create');
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const rows = await query<any>(`select * from student_contract where org_id=$1 and id=$2`, [req.auth.orgId, id]);
    const c = rows[0];
    if (!c) throw new NotFoundError('合同不存在');
    if (c.status === 'signed') return { ok: true, id, status: 'signed', signedAt: c.signed_at, signedBy: c.signed_by, replayed: true };
    await scopedStudent(req.auth, c.student_id);
    const signedAt = new Date().toISOString();
    const signedBy = `${req.auth.name}（机构）`;
    await query(`update student_contract set status='signed', signed_at=$1, signed_by=$2 where id=$3 and org_id=$4`, [signedAt, signedBy, id, req.auth.orgId]);
    await log(req, 'contract.sign', 'contract', id, { studentId: c.student_id, signedBy });
    return { ok: true, id, status: 'signed', signedAt, signedBy };
  });

  // ---------------------------------------------------------------- 试听转学员
  app.post('/api/ops/trials/:id/convert', { preHandler: app.authenticate }, async (req) => {
    requirePermission(req.auth, 'student:create');
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const body = z
      .object({ classGroupId: z.string().uuid().optional(), planId: z.string().uuid().optional(), title: z.string().max(80).optional() })
      .parse(req.body ?? {});
    const result = await convertTrial(req.auth, id, body);
    await log(req, 'trial.convert', 'trial', id, result);
    return result;
  });

  // ---------------------------------------------------------------- 两级审批提交
  app.post('/api/ops/approvals', { preHandler: app.authenticate }, async (req) => {
    requirePermission(req.auth, 'finance:create');
    const body = z
      .object({
        rtype: z.enum(['refund', 'discount', 'transfer', 'price_adjust']),
        payload: z.record(z.any()),
        campusId: z.string().uuid().optional(),
      })
      .parse(req.body ?? {});
    let campusId = body.campusId ?? null;
    const studentId = body.payload?.studentId as string | undefined;
    if (studentId) {
      const student = await scopedStudent(req.auth, studentId);
      campusId = campusId ?? student.campus_id;
    }
    if (!campusId) throw new ConflictError('审批单缺少校区');
    const rows = await query<any>(
      `insert into approval_request (org_id, campus_id, rtype, payload, status, requested_by)
       values ($1,$2,$3,$4,'pending_campus',$5) returning *`,
      [req.auth.orgId, campusId, body.rtype, JSON.stringify(body.payload ?? {}), req.auth.userId],
    );
    await log(req, 'ops.approval.create', 'finance', rows[0].id, { rtype: body.rtype, campusId });
    return rows[0];
  });
}

export interface ConvertOptions {
  classGroupId?: string;
  planId?: string;
  title?: string;
}

/** 试听转学员：待试听/已到访均可转，幂等；真实创建学员、课时、账单、合同并回写试听 */
export async function convertTrial(auth: AuthContext, trialId: string, opts: ConvertOptions) {
  return withTx(async (tx) => {
    const trial = (await tx.query<any>(`select * from trial where org_id=$1 and id=$2`, [auth.orgId, trialId]))[0];
    if (!trial) throw new NotFoundError('试听记录不存在');
    const existing = (
      await tx.query<any>(`select * from student where org_id=$1 and source_trial_id=$2 limit 1`, [auth.orgId, trialId])
    )[0];
    if (existing) {
      return {
        ok: true,
        replayed: true,
        trialId,
        studentId: existing.id,
        studentName: existing.name,
        message: '该试听已转过学员，返回已有学员',
      };
    }
    if (!['booked', 'confirmed', 'attended'].includes(trial.status)) {
      throw new ConflictError(`试听状态为「${trial.status}」，只有待试听/已确认/已到访可以转学员`);
    }
    if (!['org', 'campus', 'own'].includes(auth.scope) && auth.roleKey !== 'teacher') {
      throw new ForbiddenError('SCOPE_DENIED', '无权转换该试听');
    }

    let student = (
      await tx.query<any>(
        `select * from student where org_id=$1 and name=$2 and coalesce(parent_phone,'')=coalesce($3,'') limit 1`,
        [auth.orgId, trial.student_name, trial.parent_phone],
      )
    )[0];
    let createdStudent = false;
    if (!student) {
      const parentUser = trial.parent_phone
        ? (await tx.query<any>(`select id from app_user where org_id=$1 and phone=$2 and status='active' limit 1`, [auth.orgId, trial.parent_phone]))[0]
        : null;
      const classGroupId =
        opts.classGroupId ??
        (
          await tx.query<any>(
            `select id from class_group where org_id=$1 and campus_id=$2 and course_id=$3 and status='active' order by created_at limit 1`,
            [auth.orgId, trial.campus_id, trial.course_id],
          )
        )[0]?.id ??
        null;
      const rows = await tx.query<any>(
        `insert into student (org_id, campus_id, name, parent_name, parent_phone, parent_user_id, lead_id,
           source_trial_id, class_group_id, status, enrolled_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,'active',current_date) returning *`,
        [auth.orgId, trial.campus_id, trial.student_name, trial.parent_name, trial.parent_phone, parentUser?.id ?? null, trial.lead_id, trialId, classGroupId],
      );
      student = rows[0];
      createdStudent = true;
    } else {
      await tx.query(
        `update student set source_trial_id=coalesce(source_trial_id,$1), lead_id=coalesce(lead_id,$2),
           class_group_id=coalesce(class_group_id,$3), updated_at=now() where id=$4 and org_id=$5`,
        [trialId, trial.lead_id, opts.classGroupId ?? null, student.id, auth.orgId],
      );
      student = { ...student, source_trial_id: trialId };
    }

    const plan = opts.planId
      ? (await tx.query<any>(`select * from charge_plan where org_id=$1 and id=$2 and status='active'`, [auth.orgId, opts.planId]))[0]
      : (
          await tx.query<any>(
            `select * from charge_plan where org_id=$1 and course_id=$2 and status='active' order by lessons limit 1`,
            [auth.orgId, trial.course_id],
          )
        )[0];
    const course = trial.course_id
      ? (await tx.query<any>(`select * from course where org_id=$1 and id=$2`, [auth.orgId, trial.course_id]))[0]
      : null;
    const amount = plan ? Number(plan.price) : Number(course?.price ?? 0);
    const lessons = plan ? Number(plan.lessons) : 30;

    const billId = (
      await tx.query<any>(
        `insert into finance_bill (org_id, student_id, title, amount_due, status, due_date, created_by)
         values ($1,$2,$3,$4,'unpaid',current_date+7,$5) returning id`,
        [auth.orgId, student.id, `${opts.title ?? '试听转报名'} · ${course?.name ?? '课程'} ${lessons} 课时`, amount, auth.userId],
      )
    )[0].id;

    const orderId = (
      await tx.query<any>(
        `insert into enrollment_order (org_id, student_id, course_id, plan_id, title, amount, final_amount, status, bill_id, created_by)
         values ($1,$2,$3,$4,$5,$6,$6,'pending',$7,$8) returning id`,
        [auth.orgId, student.id, trial.course_id, plan?.id ?? null, opts.title ?? '试听转报名', amount, billId, auth.userId],
      )
    )[0].id;

    const contractId = (
      await tx.query<any>(
        `insert into student_contract (org_id, student_id, template_id, title, total_amount, total_lessons,
           start_date, end_date, status, terms, created_by, order_id, source)
         values ($1,$2,$3,$4,$5,$6,current_date,current_date+365,'draft',$7,$8,$9,'trial_convert') returning id`,
        [
          auth.orgId,
          student.id,
          (await defaultTemplate(tx, auth.orgId))?.id ?? null,
          `${student.name}培训服务合同`,
          amount,
          lessons,
          '由试听转化生成，待家长签署',
          auth.userId,
          orderId,
        ],
      )
    )[0].id;
    await tx.query(`update enrollment_order set contract_id=$1 where id=$2`, [contractId, orderId]);

    const existingCourse = (
      await tx.query<any>(`select id from student_course where org_id=$1 and student_id=$2 and course_id=$3 and status='active' limit 1`, [
        auth.orgId,
        student.id,
        trial.course_id,
      ])
    )[0];
    if (!existingCourse) {
      await tx.query(
        `insert into student_course (org_id, student_id, course_id, class_group_id, total_lessons, used_lessons, remaining_lessons, expires_at, status)
         values ($1,$2,$3,$4,$5,0,$5,current_date+365,'active')`,
        [auth.orgId, student.id, trial.course_id, opts.classGroupId ?? student.class_group_id ?? null, lessons],
      );
    }

    await tx.query(
      `update trial set status='converted',
         feedback=jsonb_set(coalesce(feedback,'{}'::jsonb),'{converted}', $1::jsonb, true),
         updated_at=now() where id=$2 and org_id=$3`,
      [JSON.stringify({ studentId: student.id, billId, orderId, contractId, at: new Date().toISOString() }), trialId, auth.orgId],
    );
    if (trial.lead_id) {
      await tx.query(`update lead set status='converted', updated_at=now() where org_id=$1 and id=$2`, [auth.orgId, trial.lead_id]);
    }
    return {
      ok: true,
      replayed: false,
      trialId,
      studentId: student.id,
      studentName: student.name,
      createdStudent,
      classGroupId: student.class_group_id ?? null,
      courseId: trial.course_id,
      planId: plan?.id ?? null,
      amount,
      lessons,
      billId,
      orderId,
      contractId,
      contractStatus: 'draft',
      message: '试听已转学员：学员、合同、账单、课时均已创建',
    };
  });
}
