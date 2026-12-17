import { z } from 'zod';
import { env } from '../../../config/env';
import { ToolError } from '../../../shared/errors';
import { formatDateTime } from '../../../shared/text';
import type { ToolDefinition } from '../types';
import type { LeadRow } from '../../../modules/leads/repository';
import { outcome, t } from '../types';
import { inviteLinkCard, trialCreatedCard, trialListCard } from '../../cards/builders';
import {
  createLead,
  getLead,
  findLeadsByName,
} from '../../../modules/leads/repository';
import {
  createTrial,
  findDuplicateTrial,
  findTrialsByName,
  getTrial,
  listTrials,
  recordTrialResult,
  setInviteToken,
} from '../../../modules/trials/repository';
import { courseById, dayRange, inviteUrl, makeInviteToken, pickCampusId } from '../helpers';

const create: ToolDefinition = {
  name: 'trial.create',
  description:
    '为学员登记试听并生成家长邀约链接。用户说约试听、安排试听、登记试听时使用。必须已知学员姓名、家长手机号、课程和时间。',
  input: z.object({
    studentName: z.string().min(1).max(30),
    parentPhone: z.string().regex(/^1[3-9]\d{9}$/),
    courseId: z.string().uuid(),
    scheduledAt: z.string().datetime({ offset: true }),
    teacherId: z.string().uuid().optional(),
    leadId: z.string().uuid().optional(),
    durationMin: z.number().int().min(15).max(180).optional(),
    remark: z.string().max(200).optional(),
  }),
  permission: 'trial:create',
  resource: 'trial',
  risk: 'low',
  allowedScopes: ['org', 'campus', 'own'],
  async handler(ctx, args) {
    const course = await courseById(ctx.tx, ctx.auth.orgId, args.courseId);
    if (!course) throw new ToolError('VALIDATION_FAILED', '课程不存在，请重新选择');

    let lead: LeadRow | null = args.leadId ? (await getLead(ctx.tx, ctx.auth, args.leadId))?.lead ?? null : null;
    if (!lead) {
      const matches = await findLeadsByName(ctx.tx, ctx.auth, args.studentName, 5);
      lead = matches[0] ?? null;
    }
    let leadCreated = false;
    let campusId: string;
    let leadId: string;
    if (lead) {
      leadId = lead.id;
      campusId = lead.campus_id;
    } else {
      campusId = await pickCampusId(ctx.tx, ctx.auth);
      const created = await createLead(ctx.tx, ctx.auth, {
        studentName: args.studentName,
        parentPhone: args.parentPhone,
        campusId,
        remark: args.remark ?? '试听登记时自动创建',
      });
      lead = created;
      leadId = created.id;
      leadCreated = true;
    }
    const leadRow: LeadRow = lead;

    const range = dayRange(args.scheduledAt);
    const dup = await findDuplicateTrial(ctx.tx, ctx.auth.orgId, leadId, args.courseId, range.start, range.end);
    if (dup.length) {
      // 同线索同课程同日只保留一条 booked：复用已有试听，不重复创建
      const existing = await getTrial(ctx.tx, ctx.auth, dup[0].id);
      if (existing) {
        const token = existing.invite_token ?? makeInviteToken();
        await setInviteToken(ctx.tx, ctx.auth, existing.id, token);
        const fresh = (await getTrial(ctx.tx, ctx.auth, existing.id)) ?? existing;
        const url = inviteUrl(token);
        return outcome(
          `${fresh.student_name}在${formatDateTime(fresh.scheduled_at)}已有${course.name}试听，已复用该记录并生成家长邀约链接。`,
          [trialListCard([fresh], 1, '已有试听（复用）'), inviteLinkCard(fresh, url)],
          'trial',
          [t('trial', 1, 'write')],
          {
            resourceId: fresh.id,
            after: { reused: true, trialId: fresh.id, inviteUrl: url },
            result: { trialId: fresh.id, leadId, inviteUrl: url, reused: true },
          },
        );
      }
    }

    const token = makeInviteToken();
    const trial = await createTrial(ctx.tx, ctx.auth, {
      leadId,
      studentName: args.studentName,
      parentName: leadRow.parent_name,
      parentPhone: args.parentPhone,
      courseId: args.courseId,
      teacherId: args.teacherId ?? null,
      consultantId: leadRow.owner_user_id ?? ctx.auth.userId,
      scheduledAt: args.scheduledAt,
      durationMin: args.durationMin ?? course.duration_min,
      campusId,
      inviteToken: token,
    });
    await setInviteToken(ctx.tx, ctx.auth, trial.id, token);
    const scheduled = new Date(args.scheduledAt);
    const remindAt = new Date(scheduled.getTime() - 86400000).toISOString();
    const currentStatus = leadRow.status;
    if (currentStatus !== 'converted' && currentStatus !== 'trial_done') {
      await ctx.tx.query(`update lead set status = 'trial_booked', next_action = $1, next_follow_at = $2 where id = $3`, [
        '试听前一天确认到访',
        remindAt,
        leadId,
      ]);
    }
    await ctx.tx.query(
      `insert into lead_followup (org_id, lead_id, user_id, channel, content) values ($1,$2,$3,'chat',$4)`,
      [ctx.auth.orgId, leadId, ctx.auth.userId, `通过对话登记试听：${course.name} ${formatDateTime(args.scheduledAt)}`],
    );

    const fresh = (await getTrial(ctx.tx, ctx.auth, trial.id)) ?? trial;
    const url = inviteUrl(token);
    const text = `已为${fresh.student_name}登记${formatDateTime(fresh.scheduled_at)}的${course.name}试听${fresh.teacher_name ? `，试听老师${fresh.teacher_name}` : ''}，并生成家长邀约链接。${leadCreated ? '（已同时建立线索）' : ''}`;
    return outcome(
      text,
      [trialCreatedCard(fresh, leadCreated), inviteLinkCard(fresh, url)],
      'trial',
      [
        t('trial', 1, 'write'),
        t('lead', leadCreated ? 2 : 1, 'write'),
        t('lead_followup', 1, 'write'),
      ],
      {
        resourceId: fresh.id,
        after: {
          studentName: fresh.student_name,
          scheduledAt: fresh.scheduled_at,
          courseName: course.name,
          inviteToken: token,
          inviteUrl: url,
          leadId,
        },
        result: { trialId: fresh.id, leadId, inviteUrl: url },
      },
    );
  },
};

const list: ToolDefinition = {
  name: 'trial.list',
  description: '查询试听安排。用户说今天有哪些试听、我的试听安排时使用。',
  input: z.object({
    dateFrom: z.string().datetime({ offset: true }).optional(),
    dateTo: z.string().datetime({ offset: true }).optional(),
    status: z.enum(['booked', 'confirmed', 'attended', 'no_show', 'cancelled', 'converted']).optional(),
    mineOnly: z.boolean().optional(),
    studentName: z.string().max(30).optional(),
  }),
  permission: 'trial:read',
  resource: 'trial',
  risk: 'read',
  allowedScopes: ['org', 'campus', 'own', 'class', 'self'],
  async handler(ctx, args) {
    const { items, total } = await listTrials(ctx.tx, ctx.auth, args);
    const title = args.dateFrom ? '试听安排' : '试听列表';
    if (!items.length) {
      return outcome('没有找到符合条件的试听安排。', [], 'trial', [t('trial', 0)], { after: { count: 0 } });
    }
    return outcome(
      `共 ${total} 条试听安排，最近一条是${items[0].student_name} ${formatDateTime(items[0].scheduled_at)}。`,
      [trialListCard(items, total, title)],
      'trial',
      [t('trial', items.length)],
      { after: { count: total } },
    );
  },
};

const record: ToolDefinition = {
  name: 'trial.record_result',
  description: '回填试听结果并推进线索状态。用户说试听到了、没到访、试听反馈时使用。',
  input: z.object({
    trialId: z.string().uuid(),
    result: z.enum(['attended', 'no_show', 'cancelled']),
    note: z.string().max(200).optional(),
  }),
  permission: 'trial:update',
  resource: 'trial',
  risk: 'low',
  allowedScopes: ['org', 'campus', 'own'],
  async handler(ctx, args) {
    const res = await recordTrialResult(ctx.tx, ctx.auth, args.trialId, args.result, args.note ?? null);
    if (!res) throw new ToolError('SCOPE_DENIED', '这条试听不在你的数据范围内');
    if (args.result === 'attended' && res.after.lead_id) {
      await ctx.tx.query(
        `update lead set status = case when status in ('new','contacted','trial_booked') then 'trial_done' else status end,
           next_action = '推进签约' where id = $1 and org_id = $2`,
        [res.after.lead_id, ctx.auth.orgId],
      );
    }
    const label = args.result === 'attended' ? '已到访' : args.result === 'no_show' ? '未到访' : '已取消';
    return outcome(
      `已回填${res.after.student_name}的试听结果：${label}${args.note ? `，备注：${args.note}` : ''}。`,
      [trialListCard([res.after], 1, '试听结果已回填')],
      'trial',
      [t('trial', 1, 'write'), t('lead', args.result === 'attended' ? 1 : 0, 'write')],
      {
        resourceId: res.after.id,
        before: { status: res.before.status },
        after: { status: res.after.status, resultNote: args.note ?? null },
      },
    );
  },
};

const invite: ToolDefinition = {
  name: 'invite.create',
  description: '为试听生成或复用家长邀约链接。用户说发邀约、邀约链接、发给家长时使用。',
  input: z.object({
    trialId: z.string().uuid(),
    channel: z.enum(['wecom', 'miniprogram', 'sms']).optional(),
  }),
  permission: 'trial:update',
  resource: 'trial',
  risk: 'low',
  allowedScopes: ['org', 'campus', 'own'],
  async handler(ctx, args) {
    const trial = await getTrial(ctx.tx, ctx.auth, args.trialId);
    if (!trial) throw new ToolError('SCOPE_DENIED', '这条试听不在你的数据范围内');
    const token = trial.invite_token ?? makeInviteToken();
    await setInviteToken(ctx.tx, ctx.auth, trial.id, token);
    const fresh = (await getTrial(ctx.tx, ctx.auth, trial.id)) ?? trial;
    const url = inviteUrl(token);
    return outcome(
      `${fresh.student_name}的试听邀约链接已生成：${url}`,
      [inviteLinkCard(fresh, url, args.channel ?? 'wecom')],
      'trial',
      [t('trial', 1, 'write')],
      { resourceId: fresh.id, after: { inviteToken: token, inviteUrl: url } },
    );
  },
};

const convert: ToolDefinition = {
  name: 'trial.convert',
  description: '把试听（待试听/已确认/已到访）转为正式学员，创建学员、课时、账单和合同。用户说转学员、报名、成交时使用。',
  input: z.object({
    trialId: z.string().uuid().optional(),
    studentName: z.string().max(30).optional(),
    classGroupId: z.string().uuid().optional(),
    planId: z.string().uuid().optional(),
  }),
  permission: 'student:create',
  resource: 'student',
  risk: 'low',
  allowedScopes: ['org', 'campus', 'own'],
  async handler(ctx, args) {
    let trialId = args.trialId;
    if (!trialId && args.studentName) {
      const found = await findTrialsByName(ctx.tx, ctx.auth, args.studentName, 5);
      trialId = found[0]?.id;
    }
    if (!trialId) throw new ToolError('VALIDATION_FAILED', '请提供要转学员的试听记录或学员姓名');
    const { convertTrial } = await import('../../../modules/ops/closure');
    let res: Awaited<ReturnType<typeof convertTrial>>;
    try {
      res = await convertTrial(ctx.auth, trialId, { classGroupId: args.classGroupId, planId: args.planId });
    } catch (err) {
      throw new ToolError('CONFLICT', (err as Error).message);
    }
    return outcome(
      res.replayed
        ? `${res.studentName}已是从该试听转来的学员，无需重复创建。`
        : `已把${res.studentName}转为正式学员：创建${res.lessons}课时、账单 ¥${res.amount}、合同（待签署），并回写试听状态为已转化。`,
      [],
      'student',
      [t('student', res.replayed ? 0 : 1, 'write'), t('trial', 1, 'write'), t('finance_bill', res.replayed ? 0 : 1, 'write')],
      {
        resourceId: res.studentId,
        after: { ...res },
        result: { ...res },
      },
    );
  },
};

export const trialTools: ToolDefinition[] = [create, list, record, invite, convert];

export async function resolveTrialByName(auth: Parameters<typeof findTrialsByName>[1], name: string) {
  const { plain } = await import('../../../db/client');
  return findTrialsByName(plain, auth, name, 5);
}

export const PUBLIC_INVITE_BASE = env.PUBLIC_BASE_URL;
