import crypto from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { query, withTx } from '../../db/client';
import type { AuthContext } from '../../shared/permissions';
import { ForbiddenError, NotFoundError, ConflictError, AppError } from '../../shared/errors';
import { maskPhone } from '../../shared/text';
import { getTool } from '../../agent/tools/registry';
import { auditRest, checkinToken, opsOverview, PUBLIC_BASE_URL, qrSvg, recordChange, requirePermission, verifyApiKey } from './service';
import { EVENT_CATALOG } from '../push/webhook';
import { env } from '../../config/env';
import { completeWithLlm } from '../../agent/llm/provider';
import { resolveLlmConfig } from '../../agent/llm/config';

function guard(auth: AuthContext, code: string) {
  requirePermission(auth, code);
}

async function log(req: FastifyRequest, action: string, resourceType: string, resourceId?: string | null, after?: Record<string, unknown> | null) {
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

async function parentStudent(auth: AuthContext, studentId?: string) {
  const rows = await query<any>(
    `select * from student where org_id=$1 and parent_user_id=$2 ${studentId ? 'and id=$3' : ''} order by created_at limit 1`,
    studentId ? [auth.orgId, auth.userId, studentId] : [auth.orgId, auth.userId],
  );
  if (!rows[0]) throw new ForbiddenError('SCOPE_DENIED', '只能查看本人子女的数据');
  return rows[0];
}

/** 终审通过后的下游执行器：退款/折扣/调价/转班真正生效并返回执行明细 */
async function applyApprovalEffect(tx: { query<T = any>(sql: string, params?: unknown[]): Promise<T[]> }, auth: AuthContext, a: any) {
  let payload: Record<string, any> = {};
  try {
    payload = typeof a.payload === 'string' ? JSON.parse(a.payload) : (a.payload ?? {});
  } catch {
    payload = {};
  }
  const studentId: string | null = payload.studentId ?? null;
  if (!studentId) return { applied: false, reason: '审批 payload 缺少 studentId' };
  const student = (await tx.query<any>(`select * from student where org_id=$1 and id=$2`, [auth.orgId, studentId]))[0];
  if (!student) return { applied: false, reason: '学员不存在' };

  if (a.rtype === 'refund') {
    const amount = Number(payload.amount ?? 0);
    if (!(amount > 0)) throw new ConflictError('退款金额无效');
    let billId: string | null = payload.billId ?? null;
    if (billId) {
      const bill = (await tx.query<any>(`select * from finance_bill where org_id=$1 and id=$2 and student_id=$3`, [auth.orgId, billId, studentId]))[0];
      if (!bill) throw new NotFoundError('关联账单不存在');
      if (Number(bill.amount_paid) <= 0) throw new ConflictError('该账单尚未收款，不能退款');
      if (amount > Number(bill.amount_paid)) throw new ConflictError('退款金额超过账单已收金额');
      const nextPaid = Number(bill.amount_paid) - amount;
      await tx.query(
        `update finance_bill set amount_paid=$1,
           status=case when $1::numeric <= 0 then 'refunded' when $1::numeric < amount_due then 'partial' else 'paid' end,
           updated_at=now() where id=$2 and org_id=$3`,
        [nextPaid, billId, auth.orgId],
      );
      await tx.query(
        `update enrollment_order set paid_amount=greatest(0, paid_amount-$1),
           status=case when paid_amount-$1 <= 0 then 'cancelled'
                       when paid_amount-$1 < final_amount then 'partial' else 'paid' end
         where org_id=$2 and bill_id=$3`,
        [amount, auth.orgId, billId],
      );
    }
    await tx.query(
      `insert into payment (org_id, student_id, bill_id, direction, amount, method, operator_id, note)
       values ($1,$2,$3,'refund',$4,'other',$5,'集团终审退款生效')`,
      [auth.orgId, studentId, billId, amount, auth.userId],
    );
    return { applied: true, rtype: 'refund', amount, billId };
  }

  if (a.rtype === 'discount' || a.rtype === 'price_adjust') {
    const bill = payload.billId
      ? (await tx.query<any>(`select * from finance_bill where org_id=$1 and id=$2 and student_id=$3`, [auth.orgId, payload.billId, studentId]))[0]
      : (
          await tx.query<any>(
            `select * from finance_bill where org_id=$1 and student_id=$2 and status in ('unpaid','partial')
             order by due_date asc nulls last limit 1`,
            [auth.orgId, studentId],
          )
        )[0];
    if (!bill) throw new ConflictError('该学员没有可调整的账单');
    const nextDue =
      a.rtype === 'price_adjust'
        ? payload.newAmount !== undefined
          ? Number(payload.newAmount)
          : Math.max(0, Number(bill.amount_due) + Number(payload.amountDelta ?? 0))
        : Math.max(0, Number(bill.amount_due) - Number(payload.amount ?? 0));
    if (!(nextDue >= 0)) throw new ConflictError('调整后金额无效');
    await tx.query(
      `update finance_bill set amount_due=$1,
         status=case when amount_paid >= $1::numeric then 'paid' when amount_paid > 0 then 'partial' else 'unpaid' end,
         updated_at=now() where id=$2 and org_id=$3`,
      [nextDue, bill.id, auth.orgId],
    );
    return { applied: true, rtype: a.rtype, billId: bill.id, fromAmount: Number(bill.amount_due), toAmount: nextDue };
  }

  const toClassGroupId = payload.toClassGroupId ?? null;
  if (!toClassGroupId) throw new ConflictError('转班审批缺少 toClassGroupId');
  const klass = (await tx.query<any>(`select * from class_group where org_id=$1 and id=$2`, [auth.orgId, toClassGroupId]))[0];
  if (!klass) throw new NotFoundError('目标班级不存在');
  const priceDiff = Number(payload.priceDiff ?? 0);
  let billId: string | null = null;
  if (priceDiff > 0) {
    billId = (
      await tx.query<any>(
        `insert into finance_bill (org_id, student_id, title, amount_due, status, due_date, created_by)
         values ($1,$2,$3,$4,'unpaid',current_date+7,$5) returning id`,
        [auth.orgId, studentId, `集团审批转班补差价 → ${klass.name}`, priceDiff, auth.userId],
      )
    )[0].id;
  }
  await tx.query(
    `insert into transfer_record (org_id, student_id, from_class_group_id, to_class_group_id, price_diff, bill_id, status, created_by)
     values ($1,$2,$3,$4,$5,$6,'done',$7)`,
    [auth.orgId, studentId, student.class_group_id, toClassGroupId, priceDiff, billId, auth.userId],
  );
  // 转班历史：关闭原班级区间并写入新班级，历史毛利按收款时的班级快照追溯
  await tx.query(
    `update student_class_history set ended_at=now(), reason=coalesce(reason,'集团终审转班')
     where org_id=$1 and student_id=$2 and ended_at is null`,
    [auth.orgId, studentId],
  );
  await tx.query(
    `insert into student_class_history (org_id, student_id, class_group_id, reason, created_by)
     values ($1,$2,$3,'集团终审转班',$4)`,
    [auth.orgId, studentId, toClassGroupId, auth.userId],
  );
  await tx.query(`update student set class_group_id=$1, updated_at=now() where id=$2 and org_id=$3`, [toClassGroupId, studentId, auth.orgId]);
  await tx.query(`update student_course set class_group_id=$1 where org_id=$2 and student_id=$3 and status='active'`, [toClassGroupId, auth.orgId, studentId]);
  return { applied: true, rtype: 'transfer', toClassGroupId, priceDiff, billId };
}

export function registerExtendedOpsRoutes(app: FastifyInstance) {
  // ============================================================ 教学教务
  app.get('/api/ops/lesson-plans', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'course:read');
    const kw = typeof (req.query as any)?.keyword === 'string' ? `%${(req.query as any).keyword}%` : null;
    const rows = await query<any>(
      `select lp.*, co.name as course_name, u.name as author_name from lesson_plan lp
       left join course co on co.id=lp.course_id left join app_user u on u.id=lp.created_by
       where lp.org_id=$1 ${kw ? 'and (lp.title ilike $2 or lp.content ilike $2)' : ''}
       order by lp.created_at desc limit 100`,
      kw ? [req.auth.orgId, kw] : [req.auth.orgId],
    );
    return { items: rows };
  });

  app.post('/api/ops/lesson-plans', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'comment:create');
    const body = z
      .object({ title: z.string().min(2).max(60), content: z.string().min(5).max(4000), courseId: z.string().uuid().optional(), tags: z.array(z.string().max(12)).max(6).default([]) })
      .parse(req.body ?? {});
    const rows = await query<{ id: string }>(
      `insert into lesson_plan (org_id, course_id, title, content, tags, created_by)
       values ($1,$2,$3,$4,$5,$6) returning id`,
      [req.auth.orgId, body.courseId ?? null, body.title, body.content, `{${body.tags.map((t) => `"${t.replace(/"/g, '')}"`).join(',')}}`, req.auth.userId],
    );
    await log(req, 'academic.lesson_plan.create', 'course', rows[0].id, { title: body.title });
    return { id: rows[0].id, ...body };
  });

  app.get('/api/ops/homework', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'comment:read');
    const rows = await query<any>(
      `select h.*, cg.name as class_name, co.name as course_name,
              (select count(*)::int from homework_submission hs where hs.homework_id=h.id) as submitted,
              (select count(*)::int from homework_submission hs where hs.homework_id=h.id and hs.status='graded') as graded,
              (select count(*)::int from student s where s.class_group_id=h.class_group_id and s.status='active') as student_count
       from homework h
       left join class_group cg on cg.id=h.class_group_id left join course co on co.id=h.course_id
       where h.org_id=$1 order by h.created_at desc limit 100`,
      [req.auth.orgId],
    );
    const submissions = await query<any>(
      `select hs.*, s.name as student_name from homework_submission hs join student s on s.id=hs.student_id
       where hs.org_id=$1 order by hs.submitted_at desc limit 200`,
      [req.auth.orgId],
    );
    return { items: rows, submissions };
  });

  app.post('/api/ops/homework', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'comment:create');
    const body = z
      .object({
        classGroupId: z.string().uuid(),
        title: z.string().min(2).max(60),
        content: z.string().min(2).max(2000),
        dueAt: z.string().datetime({ offset: true }).optional(),
        scheduleId: z.string().uuid().optional(),
      })
      .parse(req.body ?? {});
    const cls = await query<any>(`select * from class_group where org_id=$1 and id=$2`, [req.auth.orgId, body.classGroupId]);
    if (!cls[0]) throw new NotFoundError('班级不存在');
    const rows = await query<any>(
      `insert into homework (org_id, campus_id, class_group_id, course_id, schedule_id, title, content, due_at, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning *`,
      [
        req.auth.orgId,
        cls[0].campus_id,
        body.classGroupId,
        cls[0].course_id,
        body.scheduleId ?? null,
        body.title,
        body.content,
        body.dueAt ?? null,
        req.auth.userId,
      ],
    );
    const count = await query<any>(`select count(*)::int as c from student where org_id=$1 and class_group_id=$2 and status='active'`, [
      req.auth.orgId,
      body.classGroupId,
    ]);
    const parents = await query<any>(
      `select parent_user_id from student where org_id=$1 and class_group_id=$2 and status='active' and parent_user_id is not null`,
      [req.auth.orgId, body.classGroupId],
    );
    for (const p of parents) {
      await query(
        `insert into notification (org_id, user_id, kind, title, body, payload, channel, dedupe_key)
         values ($1,$2,'homework',$3,$4,$5,'in_app',$6) on conflict do nothing`,
        [req.auth.orgId, p.parent_user_id, '新作业', `${body.title}，请在 ${body.dueAt ? new Date(body.dueAt).toLocaleString('zh-CN') : '约定时间'} 前提交`, JSON.stringify({ homeworkId: rows[0].id }), `homework:${rows[0].id}:${p.parent_user_id}`],
      );
    }
    await log(req, 'academic.homework.create', 'homework', rows[0].id, { classGroupId: body.classGroupId, students: count[0]?.c ?? 0 });
    return { ...rows[0], assignedStudents: count[0]?.c ?? 0 };
  });

  app.post('/api/ops/homework/:id/grade', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'comment:create');
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const body = z
      .object({ studentId: z.string().uuid(), score: z.coerce.number().int().min(0).max(100), feedback: z.string().min(1).max(500) })
      .parse(req.body ?? {});
    const hw = await query<any>(`select * from homework where org_id=$1 and id=$2`, [req.auth.orgId, id]);
    if (!hw[0]) throw new NotFoundError('作业不存在');
    const rows = await query<any>(
      `update homework_submission set status='graded', score=$1, feedback=$2, graded_at=now(), graded_by=$3
       where homework_id=$4 and student_id=$5 and org_id=$6 returning *`,
      [body.score, body.feedback, req.auth.userId, id, body.studentId, req.auth.orgId],
    );
    if (!rows[0]) throw new NotFoundError('该学员尚未提交作业');
    const parent = await query<any>(`select parent_user_id, name from student where id=$1`, [body.studentId]);
    if (parent[0]?.parent_user_id) {
      await query(
        `insert into notification (org_id, user_id, kind, title, body, payload, channel, dedupe_key)
         values ($1,$2,'homework',$3,$4,$5,'in_app',$6) on conflict do nothing`,
        [req.auth.orgId, parent[0].parent_user_id, '作业批改完成', `${hw[0].title} 得分 ${body.score}，评语：${body.feedback}`, JSON.stringify({ homeworkId: id }), `hw-grade:${id}:${body.studentId}`],
      );
    }
    await log(req, 'academic.homework.grade', 'homework', id, { studentId: body.studentId, score: body.score });
    return { ok: true, submission: rows[0] };
  });

  app.get('/api/ops/assessments', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'comment:read');
    const rows = await query<any>(
      `select a.*, s.name as student_name, co.name as course_name from assessment a
       join student s on s.id=a.student_id left join course co on co.id=a.course_id
       where a.org_id=$1 order by a.created_at desc limit 100`,
      [req.auth.orgId],
    );
    return { items: rows };
  });

  app.post('/api/ops/assessments', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'comment:create');
    const body = z
      .object({
        studentId: z.string().uuid(),
        courseId: z.string().uuid().optional(),
        title: z.string().min(2).max(60),
        score: z.coerce.number().min(0).max(150),
        fullScore: z.coerce.number().min(1).default(100),
        weakPoints: z.string().max(200).default(''),
        report: z.string().max(1000).optional(),
      })
      .parse(req.body ?? {});
    const rate = body.score / body.fullScore;
    const report =
      body.report ??
      `得分 ${body.score}/${body.fullScore}。${rate >= 0.85 ? '整体掌握良好' : rate >= 0.6 ? '基础尚可，需要针对薄弱点巩固' : '基础薄弱，建议降低难度并增加练习'}。薄弱点：${body.weakPoints || '待老师补充'}。`;
    const rows = await query<any>(
      `insert into assessment (org_id, student_id, course_id, title, score, full_score, weak_points, report, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning *`,
      [req.auth.orgId, body.studentId, body.courseId ?? null, body.title, body.score, body.fullScore, body.weakPoints || null, report, req.auth.userId],
    );
    const parent = await query<any>(`select parent_user_id from student where id=$1`, [body.studentId]);
    if (parent[0]?.parent_user_id) {
      await query(
        `insert into notification (org_id, user_id, kind, title, body, payload, channel, dedupe_key)
         values ($1,$2,'assessment','学情测评报告已生成',$3,$4,'in_app',$5) on conflict do nothing`,
        [req.auth.orgId, parent[0].parent_user_id, report, JSON.stringify({ assessmentId: rows[0].id }), `assessment:${rows[0].id}`],
      );
    }
    await log(req, 'academic.assessment.create', 'student', body.studentId, { title: body.title, score: body.score });
    return rows[0];
  });

  app.get('/api/ops/questions', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'course:read');
    const rows = await query<any>(`select * from question where org_id=$1 order by knowledge_point, difficulty limit 200`, [req.auth.orgId]);
    return { items: rows };
  });

  app.post('/api/ops/questions', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'course:create');
    const body = z
      .object({
        courseId: z.string().uuid().optional(),
        knowledgePoint: z.string().min(1).max(30),
        qtype: z.enum(['choice', 'fill', 'solve']).default('choice'),
        content: z.string().min(3),
        answer: z.string().max(200).optional(),
        difficulty: z.coerce.number().int().min(1).max(5).default(2),
      })
      .parse(req.body ?? {});
    const rows = await query<any>(
      `insert into question (org_id, course_id, knowledge_point, qtype, content, answer, difficulty, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8) returning *`,
      [req.auth.orgId, body.courseId ?? null, body.knowledgePoint, body.qtype, body.content, body.answer ?? null, body.difficulty, req.auth.userId],
    );
    await log(req, 'academic.question.create', 'course', rows[0].id, { knowledgePoint: body.knowledgePoint });
    return rows[0];
  });

  app.post('/api/ops/exams/generate', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'course:read');
    const body = z
      .object({
        courseId: z.string().uuid().optional(),
        knowledgePoints: z.array(z.string().min(1)).min(1).max(6),
        count: z.coerce.number().int().min(1).max(30).default(6),
      })
      .parse(req.body ?? {});
    const rows = await query<any>(
      `select * from question where org_id=$1 and knowledge_point = any($2::text[])
       ${body.courseId ? 'and (course_id=$3 or course_id is null)' : ''}
       order by random() limit ${body.courseId ? '$4' : '$3'}`,
      body.courseId ? [req.auth.orgId, `{${body.knowledgePoints.join(',')}}`, body.courseId, body.count] : [req.auth.orgId, `{${body.knowledgePoints.join(',')}}`, body.count],
    );
    const html = `<html><head><meta charset="utf-8"><title>智能组卷</title><style>body{font-family:system-ui;max-width:760px;margin:32px auto;line-height:1.9}h1{font-size:20px}.q{margin:18px 0;padding-bottom:12px;border-bottom:1px dashed #ddd}</style></head><body><h1>${body.knowledgePoints.join(' / ')} 练习卷</h1><p>共 ${rows.length} 题 · 生成时间 ${new Date().toLocaleString('zh-CN')}</p>${rows.map((q, i) => `<div class="q"><b>${i + 1}. </b>${q.content}<div style="color:#94a3b8;font-size:12px;margin-top:6px">知识点：${q.knowledge_point} · 难度 ${q.difficulty}</div></div>`).join('')}<p style="margin-top:28px;color:#64748b">答案页：${rows.map((q, i) => `${i + 1}. ${q.answer ?? '略'}`).join('；')}</p></body></html>`;
    await log(req, 'academic.exam.generate', 'course', body.courseId ?? null, { count: rows.length, points: body.knowledgePoints });
    return { questions: rows, count: rows.length, printHtml: html };
  });

  // ============================================================ 课酬 / 盈利
  app.get('/api/ops/payroll', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'report:read');
    const month = String((req.query as any)?.month ?? new Date().toISOString().slice(0, 7));
    const rows = await query<any>(
      `select p.*, u.name as teacher_name from payroll_period p join app_user u on u.id=p.teacher_id
       where p.org_id=$1 and p.month=$2 order by u.name`,
      [req.auth.orgId, month],
    );
    return { month, items: rows };
  });

  app.post('/api/ops/payroll/generate', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'report:read');
    const body = z.object({ month: z.string().regex(/^\d{4}-\d{2}$/).optional(), rate: z.coerce.number().min(0).default(160) }).parse(req.body ?? {});
    const month = body.month ?? new Date().toISOString().slice(0, 7);
    const rows = await query<any>(
      `select t.id as teacher_id, count(a.id)::numeric as lessons
       from app_user t
       left join class_attendance a on a.teacher_id=t.id and a.status='present' and to_char(a.class_date,'YYYY-MM')=$2
       where t.org_id=$1 and exists (select 1 from user_role ur join app_role r on r.id=ur.role_id where ur.user_id=t.id and r.code='teacher')
       group by t.id`,
      [req.auth.orgId, month],
    );
    for (const r of rows) {
      await query(
        `insert into payroll_period (org_id, month, teacher_id, lessons, amount, status)
         values ($1,$2,$3,$4,$5,'draft')
         on conflict (org_id, month, teacher_id) do update set lessons=excluded.lessons, amount=excluded.amount`,
        [req.auth.orgId, month, r.teacher_id, Number(r.lessons), Number(r.lessons) * body.rate],
      );
    }
    const items = await query<any>(
      `select p.*, u.name as teacher_name from payroll_period p join app_user u on u.id=p.teacher_id where p.org_id=$1 and p.month=$2`,
      [req.auth.orgId, month],
    );
    await log(req, 'finance.payroll.generate', 'finance', null, { month, teachers: items.length });
    return { month, items };
  });

  app.get('/api/ops/profitability', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'report:read');
    const month = String((req.query as any)?.month ?? new Date().toISOString().slice(0, 7));
    const { computeClassProfit } = await import('./b4');
    return computeClassProfit(req.auth.orgId, month);
  });

  // ============================================================ 收费方案 / 订单 / 退费
  app.get('/api/ops/plans', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'finance:read');
    const rows = await query<any>(
      `select p.*, co.name as course_name from charge_plan p left join course co on co.id=p.course_id
       where p.org_id=$1 order by p.created_at desc`,
      [req.auth.orgId],
    );
    return { items: rows };
  });

  app.get('/api/ops/charge-items', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'finance:read');
    const rows = await query<any>(`select * from charge_item where org_id=$1 order by created_at desc`, [req.auth.orgId]);
    return { items: rows };
  });

  app.get('/api/ops/contract-templates', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'contract:read');
    const rows = await query<any>(
      `select id, name, version, is_active, left(content, 120) as excerpt, created_at
       from contract_template where org_id=$1 order by created_at desc`,
      [req.auth.orgId],
    );
    return { items: rows };
  });

  app.post('/api/ops/plans', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'finance:create');
    const body = z
      .object({
        name: z.string().min(2).max(50),
        courseId: z.string().uuid().optional(),
        mode: z.enum(['lesson_package', 'period', 'both']).default('lesson_package'),
        price: z.coerce.number().min(0),
        lessons: z.coerce.number().int().min(0).default(0),
        months: z.coerce.number().int().min(0).default(0),
      })
      .parse(req.body ?? {});
    const rows = await query<any>(
      `insert into charge_plan (org_id, course_id, name, mode, price, lessons, months)
       values ($1,$2,$3,$4,$5,$6,$7) returning *`,
      [req.auth.orgId, body.courseId ?? null, body.name, body.mode, body.price, body.lessons, body.months],
    );
    await log(req, 'finance.plan.create', 'finance', rows[0].id, { name: body.name, price: body.price });
    return rows[0];
  });

  app.get('/api/ops/orders', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'finance:read');
    const rows = await query<any>(
      `select o.*, s.name as student_name, co.name as course_name, b.amount_paid as bill_paid, b.status as bill_status
       from enrollment_order o join student s on s.id=o.student_id
       left join course co on co.id=o.course_id left join finance_bill b on b.id=o.bill_id
       where o.org_id=$1 order by o.created_at desc limit 100`,
      [req.auth.orgId],
    );
    return { items: rows };
  });

  app.post('/api/ops/orders', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'finance:create');
    const body = z
      .object({
        studentId: z.string().uuid(),
        courseId: z.string().uuid().optional(),
        planId: z.string().uuid().optional(),
        title: z.string().min(2).max(60),
        amount: z.coerce.number().min(0),
        discountAmount: z.coerce.number().min(0).default(0),
        discountLabel: z.string().max(30).optional(),
      })
      .parse(req.body ?? {});
    if (body.discountAmount > body.amount) throw new AppError('VALIDATION_FAILED', '优惠金额不能大于订单金额', 400);
    const finalAmount = Number((body.amount - body.discountAmount).toFixed(2));
    const result = await withTx(async (tx) => {
      const bill = await tx.query<{ id: string }>(
        `insert into finance_bill (org_id, student_id, title, amount_due, status, due_date, period_start, period_end, created_by)
         values ($1,$2,$3,$4,'unpaid',current_date+7,current_date,current_date+90,$5) returning id`,
        [req.auth.orgId, body.studentId, body.title, finalAmount, req.auth.userId],
      );
      const order = await tx.query<any>(
        `insert into enrollment_order (org_id, student_id, course_id, plan_id, title, amount, discount_amount, final_amount, status, discount_label, bill_id, created_by)
         values ($1,$2,$3,$4,$5,$6,$7,$8,'pending',$9,$10,$11) returning *`,
        [req.auth.orgId, body.studentId, body.courseId ?? null, body.planId ?? null, body.title, body.amount, body.discountAmount, finalAmount, body.discountLabel ?? null, bill[0].id, req.auth.userId],
      );
      return { order: order[0], billId: bill[0].id };
    });
    await log(req, 'finance.order.create', 'finance', result.order.id, { studentId: body.studentId, finalAmount, billId: result.billId });
    return { ...result.order, billId: result.billId };
  });

  app.get('/api/ops/refunds', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'finance:read');
    const rows = await query<any>(
      `select r.*, s.name as student_name, u.name as requester_name from refund_request r
       join student s on s.id=r.student_id left join app_user u on u.id=r.requested_by
       where r.org_id=$1 order by r.created_at desc`,
      [req.auth.orgId],
    );
    return { items: rows };
  });

  app.post('/api/ops/refunds', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'finance:create');
    const body = z
      .object({ studentId: z.string().uuid(), billId: z.string().uuid().optional(), amount: z.coerce.number().positive(), reason: z.string().max(200).optional() })
      .parse(req.body ?? {});
    const rows = await query<any>(
      `insert into refund_request (org_id, student_id, bill_id, amount, reason, status, requested_by)
       values ($1,$2,$3,$4,$5,'pending',$6) returning *`,
      [req.auth.orgId, body.studentId, body.billId ?? null, body.amount, body.reason ?? null, req.auth.userId],
    );
    await log(req, 'finance.refund.request', 'finance', rows[0].id, { studentId: body.studentId, amount: body.amount });
    return rows[0];
  });

  app.post('/api/ops/refunds/:id/approve', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'finance:create');
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const rows = await query<any>(`select * from refund_request where org_id=$1 and id=$2`, [req.auth.orgId, id]);
    const r = rows[0];
    if (!r) throw new NotFoundError('退费申请不存在');
    if (r.status !== 'pending') {
      if (r.status === 'refunded') return { ok: true, refundId: id, status: 'refunded', amount: Number(r.amount), replayed: true };
      throw new ConflictError('该退费申请已处理');
    }
    const amount = Number(r.amount);
    let bill: any = null;
    if (r.bill_id) {
      bill = (await query<any>(`select * from finance_bill where org_id=$1 and id=$2`, [req.auth.orgId, r.bill_id]))[0];
      if (!bill) throw new NotFoundError('退费关联账单不存在');
      if (Number(bill.amount_paid) <= 0) throw new ConflictError('该账单尚未收款，不能退款');
      if (amount > Number(bill.amount_paid)) throw new ConflictError('退款金额超过账单已收金额');
    }
    const result = await withTx(async (tx) => {
      await tx.query(`update refund_request set status='refunded', approved_by=$1, decided_at=now() where id=$2`, [req.auth.userId, id]);
      await tx.query(
        `insert into payment (org_id, student_id, bill_id, direction, amount, method, operator_id, note)
         values ($1,$2,$3,'refund',$4,'other',$5,'退费审批通过')`,
        [req.auth.orgId, r.student_id, r.bill_id, amount, req.auth.userId],
      );
      if (bill) {
        const nextPaid = Number(bill.amount_paid) - amount;
        await tx.query(
          `update finance_bill set amount_paid=$1,
             status=case when $1::numeric <= 0 then 'refunded' when $1::numeric < amount_due then 'partial' else 'paid' end,
             updated_at=now() where id=$2 and org_id=$3`,
          [nextPaid, bill.id, req.auth.orgId],
        );
        await tx.query(
          `update enrollment_order set paid_amount=greatest(0, paid_amount-$1),
             status=case when paid_amount-$1 <= 0 then 'cancelled'
                         when paid_amount-$1 < final_amount then 'partial' else 'paid' end
           where org_id=$2 and bill_id=$3`,
          [amount, req.auth.orgId, bill.id],
        );
      }

      // 回冲课时：优先按账单关联订单的课程/方案推导单价，其次按课程课时包
      const order = bill
        ? (await tx.query<any>(`select * from enrollment_order where org_id=$1 and bill_id=$2 limit 1`, [req.auth.orgId, bill.id]))[0]
        : null;
      const account = (
        await tx.query<any>(
          `select * from student_course where org_id=$1 and student_id=$2 and status='active'
             ${order?.course_id ? 'and course_id=$3' : ''}
           order by expires_at asc nulls last limit 1`,
          order?.course_id ? [req.auth.orgId, r.student_id, order.course_id] : [req.auth.orgId, r.student_id],
        )
      )[0];
      let unitPrice = 0;
      if (order?.plan_id) {
        const plan = (await tx.query<any>(`select price, lessons from charge_plan where id=$1`, [order.plan_id]))[0];
        if (plan && Number(plan.lessons) > 0) unitPrice = Number(plan.price) / Number(plan.lessons);
      }
      if (!unitPrice && account?.course_id) {
        const plan = (
          await tx.query<any>(`select price, lessons from charge_plan where org_id=$1 and course_id=$2 and status='active' order by lessons limit 1`, [
            req.auth.orgId,
            account.course_id,
          ])
        )[0];
        if (plan && Number(plan.lessons) > 0) unitPrice = Number(plan.price) / Number(plan.lessons);
        if (!unitPrice) {
          const course = (await tx.query<any>(`select price from course where org_id=$1 and id=$2`, [req.auth.orgId, account.course_id]))[0];
          if (course) unitPrice = Number(course.price) / 30;
        }
      }
      let refundedLessons = 0;
      if (account && unitPrice > 0) {
        const n = Math.min(Number(account.remaining_lessons), Math.floor(amount / unitPrice));
        if (n > 0) {
          await tx.query(
            `update student_course set used_lessons=greatest(0, used_lessons-$1),
               remaining_lessons=remaining_lessons-$1, updated_at=now() where id=$2`,
            [n, account.id],
          );
          await tx.query(
            `insert into lesson_consumption (org_id, student_id, student_course_id, lessons, type, note, created_by)
             values ($1,$2,$3,$4,'refund','退费审批通过，按金额回冲课时',$5)`,
            [req.auth.orgId, r.student_id, account.id, -n, req.auth.userId],
          );
          refundedLessons = n;
        }
      }
      return { refundedLessons, unitPrice: Number(unitPrice.toFixed(2)) };
    });
    await log(req, 'finance.refund.approve', 'finance', id, {
      amount,
      studentId: r.student_id,
      billId: r.bill_id,
      ...result,
    });
    return { ok: true, refundId: id, status: 'refunded', amount, billId: r.bill_id, ...result };
  });

  app.post('/api/ops/refunds/:id/reject', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'finance:create');
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const rows = await query<any>(`select * from refund_request where org_id=$1 and id=$2`, [req.auth.orgId, id]);
    if (!rows[0]) throw new NotFoundError('退费申请不存在');
    if (rows[0].status !== 'pending') throw new ConflictError('该退费申请已处理');
    await query(`update refund_request set status='rejected', approved_by=$1, decided_at=now() where id=$2`, [req.auth.userId, id]);
    await log(req, 'finance.refund.reject', 'finance', id, { amount: Number(rows[0].amount) });
    return { ok: true, refundId: id, status: 'rejected' };
  });

  app.get('/api/ops/receipts', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'finance:read');
    const rows = await query<any>(
      `select r.*, s.name as student_name from receipt r join student s on s.id=r.student_id
       where r.org_id=$1 order by r.created_at desc limit 100`,
      [req.auth.orgId],
    );
    return { items: rows };
  });

  app.post('/api/ops/receipts', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'finance:create');
    const body = z
      .object({ paymentId: z.string().uuid(), rtype: z.enum(['receipt', 'invoice']).default('receipt') })
      .parse(req.body ?? {});
    const pay = await query<any>(`select * from payment where org_id=$1 and id=$2`, [req.auth.orgId, body.paymentId]);
    if (!pay[0]) throw new NotFoundError('收款流水不存在');
    const no = `${body.rtype === 'invoice' ? 'INV' : 'RC'}${new Date().toISOString().slice(0, 10).replace(/-/g, '')}${String(Date.now()).slice(-5)}`;
    const rows = await query<any>(
      `insert into receipt (org_id, payment_id, student_id, no, rtype, amount, status)
       values ($1,$2,$3,$4,$5,$6,'issued') returning *`,
      [req.auth.orgId, body.paymentId, pay[0].student_id, no, body.rtype, pay[0].amount],
    );
    await log(req, 'finance.receipt.issue', 'finance', rows[0].id, { paymentId: body.paymentId, no });
    return rows[0];
  });

  app.get('/api/ops/reminders', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'finance:read');
    const ov = await opsOverview(req.auth);
    const unpaid = await query<any>(
      `select b.id, s.name as student_name, b.title, b.amount_due, b.amount_paid, b.due_date,
              (b.amount_due-b.amount_paid) as outstanding
       from finance_bill b join student s on s.id=b.student_id
       where b.org_id=$1 and b.status in ('unpaid','partial')
       order by b.due_date asc limit 50`,
      [req.auth.orgId],
    );
    return { arrears: unpaid, lowLessons: ov.lowLessons, expiringContracts: ov.expiringContracts };
  });

  // ============================================================ 家校互动
  app.get('/api/ops/messages', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'comment:read');
    const rows = await query<any>(
      `select m.*, s.name as student_name, u.name as replied_name from parent_message m
       join student s on s.id=m.student_id left join app_user u on u.id=m.replied_by
       where m.org_id=$1 order by m.created_at desc limit 100`,
      [req.auth.orgId],
    );
    return { items: rows };
  });

  app.post('/api/ops/messages/:id/reply', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'comment:create');
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const { content } = z.object({ content: z.string().min(1).max(1000) }).parse(req.body ?? {});
    const msg = await query<any>(`select * from parent_message where org_id=$1 and id=$2`, [req.auth.orgId, id]);
    if (!msg[0]) throw new NotFoundError('消息不存在');
    await withTx(async (tx) => {
      await tx.query(`update parent_message set status='replied', replied_by=$1 where id=$2`, [req.auth.userId, id]);
      await tx.query(
        `insert into parent_message (org_id, student_id, parent_user_id, direction, content, status, replied_by)
         values ($1,$2,$3,'outbound',$4,'closed',$5)`,
        [req.auth.orgId, msg[0].student_id, msg[0].parent_user_id, content, req.auth.userId],
      );
      if (msg[0].parent_user_id) {
        await tx.query(
          `insert into notification (org_id, user_id, kind, title, body, payload, channel, dedupe_key)
           values ($1,$2,'message','老师回复了你的消息',$3,$4,'in_app',$5) on conflict do nothing`,
          [req.auth.orgId, msg[0].parent_user_id, content, JSON.stringify({ messageId: id }), `msg-reply:${id}`],
        );
      }
    });
    await log(req, 'ops.message.reply', 'comment', id, { content });
    return { ok: true, messageId: id, status: 'replied' };
  });

  app.get('/api/ops/leaves', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'attendance:read');
    const rows = await query<any>(
      `select l.*, s.name as student_name, cs.start_at from leave_request l
       join student s on s.id=l.student_id left join class_schedule cs on cs.id=l.schedule_id
       where l.org_id=$1 order by l.created_at desc limit 100`,
      [req.auth.orgId],
    );
    return { items: rows };
  });

  app.post('/api/ops/leaves/:id/decide', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'attendance:create');
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const body = z.object({ approve: z.boolean(), note: z.string().max(200).optional() }).parse(req.body ?? {});
    const rows = await query<any>(`select * from leave_request where org_id=$1 and id=$2`, [req.auth.orgId, id]);
    const lr = rows[0];
    if (!lr) throw new NotFoundError('请假申请不存在');
    if (lr.status !== 'pending') throw new ConflictError('该申请已处理');
    await withTx(async (tx) => {
      await tx.query(`update leave_request set status=$1, decided_by=$2, decided_at=now() where id=$3`, [body.approve ? 'approved' : 'rejected', req.auth.userId, id]);
      if (body.approve && lr.schedule_id) {
        const sch = await tx.query<any>(`select * from class_schedule where id=$1 and org_id=$2`, [lr.schedule_id, req.auth.orgId]);
        const s = await tx.query<any>(`select * from student where id=$1 and org_id=$2`, [lr.student_id, req.auth.orgId]);
        if (sch[0] && s[0]) {
          const classDate = new Date(sch[0].start_at).toLocaleDateString('en-CA', { timeZone: 'Asia/Shanghai' });
          const existed = (
            await tx.query<any>(`select * from class_attendance where class_schedule_id=$1 and student_id=$2`, [lr.schedule_id, lr.student_id])
          )[0];
          if (existed && ['present', 'absent'].includes(existed.status)) {
            // 已点名（到场/缺席）不覆盖，也不回冲课时，只保留请假审批结果
            await tx.query(`update leave_request set status='approved', decided_by=$1, decided_at=now(), reason=coalesce(reason,'')||'（已点名，未覆盖考勤）' where id=$2`, [
              req.auth.userId,
              id,
            ]);
            return;
          }
          await tx.query(
            `insert into class_attendance (org_id, campus_id, class_group_id, class_schedule_id, student_id, teacher_id, class_date, status, lesson_units, note, created_by)
             values ($1,$2,$3,$4,$5,$6,$7::date,'leave',1,$8,$9)
             on conflict (class_schedule_id, student_id) do update set status='leave', class_date=excluded.class_date, note=excluded.note`,
            [req.auth.orgId, sch[0].campus_id, sch[0].class_group_id, sch[0].id, lr.student_id, sch[0].teacher_id, classDate, body.note ?? '家长请假审批通过', req.auth.userId],
          );
          const already = (
            await tx.query<any>(
              `select id from lesson_consumption where org_id=$1 and student_id=$2 and schedule_id=$3 and type='refund' limit 1`,
              [req.auth.orgId, lr.student_id, lr.schedule_id],
            )
          )[0];
          if (!already) {
            const account = (
              await tx.query<any>(
                `select * from student_course where org_id=$1 and student_id=$2 and status='active'
                   ${sch[0].course_id ? 'and course_id=$3' : ''}
                 order by expires_at asc nulls last limit 1`,
                sch[0].course_id ? [req.auth.orgId, lr.student_id, sch[0].course_id] : [req.auth.orgId, lr.student_id],
              )
            )[0];
            if (account) {
              await tx.query(
                `update student_course set used_lessons=greatest(0, used_lessons-1), remaining_lessons=remaining_lessons+1, updated_at=now() where id=$1`,
                [account.id],
              );
              await tx.query(
                `insert into lesson_consumption (org_id, student_id, student_course_id, schedule_id, lessons, type, note, created_by)
                 values ($1,$2,$3,$4,-1,'refund','请假审批通过，课时回冲',$5)`,
                [req.auth.orgId, lr.student_id, account.id, lr.schedule_id, req.auth.userId],
              );
            }
          }
          const exists = await tx.query<any>(
            `select id from makeup_lesson where org_id=$1 and student_id=$2 and schedule_id=$3 and status in ('pending','scheduled') limit 1`,
            [req.auth.orgId, lr.student_id, lr.schedule_id],
          );
          if (!exists[0]) {
            await tx.query(
              `insert into makeup_lesson (org_id, student_id, class_group_id, schedule_id, status, note, created_by)
               values ($1,$2,$3,$4,'pending','家长请假审批通过，待补课',$5)`,
              [req.auth.orgId, lr.student_id, sch[0].class_group_id, sch[0].id, req.auth.userId],
            );
          }
        }
      }
    });
    await log(req, 'ops.leave.decide', 'attendance', id, { approve: body.approve, studentId: lr.student_id });
    return { ok: true, leaveId: id, status: body.approve ? 'approved' : 'rejected' };
  });

  // 家长端：消息 / 请假 / 作业提交
  app.get('/api/parent/messages', { preHandler: app.authenticate }, async (req) => {
    const s = await parentStudent(req.auth);
    const rows = await query<any>(`select * from parent_message where org_id=$1 and student_id=$2 order by created_at`, [req.auth.orgId, s.id]);
    return { items: rows };
  });

  app.post('/api/parent/messages', { preHandler: app.authenticate }, async (req) => {
    const s = await parentStudent(req.auth);
    const { content } = z.object({ content: z.string().min(1).max(1000) }).parse(req.body ?? {});
    const rows = await query<any>(
      `insert into parent_message (org_id, student_id, parent_user_id, direction, content, status)
       values ($1,$2,$3,'inbound',$4,'open') returning *`,
      [req.auth.orgId, s.id, req.auth.userId, content],
    );
    await query(
      `insert into notification (org_id, user_id, kind, title, body, payload, channel, dedupe_key)
       values ($1,(select teacher_id from class_group where id=$2),'message','家长发来新消息',$3,$4,'in_app',$5)
       on conflict do nothing`,
      [req.auth.orgId, s.class_group_id, content, JSON.stringify({ messageId: rows[0].id }), `parent-msg:${rows[0].id}`],
    );
    return rows[0];
  });

  app.post('/api/parent/leaves', { preHandler: app.authenticate }, async (req) => {
    const s = await parentStudent(req.auth);
    const body = z.object({ scheduleId: z.string().uuid().optional(), reason: z.string().min(1).max(200) }).parse(req.body ?? {});
    const rows = await query<any>(
      `insert into leave_request (org_id, student_id, schedule_id, reason, status) values ($1,$2,$3,$4,'pending') returning *`,
      [req.auth.orgId, s.id, body.scheduleId ?? null, body.reason],
    );
    return rows[0];
  });

  app.get('/api/parent/homework', { preHandler: app.authenticate }, async (req) => {
    const s = await parentStudent(req.auth);
    const rows = await query<any>(
      `select h.*, cg.name as class_name,
              (select row_to_json(x) from (select status, score, feedback, submitted_at from homework_submission
                where homework_id=h.id and student_id=$2) x) as submission
       from homework h left join class_group cg on cg.id=h.class_group_id
       where h.org_id=$1 and h.class_group_id=$3 and h.status='open' order by h.created_at desc`,
      [req.auth.orgId, s.id, s.class_group_id],
    );
    return { items: rows };
  });

  app.post('/api/parent/homework/:id/submit', { preHandler: app.authenticate }, async (req) => {
    const s = await parentStudent(req.auth);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const { content } = z.object({ content: z.string().min(1).max(2000) }).parse(req.body ?? {});
    const hw = await query<any>(`select * from homework where org_id=$1 and id=$2`, [req.auth.orgId, id]);
    if (!hw[0]) throw new NotFoundError('作业不存在');
    const rows = await query<any>(
      `insert into homework_submission (org_id, homework_id, student_id, content, status)
       values ($1,$2,$3,$4,'submitted')
       on conflict (homework_id, student_id) do update set content=excluded.content, status='submitted',
         submitted_at=now(), score=null, feedback=null, graded_at=null, graded_by=null
       returning *`,
      [req.auth.orgId, id, s.id, content],
    );
    return rows[0];
  });

  // ============================================================ AI 文案 / 兜底建议 / 主动预警
  app.post('/api/ops/ai/copy', { preHandler: app.authenticate }, async (req) => {
    const body = z
      .object({
        kind: z.enum(['comment', 'notice', 'script']).default('comment'),
        studentId: z.string().uuid().optional(),
        className: z.string().max(40).optional(),
        tone: z.string().max(20).optional(),
        keywords: z.string().max(100).optional(),
      })
      .parse(req.body ?? {});
    let studentName = '';
    if (body.studentId) {
      const rows = await query<any>(`select name from student where org_id=$1 and id=$2`, [req.auth.orgId, body.studentId]);
      studentName = rows[0]?.name ?? '';
    }
    const kw = body.keywords ?? '课堂参与、作业完成、下一步建议';
    const firstKw = kw.split(/[、,，]/)[0] || '课堂表现';
    const texts: Record<string, string> = {
      comment: `【课堂点评】${studentName || body.className || '孩子'}今天课堂参与积极，能主动回答问题，${firstKw}完成质量较好。建议课后每天坚持 10 分钟巩固，下周我们会重点跟进计算准确率。`,
      notice: `【课程通知】${body.className || '本班'}本周课程正常进行，请提前 10 分钟到校，带好练习册与水杯。如需请假请在家长端提交申请，我们会安排补课。`,
      script: `家长您好，我是${studentName ? studentName + '的' : ''}课程老师。这周孩子${firstKw}表现不错，我整理了三点反馈：1）课堂参与度；2）作业完成质量；3）下周提升计划。您看今晚 8 点方便电话沟通 5 分钟吗？`,
    };
    let text = texts[body.kind];
    let source: 'llm' | 'rule_template' = 'rule_template';
    let model: string | null = null;
    try {
      const cfg = await resolveLlmConfig(req.auth);
      if (cfg.enabled) {
        const label = body.kind === 'comment' ? '课堂点评' : body.kind === 'notice' ? '课程通知' : '家长沟通话术';
        const r = await completeWithLlm(
          {
            system: `${cfg.persona}\n你只输出一段可直接发送的中文${label}，不要解释、不要 Markdown。语气：${body.tone ?? '亲切专业'}。`,
            messages: [
              {
                role: 'user',
                content: `学员：${studentName || '未指定'}；班级：${body.className || '未指定'}；关键词：${kw}。请写一段${label}，120 字以内。`,
              },
            ],
            tools: [],
          },
          cfg,
        );
        if (r.text.trim()) {
          text = r.text.trim();
          source = 'llm';
          model = cfg.model;
        }
      }
    } catch (err) {
      console.warn('[ai.copy] llm failed, fallback template', (err as Error).message);
    }
    await log(req, 'ai.copy.generate', 'comment', body.studentId ?? null, { kind: body.kind, source });
    return { kind: body.kind, text, editable: true, source, model, studentName };
  });

  app.post('/api/ops/ai/copy/send', { preHandler: app.authenticate }, async (req) => {
    const body = z
      .object({
        studentId: z.string().uuid(),
        kind: z.enum(['comment', 'notice', 'script']).default('comment'),
        text: z.string().min(2).max(1000),
        channel: z.enum(['message', 'notification']).default('message'),
      })
      .parse(req.body ?? {});
    const st = await query<any>(`select id, name, parent_user_id from student where org_id=$1 and id=$2`, [req.auth.orgId, body.studentId]);
    if (!st[0]) throw new NotFoundError('学员不存在');
    if (body.channel === 'message') {
      await query(
        `insert into parent_message (org_id, student_id, parent_user_id, direction, content, status, replied_by)
         values ($1,$2,$3,'outbound',$4,'closed',$5)`,
        [req.auth.orgId, body.studentId, st[0].parent_user_id ?? null, body.text, req.auth.userId],
      );
    }
    if (st[0].parent_user_id) {
      await query(
        `insert into notification (org_id, user_id, kind, title, body, payload, channel, dedupe_key)
         values ($1,$2,'message','老师发来一条新消息',$3,$4,'in_app',$5) on conflict do nothing`,
        [
          req.auth.orgId,
          st[0].parent_user_id,
          body.text,
          JSON.stringify({ studentId: body.studentId, kind: body.kind }),
          `ai-copy:${body.studentId}:${Date.now()}`,
        ],
      );
    }
    await log(req, 'ai.copy.send', 'student', body.studentId, { kind: body.kind, channel: body.channel });
    return { ok: true, studentId: body.studentId, channel: body.channel, delivered: Boolean(st[0].parent_user_id) };
  });

  app.get('/api/ops/fallback-options', { preHandler: app.authenticate }, async (req) => {
    const options = [
      { intent: 'attendance.list', label: '查看今天考勤', text: '今天的考勤记录' },
      { intent: 'finance.reconcile', label: '查看欠费对账', text: '查一下当前欠费对账' },
      { intent: 'student.list', label: '查学员', text: '查一下学员列表' },
      { intent: 'campaign.list', label: '看招生活动', text: '有哪些招生活动' },
      { intent: 'homework.list', label: '看作业', text: '查看作业布置情况' },
      { intent: 'ops.alerts', label: '今日经营预警', text: '今天有什么经营预警' },
    ];
    return { options, message: '我暂时没理解这句话。你可以直接点下面的选项，或换一种说法。' };
  });

  // ============================================================ 多校区 / 集团审批
  app.get('/api/ops/campuses', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'member:read');
    const rows = await query<any>(
      `select c.id, c.name, c.address,
              (select count(*)::int from student s where s.campus_id=c.id) as students,
              (select count(*)::int from class_group g where g.campus_id=c.id) as classes
       from campus c where c.org_id=$1 order by c.name`,
      [req.auth.orgId],
    );
    return { items: rows, current: req.auth.campusIds };
  });

  app.get('/api/ops/approvals', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'finance:read');
    const rows = await query<any>(
      `select a.*, s.name as requester_name, c.name as campus_name from approval_request a
       left join app_user s on s.id=a.requested_by left join campus c on c.id=a.campus_id
       where a.org_id=$1 order by a.created_at desc limit 100`,
      [req.auth.orgId],
    );
    return { items: rows };
  });

  app.post('/api/ops/approvals/:id/decide', { preHandler: app.authenticate }, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const body = z.object({ approve: z.boolean(), note: z.string().max(200).optional() }).parse(req.body ?? {});
    const rows = await query<any>(`select * from approval_request where org_id=$1 and id=$2`, [req.auth.orgId, id]);
    const a = rows[0];
    if (!a) throw new NotFoundError('审批单不存在');
    if (!['pending_campus', 'pending_group'].includes(a.status)) throw new ConflictError('该审批已结束');

    const isPrincipal = ['admin', 'principal'].includes(req.auth.roleKey);
    const campusOk = isPrincipal && (req.auth.scope === 'org' || (req.auth.scope === 'campus' && req.auth.campusIds.includes(a.campus_id)));
    const groupOk = isPrincipal && req.auth.scope === 'org';
    if (a.status === 'pending_campus' && !campusOk) {
      throw new ForbiddenError('SCOPE_DENIED', '只有本校区的校长/管理员可以一级审批');
    }
    if (a.status === 'pending_group' && !groupOk) {
      throw new ForbiddenError('SCOPE_DENIED', '集团终审只能由全机构范围的管理员/校长操作，不能越级');
    }

    const next = body.approve ? (a.status === 'pending_campus' ? 'pending_group' : 'approved') : 'rejected';
    const effect = await withTx(async (tx) => {
      await tx.query(
        `update approval_request set status=$1,
           campus_approved_by=case when $1='pending_group' then $2 else campus_approved_by end,
           group_approved_by=case when $1='approved' then $2 else group_approved_by end,
           note=coalesce($4, note)
         where id=$3`,
        [next, req.auth.userId, id, body.note ?? null],
      );
      if (next === 'approved') return applyApprovalEffect(tx, req.auth, a);
      return { applied: false, reason: '审批被驳回' };
    });
    await log(req, 'ops.approval.decide', 'finance', id, { status: next, type: a.rtype, applied: next === 'approved', effect });
    if (next === 'approved' && effect.applied) {
      await recordChange({
        auth: req.auth,
        entityType: 'approval_request',
        entityId: id,
        action: `execute_${a.rtype}`,
        after: { effect, approver: req.auth.userId },
      });
    }
    return { ok: true, id, status: next, applied: next === 'approved', effect };
  });

  // ============================================================ 平台设置 / 开放生态
  app.get('/api/admin/api-keys', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'org:manage');
    const rows = await query<any>(
      `select id, name, key_prefix, scopes, rate_limit, status, last_used_at, created_at from api_key
       where org_id=$1 order by created_at desc`,
      [req.auth.orgId],
    );
    return { items: rows };
  });

  app.post('/api/admin/api-keys', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'org:manage');
    const body = z
      .object({ name: z.string().min(2).max(40), scopes: z.array(z.string().min(1)).default(['lead:read', 'lead:write']) })
      .parse(req.body ?? {});
    const raw = `va_${crypto.randomBytes(18).toString('hex')}`;
    const hash = crypto.createHash('sha256').update(raw).digest('hex');
    const rows = await query<any>(
      `insert into api_key (org_id, name, key_prefix, key_hash, scopes, created_by)
       values ($1,$2,$3,$4,$5,$6) returning id, name, key_prefix, scopes, status, created_at`,
      [req.auth.orgId, body.name, raw.slice(0, 8), hash, `{${body.scopes.join(',')}}`, req.auth.userId],
    );
    await log(req, 'platform.api_key.create', 'org', rows[0].id, { name: body.name, scopes: body.scopes });
    return { ...rows[0], key: raw, notice: 'Key 仅显示一次，请立即保存' };
  });

  app.post('/api/admin/api-keys/:id/disable', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'org:manage');
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    await query(`update api_key set status='disabled' where id=$1 and org_id=$2`, [id, req.auth.orgId]);
    await log(req, 'platform.api_key.disable', 'org', id, { status: 'disabled' });
    return { ok: true, id, status: 'disabled' };
  });

  // 平台面板的演示连通性自检：演示 Key 只存在于服务端，响应不回传 Key 明文
  app.post('/api/admin/open-demo-check', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'org:manage');
    const key = await verifyApiKey(env.OPEN_DEMO_KEY);
    await log(req, 'platform.open.demo_check', 'org', key.id, { scopes: key.scopes });
    return {
      ok: true,
      via: 'server-side',
      keyExposed: false,
      key: { name: key.name, prefix: key.key_prefix, scopes: key.scopes, rateLimit: key.rate_limit },
      note: '演示 Key 仅保存在服务端，由服务端完成鉴权与回显；浏览器不接触 Key 明文。',
      at: new Date().toISOString(),
    };
  });

  app.get('/api/admin/webhooks', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'org:manage');
    const subs = await query<any>(`select * from webhook_subscription where org_id=$1 order by created_at desc`, [req.auth.orgId]);
    const deliveries = (
      await query<any>(
        `select d.*, s.url from webhook_delivery d join webhook_subscription s on s.id=d.subscription_id
         where d.org_id=$1 order by d.created_at desc limit 50`,
        [req.auth.orgId],
      )
    ).map((d) => ({
      ...d,
      internal: String(d.url).startsWith('self://'),
      transport: String(d.url).startsWith('self://') ? 'internal' : 'external',
    }));
    const echo = await query<any>(`select * from webhook_echo_log order by created_at desc limit 10`);
    return { subscriptions: subs, deliveries, echo, events: EVENT_CATALOG };
  });

  app.post('/api/admin/webhooks', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'org:manage');
    const body = z
      .object({
        url: z.string().url(),
        events: z.array(z.string().min(1)).min(1),
        secret: z.string().max(80).optional(),
      })
      .parse(req.body ?? {});
    const rows = await query<any>(
      `insert into webhook_subscription (org_id, url, events, secret) values ($1,$2,$3,$4) returning *`,
      [req.auth.orgId, body.url, `{${body.events.join(',')}}`, body.secret ?? null],
    );
    await log(req, 'platform.webhook.create', 'org', rows[0].id, { url: body.url, events: body.events });
    return rows[0];
  });

  app.post('/api/admin/webhooks/deliveries/:id/retry', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'org:manage');
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const rows = await query<any>(
      `select d.*, s.url from webhook_delivery d join webhook_subscription s on s.id=d.subscription_id
       where d.org_id=$1 and d.id=$2`,
      [req.auth.orgId, id],
    );
    const d = rows[0];
    if (!d) throw new NotFoundError('投递记录不存在');
    let ok = false;
    let error = '';
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 2000);
      const res = await fetch(d.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-va-event': d.event },
        body: JSON.stringify(d.payload),
        signal: controller.signal,
      });
      clearTimeout(timer);
      ok = res.ok;
      error = ok ? '' : `HTTP ${res.status}`;
    } catch (err) {
      error = (err as Error).message.slice(0, 200);
    }
    const status = ok ? 'success' : 'failed';
    await query(
      `update webhook_delivery set status=$1, attempts=attempts+1, last_error=$2,
         next_retry_at=case when $1='failed' then now() + interval '30 minutes' else null end where id=$3`,
      [status, error || null, id],
    );
    await log(req, 'platform.webhook.retry', 'org', id, { status, error });
    return { ok, status, attempts: Number(d.attempts) + 1, error: error || null };
  });

  app.get('/api/admin/integrations', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'org:manage');
    const rows = await query<any>(`select * from integration_config where org_id=$1`, [req.auth.orgId]);
    return { items: rows };
  });

  app.put('/api/admin/integrations/:provider', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'org:manage');
    const { provider } = z.object({ provider: z.string().min(2).max(30) }).parse(req.params);
    const body = z
      .object({ config: z.record(z.any()).default({}), status: z.enum(['enabled', 'disabled']).default('enabled') })
      .parse(req.body ?? {});
    const rows = await query<any>(
      `insert into integration_config (org_id, provider, config, status) values ($1,$2,$3,$4)
       on conflict (org_id, provider) do update set config=excluded.config, status=excluded.status, updated_at=now()
       returning *`,
      [req.auth.orgId, provider, JSON.stringify(body.config), body.status],
    );
    await log(req, 'platform.integration.update', 'org', rows[0].id, { provider, status: body.status });
    return rows[0];
  });

  app.get('/api/admin/wecom', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'org:manage');
    const rows = await query<any>(`select org_id, corp_id, agent_id, status, updated_at from wecom_config where org_id=$1`, [req.auth.orgId]);
    return { configured: Boolean(rows[0]), config: rows[0] ?? null, appUrl: `${PUBLIC_BASE_URL}/?from=wecom` };
  });

  app.put('/api/admin/wecom', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'org:manage');
    const body = z
      .object({
        corpId: z.string().max(80),
        agentId: z.string().max(40),
        secret: z.string().max(120).optional(),
        status: z.enum(['enabled', 'disabled']).default('enabled'),
      })
      .parse(req.body ?? {});
    const rows = await query<any>(
      `insert into wecom_config (org_id, corp_id, agent_id, secret, status) values ($1,$2,$3,$4,$5)
       on conflict (org_id) do update set corp_id=excluded.corp_id, agent_id=excluded.agent_id,
         secret=coalesce(excluded.secret, wecom_config.secret), status=excluded.status, updated_at=now()
       returning org_id, corp_id, agent_id, status, updated_at`,
      [req.auth.orgId, body.corpId, body.agentId, body.secret ?? null, body.status],
    );
    await log(req, 'platform.wecom.update', 'org', req.auth.orgId, { corpId: body.corpId, status: body.status });
    return rows[0];
  });

  app.get('/api/wecom/oauth/url', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'org:manage');
    const rows = await query<any>(`select * from wecom_config where org_id=$1`, [req.auth.orgId]);
    const c = rows[0];
    if (!c || c.status !== 'enabled') return { enabled: false, url: null, hint: '请先配置企微自建应用 CorpID / AgentId / Secret' };
    const redirect = encodeURIComponent(`${PUBLIC_BASE_URL}/api/wecom/callback`);
    const url = `https://open.weixin.qq.com/connect/oauth2/authorize?appid=${encodeURIComponent(c.corp_id ?? '')}&redirect_uri=${redirect}&response_type=code&scope=snsapi_base&state=va#wechat_redirect`;
    return { enabled: true, url, corpId: c.corp_id, agentId: c.agent_id, mockUrl: `${PUBLIC_BASE_URL}/api/wecom/callback?code=mock-admin&state=va` };
  });

  app.get('/api/wecom/callback', async (req) => {
    const qs = z.object({ code: z.string().min(1), state: z.string().optional() }).parse(req.query);
    const cfg = await query<any>(`select * from wecom_config where status='enabled' limit 1`);
    if (!cfg[0]) throw new NotFoundError('企业微信未配置');
    let targetUserId: string | null = null;
    let via = 'wecom-mock';
    if (!qs.code.startsWith('mock-')) {
      if (!cfg[0].secret) throw new AppError('VALIDATION_FAILED', '企业微信 Secret 未配置，无法用 code 换取 userid', 400);
      const tokenRes = await fetch(
        `https://qyapi.weixin.qq.com/cgi-bin/gettoken?corpid=${encodeURIComponent(String(cfg[0].corp_id))}&corpsecret=${encodeURIComponent(String(cfg[0].secret))}`,
        { signal: AbortSignal.timeout(6000) },
      );
      const tokenJson: any = await tokenRes.json().catch(() => ({}));
      if (!tokenJson.access_token) {
        throw new AppError('INTERNAL', `企微 access_token 获取失败：${tokenJson.errmsg ?? '未知错误'}`, 502);
      }
      const userRes = await fetch(
        `https://qyapi.weixin.qq.com/cgi-bin/auth/getuserinfo?access_token=${encodeURIComponent(String(tokenJson.access_token))}&code=${encodeURIComponent(qs.code)}`,
        { signal: AbortSignal.timeout(6000) },
      );
      const userJson: any = await userRes.json().catch(() => ({}));
      const userid = userJson.userid ?? userJson.UserId ?? null;
      if (!userid) throw new AppError('INTERNAL', `企微免登失败：${userJson.errmsg ?? '未返回 userid'}`, 502);
      const matched = await query<any>(`select id from app_user where org_id=$1 and wecom_userid=$2 limit 1`, [cfg[0].org_id, userid]);
      if (!matched[0]) throw new NotFoundError(`企微账号 ${userid} 尚未绑定系统用户`);
      targetUserId = matched[0].id;
      via = 'wecom-oauth';
    }
    const admin = targetUserId
      ? await query<any>(
          `select u.id, u.name, u.org_id, o.name as org_name, o.code as org_code, r.code as role_key, r.name as role_name,
                  ur.scope, ur.campus_ids
           from app_user u join org o on o.id=u.org_id join user_role ur on ur.user_id=u.id
           join app_role r on r.id=ur.role_id where u.id=$1 limit 1`,
          [targetUserId],
        )
      : await query<any>(
          `select u.id, u.name, u.org_id, o.name as org_name, o.code as org_code, r.code as role_key, r.name as role_name,
                  ur.scope, ur.campus_ids
           from app_user u join org o on o.id=u.org_id join user_role ur on ur.user_id=u.id
           join app_role r on r.id=ur.role_id where u.org_id=$1 and r.code='admin' limit 1`,
          [cfg[0].org_id],
        );
    const u = admin[0];
    if (!u) throw new NotFoundError('机构没有可登录账号');
    const permissions = await query<any>(
      `select distinct p.code from user_role ur join role_permission rp on rp.role_id=ur.role_id join permission p on p.id=rp.permission_id where ur.user_id=$1`,
      [u.id],
    );
    const token = app.jwt.sign(
      {
        sub: u.id,
        name: u.name,
        orgId: u.org_id,
        roleKey: u.role_key,
        roleName: u.role_name,
        scope: u.scope,
        campusIds: u.campus_ids ?? [],
        permissions: permissions.map((p) => p.code),
      },
      { expiresIn: '8h' },
    );
    return {
      token,
      user: { id: u.id, name: u.name, roleKey: u.role_key, roleName: u.role_name, scope: u.scope, campusIds: u.campus_ids ?? [] },
      org: { id: u.org_id, name: u.org_name, code: u.org_code },
      permissions: permissions.map((p) => p.code),
      demo: via === 'wecom-mock',
      via,
    };
  });

  app.get('/api/ops/checkin-link/:studentId', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'attendance:create');
    const { studentId } = z.object({ studentId: z.string().uuid() }).parse(req.params);
    const st = await query<any>(`select id, name, org_id from student where org_id=$1 and id=$2`, [req.auth.orgId, studentId]);
    if (!st[0]) throw new NotFoundError('学员不存在');
    const token = checkinToken(req.auth.orgId, studentId);
    const url = `${PUBLIC_BASE_URL}/checkin/${studentId}?token=${token}`;
    return { studentId, studentName: st[0].name, url, qr: await qrSvg(url, 220) };
  });

  app.post('/api/ops/migrations/students', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'org:manage');
    const body = z
      .object({
        rows: z
          .array(
            z.object({
              name: z.string().min(1),
              phone: z.string().max(20).optional(),
              parentName: z.string().max(20).optional(),
              campusId: z.string().uuid().optional(),
              courseId: z.string().uuid().optional(),
              totalLessons: z.coerce.number().int().min(0).default(0),
              usedLessons: z.coerce.number().int().min(0).default(0),
            }),
          )
          .min(1)
          .max(200),
      })
      .parse(req.body ?? {});
    const results: Array<{ row: number; ok: boolean; studentId?: string; reason?: string }> = [];
    for (let i = 0; i < body.rows.length; i += 1) {
      const r = body.rows[i];
      try {
        if (!r.name) throw new Error('姓名必填');
        const campus = r.campusId
          ? (await query<any>(`select id from campus where org_id=$1 and id=$2`, [req.auth.orgId, r.campusId]))[0]
          : (await query<any>(`select id from campus where org_id=$1 order by created_at limit 1`, [req.auth.orgId]))[0];
        if (!campus) throw new Error('机构没有校区');
        const st = await query<{ id: string }>(
          `insert into student (org_id, campus_id, name, parent_name, parent_phone, status, enrolled_at, balance)
           values ($1,$2,$3,$4,$5,'active',current_date,0) returning id`,
          [req.auth.orgId, campus.id, r.name, r.parentName ?? null, r.phone ?? null],
        );
        if (r.courseId && r.totalLessons > 0) {
          await query(
            `insert into student_course (org_id, student_id, course_id, total_lessons, used_lessons, remaining_lessons, status)
             values ($1,$2,$3,$4,$5,$6,'active')`,
            [req.auth.orgId, st[0].id, r.courseId, r.totalLessons, r.usedLessons, Math.max(0, r.totalLessons - r.usedLessons)],
          );
        }
        results.push({ row: i + 1, ok: true, studentId: st[0].id });
      } catch (err) {
        results.push({ row: i + 1, ok: false, reason: (err as Error).message });
      }
    }
    await log(req, 'platform.migration.students', 'student', null, { total: body.rows.length, ok: results.filter((r) => r.ok).length });
    return {
      okCount: results.filter((r) => r.ok).length,
      failedCount: results.filter((r) => !r.ok).length,
      results,
      template: ['姓名,家长姓名,手机号,校区ID,课程ID,总课时,已用课时', '张小明,张女士,13800000000,,,30,0'],
    };
  });

  app.post('/api/ops/attendance/offline-sync', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'attendance:create');
    const body = z
      .object({
        scheduleId: z.string().uuid(),
        records: z
          .array(z.object({ studentId: z.string().uuid(), status: z.enum(['present', 'leave', 'absent']), lessonUnits: z.coerce.number().min(0.5).max(4).optional(), note: z.string().max(100).optional() }))
          .min(1)
          .max(60),
      })
      .parse(req.body ?? {});
    const def = getTool('attendance.mark');
    if (!def) throw new AppError('INTERNAL', '点名工具不可用', 500);
    const outcome = await withTx((tx) =>
      def.handler(
        { tx, auth: req.auth, sessionId: '00000000-0000-0000-0000-000000000000', requestId: String(req.id) },
        body,
      ),
    );
    await log(req, 'attendance.offline_sync', 'attendance', body.scheduleId, { records: body.records.length });
    return { ok: true, synced: body.records.length, text: outcome.text, tables: outcome.tables };
  });
}
