import crypto from 'node:crypto';
import QRCode from 'qrcode';
import { env } from '../../config/env';
import { computeUnifiedMetrics, METRIC_DEFINITIONS } from './b4';
import { query, withTx } from '../../db/client';
import type { AuthContext } from '../../shared/permissions';
import { ForbiddenError, NotFoundError, ConflictError, AppError } from '../../shared/errors';

export const PUBLIC_BASE_URL = env.PUBLIC_BASE_URL.replace(/\/$/, '');

export function requirePermission(auth: AuthContext, code: string) {
  if (!auth.permissions.has(code)) {
    throw new ForbiddenError('PERM_DENIED', `当前角色没有 ${code} 权限`);
  }
}

/** REST 写操作审计（无会话上下文，仍写 audit_log，保证所有写操作可追溯） */
export async function auditRest(input: {
  auth: AuthContext;
  requestId: string;
  action: string;
  resourceType: string;
  resourceId?: string | null;
  after?: Record<string, unknown> | null;
  before?: Record<string, unknown> | null;
  ip?: string | null;
  userAgent?: string | null;
}) {
  await query(
    `insert into audit_log (org_id, actor_user_id, actor_role, request_id, action, resource_type,
       resource_id, decision, reason, before, after, ip, user_agent)
     values ($1,$2,$3,$4,$5,$6,$7,'allow',$8,$9,$10,$11,$12)`,
    [
      input.auth.orgId,
      input.auth.userId,
      input.auth.roleKey,
      input.requestId,
      input.action,
      input.resourceType,
      input.resourceId ?? null,
      `rest:scope=${input.auth.scope}`,
      input.before ? JSON.stringify(input.before) : null,
      input.after ? JSON.stringify(input.after) : null,
      input.ip ?? null,
      input.userAgent ?? null,
    ],
  );
}

export async function publicCampaign(slug: string) {
  const rows = await query<any>(
    `select ca.*, co.name as course_name, co.price as course_price, co.duration_min,
            o.name as org_name, c.name as campus_name
     from campaign ca
     join org o on o.id = ca.org_id
     left join course co on co.id = ca.course_id
     left join campus c on c.id = ca.campus_id
     where ca.slug = $1 and ca.status = 'active'
     order by ca.created_at desc limit 1`,
    [slug],
  );
  return rows[0] ?? null;
}

export function landingUrl(slug: string, ref?: string | null) {
  return `${PUBLIC_BASE_URL}/c/${slug}${ref ? `?ref=${encodeURIComponent(ref)}` : ''}`;
}

export async function qrSvg(text: string, width = 240) {
  return QRCode.toString(text, { type: 'svg', margin: 1, width, errorCorrectionLevel: 'M' });
}

export async function registerCampaign(input: {
  slug: string;
  name: string;
  phone: string;
  grade?: string | null;
  ref?: string | null;
  channel?: string | null;
  ip?: string | null;
}) {
  const campaign = await publicCampaign(input.slug);
  if (!campaign) throw new NotFoundError('活动不存在或已结束');
  if (Number(campaign.joined) >= Number(campaign.quota)) throw new ConflictError('活动名额已满');
  const campusId =
    campaign.campus_id ??
    (await query<any>(`select id from campus where org_id=$1 order by created_at limit 1`, [campaign.org_id]))[0]?.id ??
    null;
  if (!campusId) throw new ConflictError('活动未绑定校区，请先在活动中选择校区');

  const referral = input.ref
    ? (
        await query<any>(
          `select * from referral where org_id=$1 and code=$2 limit 1`,
          [campaign.org_id, input.ref.toUpperCase()],
        )
      )[0] ?? null
    : null;

  const existing = await query<any>(
    `select id, student_name, channel, campaign_id from lead
     where org_id=$1 and parent_phone=$2 and merged_into is null limit 1`,
    [campaign.org_id, input.phone],
  );

  if (existing[0]) {
    if (referral && !referral.invitee_lead_id) {
      await query(`update referral set invitee_lead_id=$1, status='registered' where id=$2`, [
        existing[0].id,
        referral.id,
      ]);
    }
    return {
      duplicate: true,
      leadId: existing[0].id,
      campaignId: campaign.id,
      referralCode: referral?.code ?? null,
      orgId: campaign.org_id,
      message: '该手机号已有线索，已归并到原线索，未重复创建',
    };
  }

  const leadId = await withTx(async (tx) => {
    const rows = await tx.query<{ id: string }>(
      `insert into lead (org_id, campus_id, student_name, parent_phone, grade, source, status,
         intention_level, score, next_action, tags, campaign_id, channel, referral_code, created_by)
       values ($1,$2,$3,$4,$5,'campaign','new','medium',60,'活动报名待首次联系',$6,$7,$8,$9,null)
       returning id`,
      [
        campaign.org_id,
        campusId,
        input.name,
        input.phone,
        input.grade ?? null,
        '{活动报名}',
        campaign.id,
        input.channel ?? (referral ? 'referral' : 'campaign'),
        referral?.code ?? null,
      ],
    );
    const id = rows[0].id;
    if (referral) {
      await tx.query(`update referral set invitee_lead_id=$1, status='registered' where id=$2`, [id, referral.id]);
    }
    const claimed = await tx.query<any>(
      `update campaign set joined = joined + 1 where id=$1 and joined < quota returning joined`,
      [campaign.id],
    );
    if (!claimed[0]) throw new ConflictError('活动名额已满');
    await tx.query(
      `insert into wechat_notify_log (org_id, user_id, template, payload, status)
       values ($1,null,'campaign_registered',$2,'simulated')`,
      [campaign.org_id, JSON.stringify({ leadId: id, campaign: campaign.slug })],
    );
    return id;
  });

  return {
    duplicate: false,
    leadId,
    campaignId: campaign.id,
    referralCode: referral?.code ?? null,
    orgId: campaign.org_id,
    message: '报名成功，顾问会在 10 分钟内联系你',
  };
}

export async function createLeadFromChannel(input: {
  token: string;
  externalId: string;
  name: string;
  phone: string;
  grade?: string | null;
  channel?: string | null;
  note?: string | null;
}) {
  const rows = await query<any>(
    `select * from integration_config
     where provider in ('douyin','channel') and status='enabled'
       and (config->>'webhookToken')=$1 limit 1`,
    [input.token],
  );
  const cfg = rows[0];
  if (!cfg) throw new ForbiddenError('PERM_DENIED', '渠道令牌无效或渠道未授权');
  const exists = await query<{ id: string }>(
    `select id from lead where org_id=$1 and external_id=$2 limit 1`,
    [cfg.org_id, input.externalId],
  );
  if (exists[0]) return { leadId: exists[0].id, duplicate: true, reason: 'external_id_exists', orgId: cfg.org_id };
  // 与报名入口保持同一策略：同手机号归并到原线索，不重复建线索
  const samePhone = await query<any>(
    `select id, student_name, channel, external_id from lead
     where org_id=$1 and parent_phone=$2 and merged_into is null limit 1`,
    [cfg.org_id, input.phone],
  );
  if (samePhone[0]) {
    await query(
      `update lead set external_id=coalesce(external_id,$1), channel=coalesce(channel,$2),
         last_follow_at=now() where id=$3`,
      [input.externalId, input.channel ?? cfg.provider, samePhone[0].id],
    );
    return { leadId: samePhone[0].id, duplicate: true, merged: true, reason: 'phone_exists', orgId: cfg.org_id };
  }
  const lead = await query<{ id: string }>(
    `insert into lead (org_id, campus_id, student_name, parent_phone, grade, source, status,
       intention_level, score, channel, external_id, next_action, tags, created_by)
     values ($1,(select id from campus where org_id=$1 order by created_at limit 1),$2,$3,$4,
       'campaign','new','medium',55,$5,$6,'渠道线索待联系',$7,null)
     returning id`,
    [
      cfg.org_id,
      input.name,
      input.phone,
      input.grade ?? null,
      input.channel ?? cfg.provider,
      input.externalId,
      '{外部渠道}',
    ],
  );
  return { leadId: lead[0].id, duplicate: false, orgId: cfg.org_id };
}

export function checkinToken(orgId: string, studentId: string) {
  return crypto.createHmac('sha256', env.JWT_SECRET).update(`checkin:${orgId}:${studentId}`).digest('hex').slice(0, 24);
}

export function verifyCheckinToken(orgId: string, studentId: string, token: string) {
  return crypto.timingSafeEqual(
    Buffer.from(checkinToken(orgId, studentId)),
    Buffer.from(String(token).padEnd(24).slice(0, 24)),
  );
}

export async function verifyApiKey(raw: string) {
  const hash = crypto.createHash('sha256').update(raw).digest('hex');
  const rows = await query<any>(
    `select k.*, o.name as org_name from api_key k join org o on o.id=k.org_id
     where k.key_hash=$1 and k.status='active' limit 1`,
    [hash],
  );
  const key = rows[0];
  if (!key) throw new ForbiddenError('PERM_DENIED', 'API Key 无效或已停用');
  await query(`update api_key set last_used_at=now() where id=$1`, [key.id]);
  return key;
}

export interface OpsOverview {
  period: { month: string; start: string; end: string };
  kpis: Record<string, number>;
  funnel: Array<{ stage: string; count: number }>;
  channels: Array<{ channel: string; leads: number; converted: number }>;
  campuses: Array<Record<string, unknown>>;
  consultants: Array<Record<string, unknown>>;
  growth: Record<string, number>;
  finance: Record<string, number>;
  alerts: Array<{ kind: string; title: string; detail: string; count: number }>;
  lowLessons: Array<Record<string, unknown>>;
  expiringContracts: Array<Record<string, unknown>>;
  metricDefinitions?: Record<string, string>;
}

export async function opsOverview(auth: AuthContext, month?: string, campusId?: string | null): Promise<OpsOverview> {
  const m = /^\d{4}-\d{2}$/.test(month ?? '') ? month! : new Date().toISOString().slice(0, 7);
  const campusFilter = campusId ?? (auth.scope === 'campus' ? auth.campusIds[0] ?? null : null);
  const p = [auth.orgId, m, campusFilter];

  const leadRows = await query<any>(
    `select count(*)::int as leads,
            count(*) filter (where status in ('trial_booked','trial_done','converted'))::int as trial_stage,
            count(*) filter (where status='converted')::int as converted
     from lead where org_id=$1 and to_char(created_at,'YYYY-MM')=$2
       and ($3::uuid is null or campus_id=$3)`,
    p,
  );
  const trialRows = await query<any>(
    `select count(*)::int as trials,
            count(*) filter (where status in ('attended','converted'))::int as attended,
            count(*) filter (where status='no_show')::int as no_show
     from trial where org_id=$1 and to_char(scheduled_at,'YYYY-MM')=$2
       and ($3::uuid is null or campus_id=$3)`,
    p,
  );
  const studentRows = await query<any>(
    `select count(*)::int as students,
            count(*) filter (where status='active')::int as active
     from student where org_id=$1 and ($2::uuid is null or campus_id=$2)`,
    [auth.orgId, campusFilter],
  );
  const financeRows = await query<any>(
    `select coalesce(sum(case when direction='receipt' then amount else -amount end),0)::numeric as revenue,
            coalesce(sum(case when direction='refund' then amount else 0 end),0)::numeric as refunds
     from payment where org_id=$1 and to_char(paid_at,'YYYY-MM')=$2
       and ($3::uuid is null or student_id in (select id from student where org_id=$1 and ($3::uuid is null or campus_id=$3)))`,
    p,
  );
  const billRows = await query<any>(
    `select coalesce(sum(amount_due),0)::numeric as due,
            coalesce(sum(amount_paid),0)::numeric as paid,
            coalesce(sum(greatest(amount_due-amount_paid,0)),0)::numeric as outstanding,
            count(*) filter (where status in ('unpaid','partial') and due_date < current_date)::int as overdue_bills
     from finance_bill b where org_id=$1
       and ($2::uuid is null or student_id in (select id from student where org_id=$1 and ($2::uuid is null or campus_id=$2)))`,
    [auth.orgId, campusFilter],
  );
  const attendanceRows = await query<any>(
    `select count(*) filter (where a.status='present')::int as present,
            count(*) filter (where a.status in ('present','leave','absent'))::int as total
     from class_attendance a where a.org_id=$1 and a.class_date >= current_date - 30
       and ($2::uuid is null or a.campus_id=$2)`,
    [auth.orgId, campusFilter],
  );
  const lessonRows = await query<any>(
    `select coalesce(sum(sc.total_lessons),0)::int as total,
            coalesce(sum(sc.used_lessons),0)::int as used,
            count(*) filter (where sc.remaining_lessons <= 3 and sc.status='active')::int as low_count
     from student_course sc join student s on s.id=sc.student_id
     where sc.org_id=$1 and sc.status='active'
       and ($2::uuid is null or s.campus_id=$2)`,
    [auth.orgId, campusFilter],
  );
  const contractRows = await query<any>(
    `select count(*) filter (where end_date between current_date and current_date + 30 and status='signed')::int as expiring,
            count(*) filter (where end_date < current_date and status='signed')::int as expired
     from student_contract c where org_id=$1
       and ($2::uuid is null or student_id in (select id from student where org_id=$1 and ($2::uuid is null or campus_id=$2)))`,
    [auth.orgId, campusFilter],
  );
  const payrollRows = await query<any>(
    `select coalesce(sum(amount),0)::numeric as payroll from payroll_period
     where org_id=$1 and month=$2`,
    [auth.orgId, m],
  );
  const growthRows = await query<any>(
    `select (select count(*)::int from campaign where org_id=$1 and status='active') as campaigns,
            (select count(*)::int from referral where org_id=$1) as referrals,
            (select count(*)::int from referral where org_id=$1 and status='registered') as referral_registered,
            (select count(*)::int from referral where org_id=$1 and reward_status='pending') as reward_pending,
            (select coalesce(sum(reward_amount),0)::numeric from referral where org_id=$1 and reward_status='pending') as reward_amount`,
    [auth.orgId],
  );
  const channels = await query<any>(
    `select coalesce(channel,'other') as channel, count(*)::int as leads,
            count(*) filter (where status='converted')::int as converted
     from lead where org_id=$1 and to_char(created_at,'YYYY-MM')=$2
       and ($3::uuid is null or campus_id=$3)
     group by 1 order by leads desc`,
    p,
  );
  const campuses = await query<any>(
    `select c.id, c.name,
            count(distinct s.id)::int as students,
            count(distinct l.id)::int as leads,
            coalesce((select sum(p.amount) from payment p join student s2 on s2.id=p.student_id
                      where s2.campus_id=c.id and p.direction='receipt'
                        and to_char(p.paid_at,'YYYY-MM')=$2),0)::numeric as revenue,
            coalesce((select count(*)::int from class_attendance a where a.campus_id=c.id
                      and a.class_date >= current_date - 30),0) as attendance_total,
            coalesce((select count(*)::int from class_attendance a where a.campus_id=c.id
                      and a.class_date >= current_date - 30 and a.status='present'),0) as attendance_present
     from campus c
     left join student s on s.campus_id=c.id
     left join lead l on l.campus_id=c.id and to_char(l.created_at,'YYYY-MM')=$2
     where c.org_id=$1 group by c.id, c.name order by c.name`,
    [auth.orgId, m],
  );
  const consultants = await query<any>(
    `select u.id, u.name,
            count(l.id)::int as leads,
            count(l.id) filter (where l.status='converted')::int as converted,
            coalesce((select sum(p.amount) from payment p where p.operator_id=u.id
                      and p.direction='receipt' and to_char(p.paid_at,'YYYY-MM')=$2),0)::numeric as revenue
     from app_user u
     left join lead l on l.owner_user_id=u.id and to_char(l.created_at,'YYYY-MM')=$2
     where u.org_id=$1 and exists (select 1 from user_role ur join app_role r on r.id=ur.role_id
                                   where ur.user_id=u.id and r.code in ('consultant'))
     group by u.id,u.name order by converted desc, leads desc`,
    [auth.orgId, m],
  );
  const lowLessons = await query<any>(
    `select sc.id, s.name as student_name, co.name as course_name, sc.remaining_lessons, sc.expires_at
     from student_course sc join student s on s.id=sc.student_id join course co on co.id=sc.course_id
     where sc.org_id=$1 and sc.status='active' and sc.remaining_lessons <= 5
       and ($2::uuid is null or s.campus_id=$2)
     order by sc.remaining_lessons asc limit 10`,
    [auth.orgId, campusFilter],
  );
  const expiringContracts = await query<any>(
    `select c.id, s.name as student_name, c.title, c.end_date
     from student_contract c join student s on s.id=c.student_id
     where c.org_id=$1 and c.status='signed' and c.end_date between current_date - 5 and current_date + 30
       and ($2::uuid is null or s.campus_id=$2)
     order by c.end_date asc limit 10`,
    [auth.orgId, campusFilter],
  );
  const overdueLeads = await query<any>(
    `select count(*)::int as overdue from lead
     where org_id=$1 and status in ('new','contacted') and merged_into is null
       and coalesce(next_follow_at, created_at) < now() - interval '3 days'`,
    [auth.orgId],
  );
  const pendingOps = await query<any>(
    `select (select count(*)::int from refund_request where org_id=$1 and status='pending') as refunds,
            (select count(*)::int from approval_request where org_id=$1 and status in ('pending_campus','pending_group')) as approvals,
            (select count(*)::int from leave_request where org_id=$1 and status='pending') as leaves,
            (select count(*)::int from parent_message where org_id=$1 and status='open') as messages`,
    [auth.orgId],
  );

  const leads = Number(leadRows[0]?.leads ?? 0);
  const converted = Number(leadRows[0]?.converted ?? 0);
  const trials = Number(trialRows[0]?.trials ?? 0);
  const attended = Number(trialRows[0]?.attended ?? 0);
  const present = Number(attendanceRows[0]?.present ?? 0);
  const totalAtt = Number(attendanceRows[0]?.total ?? 0);
  const lessonTotal = Number(lessonRows[0]?.total ?? 0);
  const lessonUsed = Number(lessonRows[0]?.used ?? 0);
  const revenue = Number(financeRows[0]?.revenue ?? 0);
  const payroll = Number(payrollRows[0]?.payroll ?? 0);
  const expiring = Number(contractRows[0]?.expiring ?? 0);
  const active = Number(studentRows[0]?.active ?? 0);
  // 看板与报表统一口径（B4）：转化率/收入/课消率/续费率/出勤率共用 computeUnifiedMetrics
  const monthEnd = new Date(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0).getDate();
  const unified = await computeUnifiedMetrics(auth.orgId, `${m}-01`, `${m}-${String(monthEnd).padStart(2, '0')}`).catch(() => null);

  return {
    period: { month: m, start: `${m}-01`, end: `${m}-28` },
    metricDefinitions: METRIC_DEFINITIONS,
    kpis: {
      leads,
      trials,
      attended,
      conversionRate: unified?.conversionRate ?? (leads ? Number(((converted / leads) * 100).toFixed(1)) : 0),
      attendanceRate: unified?.attendanceRate ?? (totalAtt ? Number(((present / totalAtt) * 100).toFixed(1)) : 0),
      consumptionRate: unified?.lessonRate ?? (lessonTotal ? Number(((lessonUsed / lessonTotal) * 100).toFixed(1)) : 0),
      renewalRate: unified?.renewalRate ?? 0,
      revenue: unified?.revenue ?? revenue,
      outstanding: Number(billRows[0]?.outstanding ?? 0),
      due: Number(billRows[0]?.due ?? 0),
      paid: Number(billRows[0]?.paid ?? 0),
      refunds: Number(financeRows[0]?.refunds ?? 0),
      payroll,
      profit: Number((revenue - payroll).toFixed(2)),
      students: Number(studentRows[0]?.students ?? 0),
      activeStudents: active,
      lowLessonStudents: Number(lessonRows[0]?.low_count ?? 0),
      expiringContracts: expiring,
      newStudents: converted,
    },
    funnel: [
      { stage: '线索', count: leads },
      { stage: '试听', count: trials },
      { stage: '到访', count: attended },
      { stage: '签约', count: converted },
    ],
    channels: channels.map((r) => ({
      channel: r.channel,
      leads: Number(r.leads),
      converted: Number(r.converted),
    })),
    campuses: campuses.map((r) => ({
      ...r,
      revenue: Number(r.revenue),
      attendanceRate: Number(r.attendance_total)
        ? Number(((Number(r.attendance_present) / Number(r.attendance_total)) * 100).toFixed(1))
        : 0,
    })),
    consultants: consultants.map((r) => ({ ...r, revenue: Number(r.revenue) })),
    growth: {
      campaigns: Number(growthRows[0]?.campaigns ?? 0),
      referrals: Number(growthRows[0]?.referrals ?? 0),
      referralRegistered: Number(growthRows[0]?.referral_registered ?? 0),
      rewardPending: Number(growthRows[0]?.reward_pending ?? 0),
      rewardAmount: Number(growthRows[0]?.reward_amount ?? 0),
    },
    finance: {
      revenue,
      outstanding: Number(billRows[0]?.outstanding ?? 0),
      overdueBills: Number(billRows[0]?.overdue_bills ?? 0),
      payroll,
      profit: Number((revenue - payroll).toFixed(2)),
    },
    alerts: [
      { kind: 'overdue_lead', title: '超时未跟进线索', detail: '超过 3 天未跟进', count: Number(overdueLeads[0]?.overdue ?? 0) },
      { kind: 'low_lesson', title: '课时不足学员', detail: '剩余 ≤5 课时，建议续费', count: lowLessons.length },
      { kind: 'contract_expiry', title: '合同即将到期', detail: '30 天内到期需续费沟通', count: expiring },
      { kind: 'refund', title: '待审批退费', detail: '退费申请等待处理', count: Number(pendingOps[0]?.refunds ?? 0) },
      { kind: 'approval', title: '待审批事项', detail: '校区/集团审批流', count: Number(pendingOps[0]?.approvals ?? 0) },
      { kind: 'leave', title: '待审批请假', detail: '家长提交的请假申请', count: Number(pendingOps[0]?.leaves ?? 0) },
      { kind: 'message', title: '家长未回复消息', detail: '家长端双向消息待回复', count: Number(pendingOps[0]?.messages ?? 0) },
    ],
    lowLessons,
    expiringContracts,
  };
}

export async function recordChange(input: {
  auth: AuthContext;
  entityType: string;
  entityId: string;
  action: string;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
}) {
  const rows = await query<{ id: string }>(
    `insert into ops_change_log (org_id, entity_type, entity_id, action, before, after, created_by)
     values ($1,$2,$3,$4,$5,$6,$7) returning id`,
    [
      input.auth.orgId,
      input.entityType,
      input.entityId,
      input.action,
      input.before ? JSON.stringify(input.before) : null,
      input.after ? JSON.stringify(input.after) : null,
      input.auth.userId,
    ],
  );
  return rows[0].id;
}

export async function undoChange(auth: AuthContext, changeId?: string) {
  const rows = await query<any>(
    `select * from ops_change_log where org_id=$1 and undone=false
       ${changeId ? 'and id=$2' : ''}
     order by created_at desc limit 1`,
    changeId ? [auth.orgId, changeId] : [auth.orgId],
  );
  const change = rows[0];
  if (!change) throw new NotFoundError('没有可撤销的写操作');
  if (change.entity_type === 'student') {
    await query(`update student set status=$1, updated_at=now() where id=$2 and org_id=$3`, [
      change.before?.status ?? 'active',
      change.entity_id,
      auth.orgId,
    ]);
  } else if (change.entity_type === 'schedule') {
    const b = change.before ?? {};
    await query(
      `update class_schedule set start_at=$1, end_at=$2, status=$3, updated_at=now()
       where id=$4 and org_id=$5`,
      [b.start_at, b.end_at, b.status ?? 'scheduled', change.entity_id, auth.orgId],
    );
  } else if (change.entity_type === 'refund') {
    await query(`update refund_request set status='pending', approved_by=null, decided_at=null where id=$1 and org_id=$2`, [
      change.entity_id,
      auth.orgId,
    ]);
  } else if (change.entity_type === 'campaign') {
    await query(`update campaign set status=$1 where id=$2 and org_id=$3`, [
      change.before?.status ?? 'active',
      change.entity_id,
      auth.orgId,
    ]);
  } else {
    throw new AppError('VALIDATION_FAILED', '该类型写操作暂不支持撤销', 400);
  }
  await query(`update ops_change_log set undone=true where id=$1`, [change.id]);
  return { undone: true, changeId: change.id, entityType: change.entity_type, action: change.action };
}
