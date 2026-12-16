import { z } from 'zod';
import type { ToolDefinition } from '../types';
import { outcome, t } from '../types';
import { opsTableCard } from '../../cards/builders';
import { ToolError } from '../../../shared/errors';

const parentVisibility: ToolDefinition = {
  name: 'parent.visibility',
  description: '说明家长端能看到孩子的哪些信息。用户问家长能看到什么、家长可见范围、孩子信息权限时使用。只读。',
  input: z.object({}),
  permission: null,
  resource: 'help',
  risk: 'read',
  allowedScopes: ['org', 'campus', 'own', 'class', 'self'],
  async handler() {
    const items = [
      { module: '课表', detail: '本人孩子的班级课表、上课时间、教室、老师' },
      { module: '考勤', detail: '到场 / 请假 / 缺席记录与出勤统计' },
      { module: '课消', detail: '剩余课时、已用课时、课消流水' },
      { module: '点评', detail: '老师标记为家长可见的课堂点评与成长档案' },
      { module: '作业', detail: '作业内容、提交状态、批改分数与评语' },
      { module: '缴费', detail: '应收账单、实收、欠费、退费与合同' },
      { module: '沟通', detail: '站内消息、请假申请、到离校记录' },
    ];
    return outcome(
      '家长端只展示本人子女的数据，服务端按 parent_user_id 强制过滤，不返回其他学员信息，也不展示内部审计、员工绩效和线索联系方式。',
      [
        opsTableCard('家长可见范围', [
          { key: 'module', label: '模块' },
          { key: 'detail', label: '可见内容' },
        ], items),
      ],
      'help',
      [t('student', 1), t('class_attendance', 1), t('student_course', 1), t('student_comment', 1), t('finance_bill', 1)],
      { after: { modules: items.length } },
    );
  },
};

const funnel: ToolDefinition = {
  name: 'report.funnel',
  description: '查询招生转化漏斗与渠道/顾问归因。用户说转化漏斗、招生漏斗、渠道效果、顾问业绩时使用。只读。',
  input: z.object({ campusId: z.string().uuid().optional() }),
  permission: 'report:read',
  resource: 'report',
  risk: 'read',
  allowedScopes: ['org', 'campus'],
  async handler(ctx, args) {
    if (args.campusId && ctx.auth.scope === 'campus' && !ctx.auth.campusIds.includes(args.campusId)) {
      throw new ToolError('SCOPE_DENIED', '该校区不在你的数据范围内');
    }
    const campusId = args.campusId ?? (ctx.auth.scope === 'campus' ? ctx.auth.campusIds[0] ?? null : null);
    const leads = await ctx.tx.query<any>(
      `select count(*)::int as total,
              count(*) filter (where status='contacted')::int as contacted,
              count(*) filter (where status in ('trial_booked','trial_done'))::int as trial,
              count(*) filter (where status='converted')::int as converted
       from lead where org_id=$1 and ($2::uuid is null or campus_id=$2)`,
      [ctx.auth.orgId, campusId],
    );
    const trials = await ctx.tx.query<any>(
      `select count(*)::int as total, count(*) filter (where status='attended')::int as attended
       from trial where org_id=$1`,
      [ctx.auth.orgId],
    );
    const consultants = await ctx.tx.query<any>(
      `select u.name, count(l.id)::int as leads,
              count(l.id) filter (where l.status='converted')::int as converted
       from app_user u
       left join lead l on l.owner_user_id=u.id
       where u.org_id=$1 and exists (
         select 1 from user_role ur join app_role r on r.id=ur.role_id
         where ur.user_id=u.id and r.code='consultant')
       group by u.id,u.name order by converted desc, leads desc limit 10`,
      [ctx.auth.orgId],
    );
    const l = leads[0] ?? {};
    const rows = [
      { stage: '线索', count: Number(l.total ?? 0) },
      { stage: '已联系', count: Number(l.contacted ?? 0) },
      { stage: '已约试听', count: Number(l.trial ?? 0) },
      { stage: '试听到访', count: Number(trials[0]?.attended ?? 0) },
      { stage: '签约转化', count: Number(l.converted ?? 0) },
    ];
    return outcome(
      `招生转化漏斗：线索 ${rows[0].count} → 已联系 ${rows[1].count} → 试听 ${rows[2].count} → 到访 ${rows[3].count} → 签约 ${rows[4].count}。`,
      [
        opsTableCard('招生转化漏斗', [
          { key: 'stage', label: '阶段' },
          { key: 'count', label: '数量' },
        ], rows),
        opsTableCard('顾问业绩', [
          { key: 'name', label: '顾问' },
          { key: 'leads', label: '线索' },
          { key: 'converted', label: '成交' },
        ], consultants),
      ],
      'report',
      [t('lead', rows[0].count), t('trial', Number(trials[0]?.total ?? 0)), t('app_user', consultants.length)],
      { after: { funnel: rows, consultants: consultants.length } },
    );
  },
};

const auditList: ToolDefinition = {
  name: 'audit.list',
  description: '查询审计日志。用户说审计日志、操作日志、谁改了什么、审计记录时使用。只读。',
  input: z.object({
    keyword: z.string().max(40).optional(),
    decision: z.enum(['allow', 'deny']).optional(),
  }),
  permission: 'audit:read',
  resource: 'report',
  risk: 'read',
  allowedScopes: ['org', 'campus'],
  async handler(ctx, args) {
    const params: any[] = [ctx.auth.orgId];
    const where = ['a.org_id=$1'];
    if (args.decision) {
      params.push(args.decision);
      where.push(`a.decision=$${params.length}`);
    }
    if (args.keyword) {
      params.push(`%${args.keyword}%`);
      where.push(`(a.action ilike $${params.length} or coalesce(a.reason,'') ilike $${params.length})`);
    }
    const rows = await ctx.tx.query<any>(
      `select a.id, a.created_at, a.actor_role, u.name as actor_name, a.action,
              a.resource_type, a.decision, a.reason
       from audit_log a left join app_user u on u.id=a.actor_user_id
       where ${where.join(' and ')} order by a.created_at desc limit 30`,
      params,
    );
    const items = rows.map((r) => ({
      time: new Date(r.created_at).toLocaleString('zh-CN'),
      actor: r.actor_name ?? r.actor_role,
      action: r.action,
      resource: r.resource_type,
      decision: r.decision === 'allow' ? '允许' : '拒绝',
      reason: r.reason ?? '',
    }));
    return outcome(
      `最近 ${items.length} 条审计记录，其中拒绝 ${rows.filter((r) => r.decision === 'deny').length} 条。`,
      [
        opsTableCard('审计日志', [
          { key: 'time', label: '时间' },
          { key: 'actor', label: '操作人' },
          { key: 'action', label: '动作' },
          { key: 'resource', label: '资源' },
          { key: 'decision', label: '结果' },
          { key: 'reason', label: '原因' },
        ], items),
      ],
      'report',
      [t('audit_log', items.length)],
      { after: { count: items.length } },
    );
  },
};

const campusList: ToolDefinition = {
  name: 'campus.list',
  description: '查看校区列表与当前数据范围。用户说切换校区、有哪些校区、校区数据时使用。只读。',
  input: z.object({}),
  permission: null,
  resource: 'report',
  risk: 'read',
  allowedScopes: ['org', 'campus', 'own', 'class', 'self'],
  async handler(ctx) {
    const rows = await ctx.tx.query<any>(
      `select c.id, c.name, c.address,
              (select count(*)::int from student s where s.campus_id=c.id and s.org_id=c.org_id) as students
       from campus c where c.org_id=$1 order by c.name`,
      [ctx.auth.orgId],
    );
    const current = ctx.auth.scope === 'campus'
      ? rows.filter((r) => ctx.auth.campusIds.includes(r.id)).map((r) => r.name).join('、') || '未绑定校区'
      : '全机构';
    const items = rows.map((r) => ({ name: r.name, students: r.students, address: r.address ?? '—' }));
    return outcome(
      `当前数据范围：${current}。共 ${rows.length} 个校区，可在「经营 → 经营总览」切换校区查看对比数据。`,
      [
        opsTableCard('校区列表', [
          { key: 'name', label: '校区' },
          { key: 'students', label: '学员数' },
          { key: 'address', label: '地址' },
        ], items, { summary: `当前范围：${current}` }),
      ],
      'report',
      [t('campus', items.length), t('student', items.reduce((n, r) => n + Number(r.students), 0))],
      { after: { count: items.length, current } },
    );
  },
};

const importGuide: ToolDefinition = {
  name: 'student.import_guide',
  description: '说明学员与课时余额批量导入方式、模板与校验规则。用户说导入学员、数据迁移、旧系统导入时使用。只读，不执行写入。',
  input: z.object({}),
  permission: 'student:create',
  resource: 'help',
  risk: 'read',
  allowedScopes: ['org', 'campus'],
  async handler(ctx) {
    const rows = await ctx.tx.query<any>(
      `select count(*)::int as students,
              (select count(*)::int from student_course where org_id=$1 and status='active') as accounts
       from student where org_id=$1`,
      [ctx.auth.orgId],
    );
    const steps = [
      { step: '1', detail: '下载模板：姓名、家长手机号、课程名称、总课时、已用课时、到期日期' },
      { step: '2', detail: '在「经营 → 平台与开放 → 数据迁移」粘贴 JSON 行或上传文件' },
      { step: '3', detail: '系统逐行校验并返回成功/失败行，失败行标注原因，不中断其他行' },
      { step: '4', detail: '导入为显式写操作，写入学员、课时账户并记审计' },
    ];
    return outcome(
      `当前机构已有 ${rows[0]?.students ?? 0} 名学员、${rows[0]?.accounts ?? 0} 个课时账户。批量导入需在经营中心执行，聊天这里只做说明，不会直接改数据。`,
      [
        opsTableCard('学员导入步骤', [
          { key: 'step', label: '步骤' },
          { key: 'detail', label: '说明' },
        ], steps),
      ],
      'help',
      [t('student', Number(rows[0]?.students ?? 0)), t('student_course', Number(rows[0]?.accounts ?? 0))],
      { after: { students: Number(rows[0]?.students ?? 0) } },
    );
  },
};

export const insightTools: ToolDefinition[] = [parentVisibility, funnel, auditList, campusList, importGuide];
