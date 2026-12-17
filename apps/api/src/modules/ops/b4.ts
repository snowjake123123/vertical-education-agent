import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { query, withTx } from '../../db/client';
import type { AuthContext } from '../../shared/permissions';
import { ConflictError, NotFoundError } from '../../shared/errors';
import { Params, scopeFragment } from '../../shared/scope-sql';
import { auditRest, recordChange, requirePermission } from './service';
import { cleanFollowupText } from '../../shared/text';

const round2 = (n: number) => Number(n.toFixed(2));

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

async function notifyUser(orgId: string, userId: string | null, kind: string, title: string, body: string, dedupe: string, payload: Record<string, unknown>) {
  if (!userId) return;
  await query(
    `insert into notification (org_id, user_id, kind, title, body, payload, channel, dedupe_key)
     values ($1,$2,$3,$4,$5,$6,'in_app',$7) on conflict (user_id, dedupe_key) do nothing`,
    [orgId, userId, kind, title, body, JSON.stringify(payload), dedupe],
  );
}

/** 统一指标口径：报表、看板、导出共用，避免同名词不同算法 */
export const METRIC_DEFINITIONS = {
  leads: '期间内新建线索数（lead.created_at 落在区间）',
  trials: '期间内安排的试听数（trial.scheduled_at 落在区间）',
  attended: '期间内已到访/已转化的试听数',
  conversions: '期间内新入学学员数（student.enrolled_at 落在区间）',
  revenue: '期间内收款金额 − 退款金额（payment.receipt − payment.refund，按 paid_at）',
  lessonConsumed: '期间内正向课消课时（lesson_consumption.lessons > 0）',
  lessonRate: '课消率 = 期间课消课时 ÷（期间课消课时 + 期末剩余课时）',
  attendanceRate: '出勤率 = 出勤 ÷（出勤 + 缺勤 + 请假），按 class_attendance',
  renewalRate: '续费率 = 期间有收款且此前已有订单的学员数 ÷ 期初在读学员数',
  conversionRate: '转化率 = 期间新入学学员数 ÷ 期间新建线索数',
} as const;

export interface UnifiedMetrics {
  period: { start: string; end: string };
  campusId: string | null;
  leads: number;
  trials: number;
  attended: number;
  conversions: number;
  revenue: number;
  lessonConsumed: number;
  lessonRemaining: number;
  lessonRate: number;
  attendanceRate: number;
  renewalRate: number;
  conversionRate: number;
  definitions: typeof METRIC_DEFINITIONS;
}

export async function computeUnifiedMetrics(orgId: string, start: string, end: string, campusId?: string | null): Promise<UnifiedMetrics> {
  const r = (
    await query<any>(
      `with lead_stats as (
         select count(*)::int as c from lead
         where org_id=$1 and created_at >= $2::date and created_at < ($3::date + interval '1 day')
           and ($4::uuid is null or campus_id=$4)
       ), trial_stats as (
         select count(*)::int as trials,
                count(*) filter (where status in ('attended','converted'))::int as attended
         from trial where org_id=$1 and scheduled_at >= $2::date and scheduled_at < ($3::date + interval '1 day')
           and ($4::uuid is null or campus_id=$4)
       ), conversion_stats as (
         select count(*)::int as c from student
         where org_id=$1 and enrolled_at >= $2::date and enrolled_at <= $3::date
           and ($4::uuid is null or campus_id=$4)
       ), pay_stats as (
         select coalesce(sum(case when direction='receipt' then amount else -amount end),0)::numeric as revenue
         from payment where org_id=$1 and paid_at >= $2::date and paid_at < ($3::date + interval '1 day')
       ), lesson_stats as (
         select coalesce(sum(lc.lessons) filter (where lc.lessons > 0),0)::numeric as consumed
         from lesson_consumption lc join student s on s.id=lc.student_id
         where lc.org_id=$1 and lc.created_at >= $2::date and lc.created_at < ($3::date + interval '1 day')
           and ($4::uuid is null or s.campus_id=$4)
       ), remain_stats as (
         select coalesce(sum(sc.remaining_lessons),0)::numeric as remaining
         from student_course sc join student s on s.id=sc.student_id
         where sc.org_id=$1 and sc.status='active' and ($4::uuid is null or s.campus_id=$4)
       ), attendance_stats as (
         select
           count(*) filter (where a.status='present')::int as present,
           count(*)::int as total
         from class_attendance a
         where a.org_id=$1 and a.class_date >= $2::date and a.class_date <= $3::date
       ), renewal_stats as (
         select
           count(distinct o.student_id) filter (where exists (
             select 1 from enrollment_order prev where prev.org_id=$1 and prev.student_id=o.student_id
               and prev.created_at < $2::date
           ))::int as renewed,
           (select count(*)::int from student s2 where s2.org_id=$1 and s2.status='active'
              and s2.enrolled_at < $2::date and ($4::uuid is null or s2.campus_id=$4)) as base
         from enrollment_order o
         where o.org_id=$1 and o.created_at >= $2::date and o.created_at < ($3::date + interval '1 day')
       )
       select (select c from lead_stats) as leads,
              (select trials from trial_stats) as trials,
              (select attended from trial_stats) as attended,
              (select c from conversion_stats) as conversions,
              (select revenue from pay_stats) as revenue,
              (select consumed from lesson_stats) as consumed,
              (select remaining from remain_stats) as remaining,
              (select present from attendance_stats) as present,
              (select total from attendance_stats) as total,
              (select renewed from renewal_stats) as renewed,
              (select base from renewal_stats) as base`,
      [orgId, start, end, campusId ?? null],
    )
  )[0] ?? {};
  const leads = Number(r.leads ?? 0);
  const conversions = Number(r.conversions ?? 0);
  const consumed = Number(r.consumed ?? 0);
  const remaining = Number(r.remaining ?? 0);
  const present = Number(r.present ?? 0);
  const total = Number(r.total ?? 0);
  return {
    period: { start, end },
    campusId: campusId ?? null,
    leads,
    trials: Number(r.trials ?? 0),
    attended: Number(r.attended ?? 0),
    conversions,
    revenue: round2(Number(r.revenue ?? 0)),
    lessonConsumed: round2(consumed),
    lessonRemaining: round2(remaining),
    lessonRate: consumed + remaining > 0 ? Number(((consumed / (consumed + remaining)) * 100).toFixed(1)) : 0,
    attendanceRate: total > 0 ? Number(((present / total) * 100).toFixed(1)) : 0,
    renewalRate: Number(r.base ?? 0) > 0 ? Number(((Number(r.renewed ?? 0) / Number(r.base)) * 100).toFixed(1)) : 0,
    conversionRate: leads > 0 ? Number(((conversions / leads) * 100).toFixed(1)) : 0,
    definitions: METRIC_DEFINITIONS,
  };
}

/** 班级毛利：收入按收款−退款、成本按实际点名 × 当月课酬单价 */
export async function computeClassProfit(orgId: string, month: string) {
  const payroll = (
    await query<any>(
      `select coalesce(sum(amount) / nullif(sum(lessons),0), 0)::numeric as rate from payroll_period where org_id=$1 and month=$2`,
      [orgId, month],
    )
  )[0];
  const rate = Number(payroll?.rate ?? 0) || 160;
  const rows = await query<any>(
    `select cg.id, cg.name, co.name as course_name, ca.name as campus_name,
            coalesce((select sum(case when p.direction='receipt' then p.amount else -p.amount end)
                      from payment p join student s on s.id=p.student_id
                      where coalesce(p.class_group_id, s.class_group_id)=cg.id and p.org_id=$1
                        and to_char(p.paid_at,'YYYY-MM')=$2),0)::numeric as revenue,
            coalesce((select count(*)::int from class_attendance a
                      where a.class_group_id=cg.id and a.org_id=$1 and a.status='present'
                        and to_char(a.class_date,'YYYY-MM')=$2),0) as lessons
     from class_group cg left join course co on co.id=cg.course_id left join campus ca on ca.id=cg.campus_id
     where cg.org_id=$1 order by revenue desc`,
    [orgId, month],
  );
  const items = rows.map((c) => {
    const revenue = Number(c.revenue);
    const cost = round2(Number(c.lessons) * rate);
    return {
      id: c.id,
      name: c.name,
      courseName: c.course_name,
      campusName: c.campus_name,
      revenue,
      lessons: Number(c.lessons),
      rate: round2(rate),
      cost,
      profit: round2(revenue - cost),
      margin: revenue ? Number((((revenue - cost) / revenue) * 100).toFixed(1)) : 0,
    };
  });
  // 教材采购成本计入当月机构毛利（不摊到具体班级，单独列示）
  const textbook = (
    await query<any>(
      `select coalesce(sum(total),0)::numeric as total from textbook_purchase
       where org_id=$1 and to_char(purchased_at,'YYYY-MM')=$2`,
      [orgId, month],
    )
  )[0];
  const textbookCost = round2(Number(textbook?.total ?? 0));
  const orgProfit = round2(items.reduce((n, i) => n + i.profit, 0) - textbookCost);
  return { month, rate: round2(rate), textbookCost, orgProfit, items };
}

export function registerB4Routes(app: FastifyInstance) {
  // ---------------------------------------------------------------- 跟进正文清洗
  app.post('/api/ops/leads/:id/followups', { preHandler: app.authenticate }, async (req) => {
    requirePermission(req.auth, 'lead:update');
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const body = z.object({ content: z.string().min(2).max(300), channel: z.enum(['chat', 'call', 'wecom', 'visit']).default('chat') }).parse(req.body ?? {});
    const lead = (await query<any>(`select * from lead where org_id=$1 and id=$2`, [req.auth.orgId, id]))[0];
    if (!lead) throw new NotFoundError('线索不存在');
    const { raw, cleaned } = followupContent(body.content);
    const row = (
      await query<any>(
        `insert into lead_followup (org_id, lead_id, user_id, channel, content, content_raw)
         values ($1,$2,$3,$4,$5,$6) returning *`,
        [req.auth.orgId, id, req.auth.userId, body.channel, cleaned, raw],
      )
    )[0];
    await query(`update lead set last_follow_at=now(), updated_at=now() where id=$1 and org_id=$2`, [id, req.auth.orgId]);
    await log(req, 'ops.followup.create', 'lead', id, { raw, cleaned });
    return { ok: true, id: row.id, content: cleaned, contentRaw: raw, cleaned: cleaned !== raw };
  });

  // ---------------------------------------------------------------- 转介绍奖励
  app.get('/api/ops/referral-rewards', { preHandler: app.authenticate }, async (req) => {
    requirePermission(req.auth, 'finance:read');
    const rows = await query<any>(
      `select rr.*, s.name as student_name, r.code, r.status as referral_status
       from referral_reward rr join student s on s.id=rr.student_id
       join referral r on r.id=rr.referral_id
       where rr.org_id=$1 order by rr.created_at desc limit 100`,
      [req.auth.orgId],
    );
    return { items: rows.map((r) => ({ ...r, amount: Number(r.amount) })) };
  });

  app.post('/api/ops/referrals/settle', { preHandler: app.authenticate }, async (req) => {
    requirePermission(req.auth, 'finance:create');
    const body = z.object({ studentId: z.string().uuid().optional() }).parse(req.body ?? {});
    const params: unknown[] = [req.auth.orgId];
    let where = `r.org_id=$1 and r.status='enrolled' and r.reward_status='pending' and r.reward_amount > 0`;
    if (body.studentId) {
      params.push(body.studentId);
      where += ` and r.referrer_student_id=$2`;
    }
    const created = await withTx(async (tx) => {
      const rows = await tx.query<any>(
        `insert into referral_reward (org_id, referral_id, student_id, amount, created_by, note)
         select r.org_id, r.id, r.referrer_student_id, r.reward_amount, $${params.length + 1}, '转介绍奖励结算生成应付款'
         from referral r where ${where}
         on conflict (referral_id) do nothing
         returning *`,
        [...params, req.auth.userId],
      );
      if (rows.length) {
        await tx.query(
          `update referral set reward_status='settled' where org_id=$1 and id = any($2::uuid[])`,
          [req.auth.orgId, rows.map((r) => r.referral_id)],
        );
      }
      return rows;
    });
    await log(req, 'ops.referral.settle', 'referral', body.studentId ?? null, { count: created.length, amount: created.reduce((n, r) => n + Number(r.amount), 0) });
    return { settled: created.length, amount: round2(created.reduce((n, r) => n + Number(r.amount), 0)), items: created };
  });

  app.post('/api/ops/referral-rewards/:id/offset', { preHandler: app.authenticate }, async (req) => {
    requirePermission(req.auth, 'finance:create');
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const body = z.object({ billId: z.string().uuid() }).parse(req.body ?? {});
    const result = await withTx(async (tx) => {
      const reward = (await tx.query<any>(`select * from referral_reward where org_id=$1 and id=$2 for update`, [req.auth.orgId, id]))[0];
      if (!reward) throw new NotFoundError('奖励记录不存在');
      if (reward.status !== 'pending') throw new ConflictError('该奖励已抵扣或已付款');
      const bill = (await tx.query<any>(`select * from finance_bill where org_id=$1 and id=$2 and student_id=$3 for update`, [req.auth.orgId, body.billId, reward.student_id]))[0];
      if (!bill) throw new NotFoundError('账单不存在或不属于该学员');
      const outstanding = Number(bill.amount_due) - Number(bill.amount_paid);
      if (outstanding <= 0) throw new ConflictError('该账单已结清，无法抵扣');
      const applied = round2(Math.min(outstanding, Number(reward.amount)));
      const nextDue = round2(Number(bill.amount_due) - applied);
      await tx.query(
        `update finance_bill set amount_due=$1,
           status=case when amount_paid >= $1::numeric then 'paid' when amount_paid > 0 then 'partial' else 'unpaid' end,
           updated_at=now() where id=$2 and org_id=$3`,
        [nextDue, bill.id, req.auth.orgId],
      );
      await tx.query(`update referral_reward set status='offset', bill_id=$1, note=coalesce(note,'')||'；已抵扣账单', settled_at=now() where id=$2`, [bill.id, id]);
      return { applied, billId: bill.id, remainingDue: nextDue, studentId: reward.student_id };
    });
    await recordChange({
      auth: req.auth,
      entityType: 'referral_reward',
      entityId: id,
      action: 'offset',
      after: result,
    });
    await log(req, 'ops.referral.offset', 'referral_reward', id, result);
    return { ok: true, ...result };
  });

  app.post('/api/ops/referral-rewards/:id/pay', { preHandler: app.authenticate }, async (req) => {
    requirePermission(req.auth, 'finance:create');
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const body = z.object({ note: z.string().max(100).optional() }).parse(req.body ?? {});
    const result = await withTx(async (tx) => {
      const reward = (await tx.query<any>(`select * from referral_reward where org_id=$1 and id=$2 for update`, [req.auth.orgId, id]))[0];
      if (!reward) throw new NotFoundError('奖励记录不存在');
      if (reward.status === 'paid') return { paymentId: reward.payment_id, amount: Number(reward.amount), replayed: true, studentId: reward.student_id };
      if (reward.status === 'offset') throw new ConflictError('该奖励已抵扣账单，不能重复付款');
      const payment = (
        await tx.query<any>(
          `insert into payment (org_id, student_id, direction, amount, method, operator_id, note)
           values ($1,$2,'refund',$3,'other',$4,'转介绍奖励付款') returning id`,
          [req.auth.orgId, reward.student_id, reward.amount, req.auth.userId],
        )
      )[0];
      await tx.query(`update referral_reward set status='paid', payment_id=$1, settled_at=now(), note=coalesce(note,'')||$2 where id=$3`, [
        payment.id,
        body.note ? `；${body.note}` : '；已付款',
        id,
      ]);
      return { paymentId: payment.id, amount: Number(reward.amount), replayed: false, studentId: reward.student_id };
    });
    await recordChange({ auth: req.auth, entityType: 'referral_reward', entityId: id, action: 'pay', after: result });
    await log(req, 'ops.referral.pay', 'referral_reward', id, result);
    return { ok: true, ...result };
  });

  // ---------------------------------------------------------------- 统一指标
  app.get('/api/ops/metrics', { preHandler: app.authenticate }, async (req) => {
    requirePermission(req.auth, 'report:read');
    const qs = z.object({ start: z.string().min(8), end: z.string().min(8), campusId: z.string().uuid().optional() }).parse(req.query ?? {});
    return computeUnifiedMetrics(req.auth.orgId, qs.start, qs.end, qs.campusId ?? null);
  });

  // ---------------------------------------------------------------- 同名对象候选
  app.get('/api/ops/entities/resolve', { preHandler: app.authenticate }, async (req) => {
    requirePermission(req.auth, 'student:read');
    const qs = z.object({ type: z.enum(['student', 'class', 'course']), name: z.string().min(1).max(30) }).parse(req.query ?? {});
    const p = new Params();
    let rows: any[] = [];
    if (qs.type === 'student') {
      rows = await query<any>(
        `select s.id, s.name, s.status, s.campus_id, c.name as campus_name, cg.name as class_name
         from student s left join campus c on c.id=s.campus_id left join class_group cg on cg.id=s.class_group_id
         where ${scopeFragment('student', 's', req.auth, p)} and s.name ilike ${p.add(`%${qs.name}%`)}
         order by s.name limit 10`,
        p.values,
      );
    } else if (qs.type === 'class') {
      rows = await query<any>(
        `select cg.id, cg.name, c.name as campus_name, co.name as course_name, cg.status
         from class_group cg left join campus c on c.id=cg.campus_id left join course co on co.id=cg.course_id
         where cg.org_id=${p.add(req.auth.orgId)} and cg.name ilike ${p.add(`%${qs.name}%`)}
         order by cg.name limit 10`,
        p.values,
      );
    } else {
      rows = await query<any>(
        `select id, name, price, duration_min from course
         where org_id=${p.add(req.auth.orgId)} and name ilike ${p.add(`%${qs.name}%`)} order by name limit 10`,
        p.values,
      );
    }
    return {
      type: qs.type,
      keyword: qs.name,
      candidates: rows,
      ambiguous: rows.length > 1,
      message: rows.length === 0 ? '没有匹配对象' : rows.length === 1 ? '唯一匹配' : `匹配到 ${rows.length} 个同名/近似对象，请选择`,
    };
  });
}

/** 跟进正文清洗后入库，同时保留原始输入 */
export function followupContent(raw: string) {
  return { raw: String(raw ?? '').trim(), cleaned: cleanFollowupText(raw) };
}
