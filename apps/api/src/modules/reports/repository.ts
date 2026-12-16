import type { Queryable } from '../../db/client';
import type { AuthContext } from '../../shared/permissions';

export interface BusinessMetrics {
  period: { start: string; end: string };
  campusId: string | null;
  scopeName: string;
  leads: number;
  trials: number;
  attended: number;
  noShow: number;
  conversions: number;
  revenue: number;
  attendanceRate: number;
  conversionRate: number;
  daily: Array<{ day: string; leads: number }>;
}

/**
 * 经营报表口径（与 04-sequences.md 固定）：
 * - 新增线索：期间内创建的线索数
 * - 试听登记：期间内安排的试听数
 * - 到访率：(attended+converted)/(attended+converted+no_show)
 * - 签约：期间内新入学学员数；签约金额 = 新学员 balance 之和（首期口径）
 */
export async function businessSummary(
  q: Queryable,
  auth: AuthContext,
  input: { start: string; end: string; campusId?: string | null; scopeName: string },
): Promise<BusinessMetrics> {
  const rows = await q.query<any>(
    `with lead_stats as (
       select count(*)::int as leads from lead
       where org_id=$1 and created_at >= $3::date and created_at < ($4::date + interval '1 day')
         and ($2::uuid is null or campus_id=$2)
     ), trial_stats as (
       select count(*)::int as trials,
              count(*) filter (where status in ('attended','converted'))::int as attended,
              count(*) filter (where status='no_show')::int as no_show
       from trial
       where org_id=$1 and scheduled_at >= $3::date and scheduled_at < ($4::date + interval '1 day')
         and ($2::uuid is null or campus_id=$2)
     ), conversion_stats as (
       select count(*)::int as conversions, coalesce(sum(balance),0)::numeric as revenue
       from student
       where org_id=$1 and enrolled_at >= $3::date and enrolled_at <= $4::date
         and ($2::uuid is null or campus_id=$2)
     ), daily as (
       select d::date as day,
              (select count(*)::int from lead l
               where l.org_id=$1 and l.created_at::date=d::date
                 and ($2::uuid is null or l.campus_id=$2)) as leads
       from generate_series($3::date, $4::date, interval '1 day') d
     )
     select (select leads from lead_stats) as leads,
            (select trials from trial_stats) as trials,
            (select attended from trial_stats) as attended,
            (select no_show from trial_stats) as no_show,
            (select conversions from conversion_stats) as conversions,
            (select revenue from conversion_stats) as revenue,
            (select json_agg(json_build_object('day', to_char(day,'YYYY-MM-DD'), 'leads', leads)) from daily) as daily`,
    [auth.orgId, input.campusId ?? null, input.start, input.end],
  );
  const r = rows[0] ?? {};
  const attended = Number(r.attended ?? 0);
  const noShow = Number(r.no_show ?? 0);
  const leads = Number(r.leads ?? 0);
  const conversions = Number(r.conversions ?? 0);
  const denom = attended + noShow;
  return {
    period: { start: input.start, end: input.end },
    campusId: input.campusId ?? null,
    scopeName: input.scopeName,
    leads,
    trials: Number(r.trials ?? 0),
    attended,
    noShow,
    conversions,
    revenue: Number(r.revenue ?? 0),
    attendanceRate: denom ? Number(((attended / denom) * 100).toFixed(1)) : 0,
    conversionRate: leads ? Number(((conversions / leads) * 100).toFixed(1)) : 0,
    daily: (r.daily ?? []) as Array<{ day: string; leads: number }>,
  };
}

export async function saveSnapshot(
  q: Queryable,
  auth: AuthContext,
  input: {
    start: string;
    end: string;
    campusId: string | null;
    metrics: BusinessMetrics;
    sessionId: string | null;
  },
): Promise<string> {
  const days = Math.floor((new Date(input.end).getTime() - new Date(input.start).getTime()) / 86400000) + 1;
  const periodType = days === 1 ? 'day' : days <= 7 ? 'week' : days <= 31 ? 'month' : 'custom';
  const rows = await q.query<{ id: string }>(
    `insert into report_snapshot (org_id, campus_id, period_type, period_start, period_end, metrics, generated_by, session_id)
     values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
    [
      auth.orgId,
      input.campusId,
      periodType,
      input.start,
      input.end,
      JSON.stringify(input.metrics),
      auth.userId,
      input.sessionId,
    ],
  );
  return rows[0].id;
}
