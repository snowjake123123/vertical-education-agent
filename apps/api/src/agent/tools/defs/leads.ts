import { z } from 'zod';
import { plain } from '../../../db/client';
import { ForbiddenError } from '../../../shared/errors';
import type { ToolDefinition } from '../types';
import { outcome, t } from '../types';
import { leadListCard, leadProfileCard, STATUS_LABEL } from '../../cards/builders';
import {
  assignLeads,
  createLead,
  findLeadsByName,
  findLeadsWithPhone,
  getLead,
  searchLeads,
  updateLead,
  type LeadRow,
} from '../../../modules/leads/repository';
import { getMember } from '../../../modules/members/repository';
import { pickCampusId } from '../helpers';
import { Params, scopeFragment } from '../../../shared/scope-sql';
import { formatDateTime, cleanFollowupText } from '../../../shared/text';
import type { AuthContext } from '../../../shared/permissions';

const search: ToolDefinition = {
  name: 'lead.search',
  description: '查询招生线索列表。用户说查线索、我的线索、高意向线索、公海线索时使用。',
  input: z.object({
    keyword: z.string().max(50).optional(),
    status: z.enum(['new', 'contacted', 'trial_booked', 'trial_done', 'converted', 'lost']).optional(),
    intentionLevel: z.enum(['high', 'medium', 'low']).optional(),
    owner: z.enum(['mine', 'open', 'all']).optional(),
    campusId: z.string().uuid().optional(),
    limit: z.number().int().min(1).max(50).optional(),
  }),
  permission: 'lead:read',
  resource: 'lead',
  risk: 'read',
  allowedScopes: ['org', 'campus', 'own'],
  async handler(ctx, args) {
    const { items, total } = await searchLeads(ctx.tx, ctx.auth, args);
    if (!items.length) {
      return outcome(
        '没有找到符合条件的线索。',
        [],
        'lead',
        [t('lead', 0)],
        { after: { count: 0 } },
      );
    }
    const top = items[0];
    return outcome(
      `共找到 ${total} 条线索，${top.student_name}分数最高（${top.score} 分，${STATUS_LABEL[top.status] ?? top.status}）。`,
      [leadListCard(items, total)],
      'lead',
      [t('lead', items.length)],
      { after: { count: total, filter: args } },
    );
  },
};

const get: ToolDefinition = {
  name: 'lead.get',
  description: '查看单个线索的家长画像、意向曲线与最近跟进。用户说看画像、成交意向时使用。',
  input: z.object({ leadId: z.string().uuid() }),
  permission: 'lead:read',
  resource: 'lead',
  risk: 'read',
  allowedScopes: ['org', 'campus', 'own'],
  async handler(ctx, args) {
    const data = await getLead(ctx.tx, ctx.auth, args.leadId);
    if (!data) {
      return outcome('没有找到符合条件的线索。', [], 'lead', [t('lead', 0)], { after: { count: 0 } });
    }
    const summary = data.profile?.ai_summary ?? '暂无画像摘要。';
    return outcome(
      `${data.lead.student_name}当前${STATUS_LABEL[data.lead.status] ?? data.lead.status}，意向分 ${data.profile?.intent_score ?? data.lead.score}。${summary}`,
      [leadProfileCard(data.lead, data.profile, data.followups)],
      'lead',
      [t('lead', 1), t('lead_profile', data.profile ? 1 : 0), t('lead_followup', data.followups.length)],
      { resourceId: data.lead.id, after: { studentName: data.lead.student_name } },
    );
  },
};

const create: ToolDefinition = {
  name: 'lead.create',
  description: '新建招生线索。用户说新线索、录入线索时使用。手机号重复时提示但不阻塞。',
  input: z
    .object({
      studentName: z.string().min(1).max(30),
      parentPhone: z.string().regex(/^1[3-9]\d{9}$/).optional(),
      parentName: z.string().max(30).optional(),
      grade: z.string().max(20).optional(),
      childAge: z.number().int().min(2).max(18).optional(),
      source: z.enum(['referral', 'wecom', 'walk_in', 'campaign', 'phone', 'other']).optional(),
      remark: z.string().max(200).optional(),
    })
    .refine((v) => Boolean(v.parentPhone || v.grade || v.childAge), {
      message: '手机号、年级、年龄至少提供一项',
    }),
  permission: 'lead:create',
  resource: 'lead',
  risk: 'low',
  allowedScopes: ['org', 'campus', 'own'],
  async handler(ctx, args) {
    const campusId = await pickCampusId(ctx.tx, ctx.auth);
    const dup = args.parentPhone ? await findLeadsWithPhone(ctx.tx, ctx.auth, args.parentPhone) : [];
    const lead = await createLead(ctx.tx, ctx.auth, { ...args, campusId });
    const warn = dup.length ? `提示：该手机号已有 ${dup.length} 条线索，已按新线索创建。` : '';
    return outcome(
      `已新建线索 ${lead.student_name}${lead.grade ? `（${lead.grade}）` : ''}。${warn}`,
      [leadListCard([lead], 1, '新线索已创建')],
      'lead',
      [t('lead', 1, 'write')],
      { resourceId: lead.id, after: { studentName: lead.student_name, phone: lead.parent_phone } },
    );
  },
};

const update: ToolDefinition = {
  name: 'lead.update',
  description: '更新线索状态、意向、下次跟进。用户说标记成已联系、改成高意向时使用。',
  input: z.object({
    leadId: z.string().uuid(),
    status: z.enum(['new', 'contacted', 'trial_booked', 'trial_done', 'converted', 'lost']).optional(),
    intentionLevel: z.enum(['high', 'medium', 'low']).optional(),
    nextAction: z.string().max(100).optional(),
    nextFollowAt: z.string().datetime({ offset: true }).optional(),
    remark: z.string().max(200).optional(),
  }),
  permission: 'lead:update',
  resource: 'lead',
  risk: 'low',
  allowedScopes: ['org', 'campus', 'own'],
  async handler(ctx, args) {
    const { leadId, ...patch } = args;
    const res = await updateLead(ctx.tx, ctx.auth, leadId, patch);
    if (!res) {
      throw new ForbiddenError('SCOPE_DENIED', '这条线索不在你的数据范围内');
    }
    const label = patch.status ? `标记为${STATUS_LABEL[patch.status] ?? patch.status}` : '更新信息';
    return outcome(
      `已把${res.after.student_name}${label}。`,
      [leadListCard([res.after], 1, '线索已更新')],
      'lead',
      [t('lead', 1, 'write')],
      {
        resourceId: res.after.id,
        before: { status: res.before.status, intentionLevel: res.before.intention_level },
        after: { status: res.after.status, intentionLevel: res.after.intention_level },
      },
    );
  },
};

const assign: ToolDefinition = {
  name: 'lead.assign',
  description: '批量转移线索归属。用户说分给、分配给、认领时使用。高风险，需要确认。',
  input: z.object({
    leadIds: z.array(z.string().uuid()).min(1).max(20),
    assigneeUserId: z.string().uuid(),
    reason: z.string().max(100).optional(),
  }),
  permission: 'lead:assign',
  resource: 'lead',
  risk: 'high',
  allowedScopes: ['org', 'campus'],
  async prepare(args) {
    const member = await plain.query<{ name: string }>(`select name from app_user where id = $1`, [args.assigneeUserId]);
    return {
      summary: `把 ${args.leadIds.length} 条线索的归属转给 ${member[0]?.name ?? '指定成员'}`,
      impact: `将更新 lead 表 ${args.leadIds.length} 条记录的归属人，并写入审计`,
    };
  },
  async handler(ctx, args) {
    const member = await getMember(ctx.tx, ctx.auth.orgId, args.assigneeUserId);
    if (!member) throw new ForbiddenError('SCOPE_DENIED', '责任人不存在或已停用');
    const rows = await assignLeads(ctx.tx, ctx.auth, args.leadIds, args.assigneeUserId);
    return outcome(
      `已把 ${rows.length} 条线索转给${member.name}。`,
      [leadListCard(rows, rows.length, '线索已转移')],
      'lead',
      [t('lead', rows.length, 'write')],
      { after: { count: rows.length, assignee: member.name, ids: rows.map((r) => r.id) } },
    );
  },
};

const claim: ToolDefinition = {
  name: 'lead.claim',
  description: '认领公海线索（把未分配线索转给自己）。用户说认领、领取公海线索时使用。',
  input: z
    .object({
      leadIds: z.array(z.string().uuid()).max(20).optional(),
      count: z.number().int().min(1).max(20).optional(),
      keyword: z.string().max(30).optional(),
    })
    .refine((v) => Boolean(v.leadIds?.length || v.count), { message: '请指定线索或认领数量' }),
  permission: 'lead:claim',
  resource: 'lead',
  risk: 'low',
  allowedScopes: ['org', 'campus', 'own'],
  async handler(ctx, args) {
    const params: unknown[] = [ctx.auth.orgId];
    let where = `l.org_id = $1 and l.owner_user_id is null and l.status <> 'lost'`;
    if (ctx.auth.scope === 'campus') {
      params.push(`{${ctx.auth.campusIds.join(',')}}`);
      where += ` and l.campus_id = any($${params.length}::uuid[])`;
    }
    if (args.leadIds?.length) {
      params.push(`{${args.leadIds.join(',')}}`);
      where += ` and l.id = any($${params.length}::uuid[])`;
    }
    if (args.keyword) {
      params.push(`%${args.keyword}%`);
      where += ` and (l.student_name ilike $${params.length} or l.parent_phone ilike $${params.length})`;
    }
    const limit = args.leadIds?.length ?? args.count ?? 1;
    params.push(ctx.auth.userId, limit);
    const claimed = await ctx.tx.query<{ id: string }>(
      `update lead l set owner_user_id = $${params.length - 1}, next_action = coalesce(l.next_action, '首次回访')
       where l.id in (select l2.id from lead l2 where ${where.replace(/l\./g, 'l2.')} order by l2.score desc limit $${params.length})
       returning l.id`,
      params,
    );
    if (!claimed.length) {
      return outcome('公海暂无可认领的线索。', [], 'lead', [t('lead', 0)], { after: { count: 0 } });
    }
    const p2 = new Params();
    const scope = scopeFragment('lead', 'l', ctx.auth, p2);
    const ids = p2.add(`{${claimed.map((c) => c.id).join(',')}}`);
    const rows = await ctx.tx.query<LeadRow>(
      `select l.id, l.student_name, l.parent_name, l.parent_phone, l.grade, l.status,
              l.intention_level, l.score, l.owner_user_id, u.name as owner_name,
              l.next_action, l.next_follow_at, l.campus_id, c.name as campus_name, l.tags, l.updated_at
       from lead l left join app_user u on u.id=l.owner_user_id left join campus c on c.id=l.campus_id
       where ${scope} and l.id = any(${ids}::uuid[])`,
      p2.values,
    );
    await ctx.tx.query(
      `insert into lead_followup (org_id, lead_id, user_id, channel, content) values ($1,$2,$3,'chat',$4)`,
      [ctx.auth.orgId, rows[0].id, ctx.auth.userId, '认领公海线索'],
    );
    return outcome(
      `已认领 ${rows.length} 条公海线索：${rows.map((r) => r.student_name).join('、')}。`,
      [leadListCard(rows, rows.length, '公海线索已认领')],
      'lead',
      [t('lead', rows.length, 'write'), t('lead_followup', 1, 'write')],
      { resourceId: rows[0].id, after: { count: rows.length, ids: rows.map((r) => r.id) } },
    );
  },
};

const followup: ToolDefinition = {
  name: 'lead.followup',
  description: '为线索新增一条跟进记录，并更新下次跟进动作。用户说记录跟进、回访了、联系家长时使用。',
  input: z.object({
    leadId: z.string().uuid(),
    content: z.string().min(2).max(300),
    channel: z.enum(['chat', 'call', 'wecom', 'visit']).optional(),
    nextAction: z.string().max(100).optional(),
    nextFollowAt: z.string().datetime({ offset: true }).optional(),
    status: z.enum(['new', 'contacted', 'trial_booked', 'trial_done', 'converted', 'lost']).optional(),
  }),
  permission: 'lead:update',
  resource: 'lead',
  risk: 'low',
  allowedScopes: ['org', 'campus', 'own'],
  async handler(ctx, args) {
    const data = await getLead(ctx.tx, ctx.auth, args.leadId);
    if (!data) throw new ForbiddenError('SCOPE_DENIED', '这条线索不在你的数据范围内');
    const cleaned = cleanFollowupText(args.content);
    await ctx.tx.query(
      `insert into lead_followup (org_id, lead_id, user_id, channel, content, content_raw, next_action_at)
       values ($1,$2,$3,$4,$5,$6,$7)`,
      [ctx.auth.orgId, args.leadId, ctx.auth.userId, args.channel ?? 'chat', cleaned, args.content, args.nextFollowAt ?? null],
    );
    const nextStatus = args.status ?? (data.lead.status === 'new' ? 'contacted' : data.lead.status);
    await ctx.tx.query(
      `update lead set status=$1,
         next_action = coalesce($2, next_action),
         next_follow_at = coalesce($3, next_follow_at)
       where id=$4 and org_id=$5`,
      [nextStatus, args.nextAction ?? null, args.nextFollowAt ?? null, args.leadId, ctx.auth.orgId],
    );
    const refreshed = await getLead(ctx.tx, ctx.auth, args.leadId);
    const lead = refreshed?.lead ?? data.lead;
    const time = args.nextFollowAt ? `，下次跟进 ${formatDateTime(args.nextFollowAt)}` : '';
    return outcome(
      `已记录${lead.student_name}的跟进：${cleaned}${time}。`,
      [leadProfileCard(lead, refreshed?.profile ?? null, refreshed?.followups ?? [])],
      'lead',
      [t('lead_followup', 1, 'write'), t('lead', 1, 'write')],
      {
        resourceId: args.leadId,
        before: { status: data.lead.status },
        after: { status: nextStatus, content: args.content, nextFollowAt: args.nextFollowAt ?? null },
      },
    );
  },
};

export const leadTools: ToolDefinition[] = [search, get, create, update, assign, claim, followup];

export async function resolveLeadByName(auth: AuthContext, name: string) {
  return findLeadsByName(plain, auth, name, 5);
}
