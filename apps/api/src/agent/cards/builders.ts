import { randomUUID } from 'node:crypto';
import type { Card, CardAction, CardType } from '@va/shared';
import { formatDateTime, maskPhone } from '../../shared/text';
import type { LeadRow } from '../../modules/leads/repository';
import type { TrialRow } from '../../modules/trials/repository';
import type { StudentRow } from '../../modules/students/repository';
import type { TaskRow } from '../../modules/tasks/repository';
import type { BusinessMetrics } from '../../modules/reports/repository';

export function makeCard<T>(
  cardType: CardType,
  title: string,
  data: T,
  fallbackText: string,
  opts: { subtitle?: string; actions?: CardAction[] } = {},
): Card<T> {
  return {
    v: '1.0',
    type: 'card',
    cardType,
    cardId: `c_${randomUUID()}`,
    title,
    subtitle: opts.subtitle,
    data,
    actions: opts.actions ?? [],
    fallbackText,
  };
}

export const STATUS_LABEL: Record<string, string> = {
  new: '新线索',
  contacted: '已联系',
  trial_booked: '待试听',
  trial_done: '已试听',
  converted: '已转化',
  lost: '已流失',
  booked: '待试听',
  attended: '已到访',
  no_show: '未到访',
  cancelled: '已取消',
  pending: '待处理',
  in_progress: '进行中',
  done: '已完成',
  active: '在读',
  paused: '暂停',
  left: '已离校',
  scheduled: '已排课',
};

export const INTENT_LABEL: Record<string, string> = { high: '高', medium: '中', low: '低' };
export const PRIORITY_LABEL: Record<string, string> = { high: '高', medium: '中', low: '低' };

export function leadListCard(rows: LeadRow[], total: number, title = '线索列表'): Card {
  const items = rows.map((r) => ({
    id: r.id,
    studentName: r.student_name,
    phoneMasked: maskPhone(r.parent_phone),
    status: r.status,
    statusLabel: STATUS_LABEL[r.status] ?? r.status,
    intentionLevel: r.intention_level,
    score: r.score,
    ownerName: r.owner_name,
    nextFollowAt: r.next_follow_at,
    grade: r.grade,
    campusName: r.campus_name,
    tags: r.tags ?? [],
  }));
  return makeCard(
    'lead_list',
    title,
    { items, total },
    `${title}：共 ${total} 条。` + items.map((i) => `${i.studentName}（${i.statusLabel}，${i.score} 分）`).join('、'),
    {
      subtitle: `共 ${total} 条`,
      actions: items.slice(0, 3).map((i, idx) => ({
        id: `profile-${idx}`,
        label: `查看${i.studentName}画像`,
        kind: 'reply' as const,
        payload: { text: `看下${i.studentName}的画像` },
      })),
    },
  );
}

export function leadProfileCard(
  lead: LeadRow & { remark?: string | null },
  profile: {
    ai_summary: string | null;
    intent_score: number | null;
    intent_curve: Array<{ date: string; score: number }>;
    parent_persona: Record<string, unknown>;
    tags: string[];
  } | null,
  followups: Array<{ content: string; channel: string; created_at: string; user_name: string | null }>,
): Card {
  const persona = profile?.parent_persona ?? {};
  const data = {
    lead: {
      id: lead.id,
      studentName: lead.student_name,
      parentName: lead.parent_name,
      phoneMasked: maskPhone(lead.parent_phone),
      grade: lead.grade,
      status: lead.status,
      statusLabel: STATUS_LABEL[lead.status] ?? lead.status,
      intentionLevel: lead.intention_level,
      score: lead.score,
      ownerName: lead.owner_name,
      nextAction: lead.next_action,
      nextFollowAt: lead.next_follow_at,
      tags: lead.tags ?? [],
      remark: lead.remark ?? null,
    },
    summary: profile?.ai_summary ?? '暂无画像摘要，可先完成一次跟进后再查看。',
    intentScore: profile?.intent_score ?? lead.score,
    curve: profile?.intent_curve ?? [],
    persona,
    followups: followups.map((f) => ({
      content: f.content,
      channel: f.channel,
      createdAt: f.created_at,
      userName: f.user_name,
    })),
  };
  const summary = profile?.ai_summary ?? '暂无画像摘要';
  return makeCard(
    'lead_profile',
    `${lead.student_name} · 家长画像`,
    data,
    `${lead.student_name}，意向 ${lead.intention_level}，评分 ${data.intentScore}。${summary}`,
    {
      subtitle: `${STATUS_LABEL[lead.status] ?? lead.status} · ${lead.score} 分`,
      actions: [
        { id: 'trial', label: '约试听', kind: 'reply', payload: { text: `给${lead.student_name}安排试听` } },
        { id: 'follow', label: '查看跟进', kind: 'reply', payload: { text: `看下${lead.student_name}的跟进记录` } },
      ],
    },
  );
}

export function trialListCard(rows: TrialRow[], total: number, title = '试听安排'): Card {
  const items = rows.map((r) => ({
    id: r.id,
    studentName: r.student_name,
    courseName: r.course_name,
    teacherName: r.teacher_name,
    campusName: r.campus_name,
    scheduledAt: r.scheduled_at,
    status: r.status,
    statusLabel: STATUS_LABEL[r.status] ?? r.status,
    parentPhoneMasked: maskPhone(r.parent_phone),
    hasInvite: Boolean(r.invite_token),
  }));
  return makeCard(
    'trial_list',
    title,
    { items, total },
    `${title}：共 ${total} 条。` +
      items.map((i) => `${i.studentName} ${formatDateTime(i.scheduledAt)} ${i.courseName ?? ''}（${i.statusLabel}）`).join('；'),
    {
      subtitle: `共 ${total} 条`,
      actions: items
        .filter((i) => i.status === 'booked')
        .slice(0, 2)
        .map((i, idx) => ({
          id: `invite-${idx}`,
          label: `生成${i.studentName}邀约`,
          kind: 'reply' as const,
          payload: { text: `生成${i.studentName}的试听邀约链接` },
        })),
    },
  );
}

export function trialCreatedCard(t: TrialRow, leadCreated: boolean): Card {
  const data = {
    trialId: t.id,
    leadId: t.lead_id,
    studentName: t.student_name,
    courseName: t.course_name,
    teacherName: t.teacher_name,
    scheduledAt: t.scheduled_at,
    status: t.status,
    leadCreated,
  };
  return makeCard(
    'trial_created',
    '试听已登记',
    data,
    `已为${t.student_name}登记 ${formatDateTime(t.scheduled_at)} 的${t.course_name ?? '课程'}试听，老师：${t.teacher_name ?? '待定'}。`,
    {
      subtitle: `${t.student_name} · ${t.course_name ?? ''} · ${formatDateTime(t.scheduled_at)}`,
      actions: [
        {
          id: 'invite',
          label: '生成邀约链接',
          kind: 'reply',
          payload: { text: `生成${t.student_name}的试听邀约链接` },
        },
        { id: 'today', label: '查看今天的试听', kind: 'reply', payload: { text: '今天有哪些试听' } },
      ],
    },
  );
}

export function inviteLinkCard(t: TrialRow, url: string, channel = 'wecom'): Card {
  return makeCard(
    'invite_link',
    '家长邀约链接',
    {
      url,
      token: t.invite_token,
      studentName: t.student_name,
      courseName: t.course_name,
      scheduledAt: t.scheduled_at,
      channel,
      expiresAt: null,
    },
    `${t.student_name}的试听邀约链接：${url}`,
    {
      subtitle: `${t.student_name} · ${formatDateTime(t.scheduled_at)}`,
      actions: [
        { id: 'open', label: '打开邀约页', kind: 'link', payload: { url } },
        { id: 'copy', label: '复制链接', kind: 'link', payload: { url } },
      ],
    },
  );
}

export function studentListCard(rows: StudentRow[], total: number, title = '学员列表'): Card {
  const items = rows.map((r) => ({
    id: r.id,
    name: r.name,
    className: r.class_name,
    courseName: r.course_name,
    status: r.status,
    statusLabel: STATUS_LABEL[r.status] ?? r.status,
    balance: Number(r.balance),
    parentPhoneMasked: maskPhone(r.parent_phone),
    campusName: r.campus_name,
  }));
  return makeCard(
    'student_list',
    title,
    { items, total },
    `${title}：共 ${total} 名。` + items.map((i) => `${i.name}（${i.className ?? '未分班'}，${i.statusLabel}）`).join('、'),
    { subtitle: `共 ${total} 名` },
  );
}

export function reportCard(m: BusinessMetrics, snapshotId: string | null): Card {
  const kpi = [
    { key: 'leads', label: '新增线索', value: m.leads, unit: '条' },
    { key: 'trials', label: '试听登记', value: m.trials, unit: '节' },
    { key: 'attendance', label: '到访率', value: m.attendanceRate, unit: '%', note: `${m.attended} 到访 / ${m.attended + m.noShow} 应到` },
    { key: 'conversions', label: '签约人数', value: m.conversions, unit: '人' },
    { key: 'revenue', label: '首期金额', value: m.revenue, unit: '元', note: '以学员余额为首期口径' },
  ];
  const funnel = [
    { key: 'leads', label: '线索', value: m.leads },
    { key: 'trials', label: '试听', value: m.trials },
    { key: 'attended', label: '到访', value: m.attended },
    { key: 'conversions', label: '签约', value: m.conversions },
  ];
  return makeCard(
    'report_business',
    '招生经营报表',
    {
      period: m.period,
      scopeName: m.scopeName,
      metrics: m,
      kpi,
      funnel,
      daily: m.daily,
      snapshotId,
      conversionRate: m.conversionRate,
    },
    `${m.period.start} 至 ${m.period.end} · ${m.scopeName}：新增线索 ${m.leads}，试听 ${m.trials}，到访率 ${m.attendanceRate}%，签约 ${m.conversions} 人，首期金额 ¥${m.revenue.toLocaleString('zh-CN')}。`,
    {
      subtitle: `${m.period.start} ~ ${m.period.end} · ${m.scopeName}`,
      actions: [
        { id: 'last', label: '换成上月', kind: 'reply', payload: { text: '出一下上月招生报表' } },
        { id: 'all', label: '全机构口径', kind: 'reply', payload: { text: '出一下本月全机构招生报表' } },
      ],
    },
  );
}

export function taskListCard(rows: TaskRow[], title = '任务列表'): Card {
  const items = rows.map((r) => ({
    id: r.id,
    title: r.title,
    status: r.status,
    statusLabel: STATUS_LABEL[r.status] ?? r.status,
    priority: r.priority,
    priorityLabel: PRIORITY_LABEL[r.priority] ?? r.priority,
    dueAt: r.due_at,
    overdue: Boolean(r.overdue),
    assigneeName: r.assignee_name,
    creatorName: r.creator_name,
  }));
  return makeCard(
    'task_list',
    title,
    { items, total: items.length },
    `${title}：共 ${items.length} 条。` +
      items.map((i) => `${i.title}（${i.statusLabel}${i.overdue ? '，已逾期' : ''}）`).join('；'),
    {
      subtitle: `共 ${items.length} 条`,
      actions: items
        .filter((i) => i.status !== 'done')
        .slice(0, 2)
        .map((i, idx) => ({
          id: `done-${idx}`,
          label: `完成「${i.title.slice(0, 8)}」`,
          kind: 'reply' as const,
          payload: { text: `完成任务：${i.title}` },
        })),
    },
  );
}

export function taskCreatedCard(t: TaskRow, sessionId: string): Card {
  return makeCard(
    'task_created',
    '任务已分派',
    {
      taskId: t.id,
      title: t.title,
      assigneeName: t.assignee_name,
      dueAt: t.due_at,
      priority: t.priority,
      sessionId,
    },
    `已创建任务「${t.title}」并分派给${t.assignee_name ?? '责任人'}，截止 ${formatDateTime(t.due_at)}。`,
    {
      subtitle: `责任人：${t.assignee_name ?? '—'} · 截止 ${formatDateTime(t.due_at)}`,
      actions: [{ id: 'tasks', label: '查看任务列表', kind: 'reply', payload: { text: '我的任务列表' } }],
    },
  );
}

export function taskCompletedCard(t: TaskRow): Card {
  return makeCard(
    'task_completed',
    '任务已完成',
    {
      taskId: t.id,
      title: t.title,
      completedAt: t.completed_at,
      resultNote: t.result_note,
    },
    `任务「${t.title}」已完成${t.result_note ? `，记录：${t.result_note}` : ''}。`,
    { subtitle: formatDateTime(t.completed_at) },
  );
}

export interface CourseCardRow {
  id: string;
  name: string;
  category: string | null;
  price: string | number;
  duration_min: number;
  status: string;
}

export function courseListCard(rows: CourseCardRow[], total: number, title = '课程列表'): Card {
  const items = rows.map((r) => ({
    id: r.id,
    name: r.name,
    category: r.category ?? '未分类',
    price: Number(r.price),
    durationMin: r.duration_min,
    status: r.status,
  }));
  return makeCard(
    'course_list',
    title,
    { items, total },
    `${title}：共 ${total} 门。` + items.map((i) => `${i.name}（¥${i.price}，${i.durationMin} 分钟）`).join('、'),
    { subtitle: `共 ${total} 门课程` },
  );
}

export interface ScheduleCardRow {
  id: string;
  class_name: string;
  course_name: string;
  teacher_name: string | null;
  campus_name: string | null;
  start_at: string;
  end_at: string;
  room: string | null;
  status: string;
  note: string | null;
}

export function scheduleListCard(rows: ScheduleCardRow[], total: number, title = '排课安排'): Card {
  const items = rows.map((r) => ({
    id: r.id,
    className: r.class_name,
    courseName: r.course_name,
    teacherName: r.teacher_name,
    campusName: r.campus_name,
    startAt: r.start_at,
    endAt: r.end_at,
    room: r.room,
    status: r.status,
    statusLabel: STATUS_LABEL[r.status] ?? r.status,
    note: r.note,
  }));
  return makeCard(
    'schedule_list',
    title,
    { items, total },
    `${title}：共 ${total} 节。` +
      items.map((i) => `${i.className} ${formatDateTime(i.startAt)}${i.room ? ` ${i.room}` : ''}`).join('；'),
    {
      subtitle: `共 ${total} 节课`,
    },
  );
}

export interface CommentCardRow {
  id: string;
  student_name: string;
  teacher_name: string | null;
  kind: string;
  score: number | null;
  content: string;
  visible_to_parent: boolean;
  created_at: string;
}

export const COMMENT_KIND_LABEL: Record<string, string> = {
  trial: '试听反馈',
  class: '课堂点评',
  monthly: '月度点评',
  general: '综合反馈',
};

export function commentListCard(rows: CommentCardRow[], total: number, title = '学员点评'): Card {
  const items = rows.map((r) => ({
    id: r.id,
    studentName: r.student_name,
    teacherName: r.teacher_name,
    kind: r.kind,
    kindLabel: COMMENT_KIND_LABEL[r.kind] ?? r.kind,
    score: r.score,
    content: r.content,
    visibleToParent: r.visible_to_parent,
    createdAt: r.created_at,
  }));
  return makeCard(
    'comment_list',
    title,
    { items, total },
    `${title}：共 ${total} 条。` + items.map((i) => `${i.studentName}（${i.score ?? '-'} 分）：${i.content}`).join('；'),
    { subtitle: `共 ${total} 条` },
  );
}

export function followupCreatedCard(input: {
  studentName: string;
  content: string;
  status: string;
  nextAction: string | null;
  nextFollowAt: string | null;
}): Card {
  return makeCard(
    'followup_created',
    '跟进已记录',
    {
      studentName: input.studentName,
      content: input.content,
      status: input.status,
      statusLabel: STATUS_LABEL[input.status] ?? input.status,
      nextAction: input.nextAction,
      nextFollowAt: input.nextFollowAt,
    },
    `已记录${input.studentName}的跟进：${input.content}`,
    { subtitle: input.studentName },
  );
}

export interface SlotOption {
  label: string;
  value: string;
}
export interface SlotSpec {
  key: string;
  label: string;
  type: 'text' | 'enum' | 'datetime' | 'phone' | 'user' | 'ref';
  required?: boolean;
  options?: SlotOption[];
}

export function slotFillCard(intent: string, question: string, slots: SlotSpec[]): Card {
  const optsText = slots
    .flatMap((s) => s.options ?? [])
    .map((o) => o.label)
    .join('、');
  return makeCard(
    'slot_fill',
    slots.length > 1 ? `还差 ${slots.length} 个信息` : '还差 1 个信息',
    { intent, question, slots },
    `${question}${optsText ? `可选：${optsText}` : ''}`,
    { subtitle: question },
  );
}

export function confirmCard(input: {
  actionId: string;
  summary: string;
  impact: string;
  expiresAt: string;
  toolName: string;
  risk?: string;
}): Card {
  return makeCard(
    'confirm',
    '请确认高风险操作',
    {
      actionId: input.actionId,
      summary: input.summary,
      impact: input.impact,
      expiresAt: input.expiresAt,
      toolName: input.toolName,
      risk: input.risk ?? 'high',
    },
    `请确认：${input.summary}。${input.impact}。回复"确认"执行，回复"取消"放弃。`,
    {
      subtitle: '确认后立即生效，10 分钟内有效',
      actions: [
        {
          id: 'ok',
          label: '确认执行',
          kind: 'confirm',
          payload: { actionId: input.actionId },
          style: 'primary',
        },
        { id: 'no', label: '取消', kind: 'cancel', payload: { actionId: input.actionId } },
      ],
    },
  );
}

export function deniedCard(input: {
  reason: string;
  allowedHint: string;
  requestText: string;
  roleName: string;
}): Card {
  return makeCard(
    'permission_denied',
    '这个数据你暂时看不了',
    input,
    `当前角色无法完成该操作：${input.reason}。${input.allowedHint}`,
    {
      subtitle: `当前角色：${input.roleName}`,
      actions: [{ id: 'help', label: '查看我能做什么', kind: 'reply', payload: { text: '你能做什么' } }],
    },
  );
}

export interface DigestSection {
  key: string;
  title: string;
  items: Array<{ id: string; title: string; meta: string; text: string }>;
}

export function digestCard(date: string, sections: DigestSection[]): Card {
  const count = sections.reduce((n, s) => n + s.items.length, 0);
  return makeCard(
    'daily_digest',
    '今日待办',
    { date, sections, total: count },
    `${date} 今日待办 ${count} 项。` + sections.map((s) => `${s.title} ${s.items.length} 项`).join('，'),
    { subtitle: `${date} · 共 ${count} 项` },
  );
}

export function helpCard(groups: Array<{ title: string; examples: Array<{ label: string; text: string }> }>): Card {
  // 兜底可点击建议：把示例指令变成按钮，点击直接发送对应用户话术
  const actions: CardAction[] = groups
    .flatMap((g) => g.examples)
    .slice(0, 6)
    .map((e, i) => ({ id: `suggest_${i}`, label: e.label, kind: 'reply', payload: { text: e.text } }));
  return makeCard(
    'help',
    '我能帮你做这些',
    { groups },
    '我可以帮你登记试听、查线索与画像、出经营报表、分派任务。' +
      groups.map((g) => `${g.title}：${g.examples.map((e) => e.label).join('、')}`).join('；'),
    { actions },
  );
}

export function errorCard(code: string, message: string, retryable = true): Card {
  return makeCard('error', '处理失败', { code, message, retryable }, `${message}${retryable ? '，可以重试。' : ''}`);
}

/* ------------------------- 考勤 / 课消 / 财务 / 合同 ------------------------- */

export const ATTENDANCE_LABEL: Record<string, string> = {
  present: '到场',
  leave: '请假',
  absent: '缺席',
};

export const BILL_LABEL: Record<string, string> = {
  unpaid: '未收',
  partial: '部分收款',
  paid: '已结清',
  refunded: '已退费',
};

export const CONTRACT_LABEL: Record<string, string> = {
  draft: '草稿',
  signed: '已签署',
  expired: '已到期',
  terminated: '已终止',
};

export const MAKEUP_LABEL: Record<string, string> = {
  pending: '待安排',
  scheduled: '已排课',
  done: '已完成',
  cancelled: '已取消',
};

export interface AttendanceCardRow {
  id: string;
  student_name: string;
  class_name: string;
  course_name: string;
  class_date: string;
  status: string;
  lesson_units: string | number;
  note: string | null;
  teacher_name: string | null;
}

export function attendanceListCard(rows: AttendanceCardRow[], total: number, title = '考勤记录'): Card {
  const items = rows.map((r) => ({
    id: r.id,
    studentName: r.student_name,
    className: r.class_name,
    courseName: r.course_name,
    classDate: r.class_date,
    status: r.status,
    statusLabel: ATTENDANCE_LABEL[r.status] ?? r.status,
    lessonUnits: Number(r.lesson_units),
    note: r.note,
    teacherName: r.teacher_name,
  }));
  const present = items.filter((i) => i.status === 'present').length;
  const leave = items.filter((i) => i.status === 'leave').length;
  const absent = items.filter((i) => i.status === 'absent').length;
  return makeCard(
    'attendance_list',
    title,
    { items, total, present, leave, absent },
    `${title}：共 ${total} 条，到场 ${present} / 请假 ${leave} / 缺席 ${absent}。` +
      items.map((i) => `${i.studentName}（${i.statusLabel}）`).join('、'),
    { subtitle: `到场 ${present} · 请假 ${leave} · 缺席 ${absent}` },
  );
}

export interface LessonBalanceRow {
  id: string;
  student_name: string;
  course_name: string;
  class_name: string | null;
  total_lessons: number;
  used_lessons: number;
  remaining_lessons: number;
  expires_at: string | null;
  status: string;
}

export function lessonBalanceCard(rows: LessonBalanceRow[], title = '课时余额'): Card {
  const items = rows.map((r) => ({
    id: r.id,
    studentName: r.student_name,
    courseName: r.course_name,
    className: r.class_name,
    totalLessons: r.total_lessons,
    usedLessons: r.used_lessons,
    remainingLessons: r.remaining_lessons,
    expiresAt: r.expires_at,
    status: r.status,
    statusLabel: r.status === 'active' ? '正常' : r.status === 'exhausted' ? '已用完' : r.status === 'expired' ? '已过期' : '已退费',
  }));
  const totalRemaining = items.reduce((n, i) => n + i.remainingLessons, 0);
  return makeCard(
    'lesson_balance',
    title,
    { items, total: items.length, totalRemaining },
    `${title}：共 ${items.length} 个课时账户，剩余 ${totalRemaining} 课时。` +
      items.map((i) => `${i.studentName} ${i.courseName} 剩余 ${i.remainingLessons}`).join('；'),
    { subtitle: `剩余合计 ${totalRemaining} 课时` },
  );
}

export interface FinanceBillRow {
  id: string;
  student_name: string;
  title: string;
  amount_due: string | number;
  amount_paid: string | number;
  status: string;
  due_date: string | null;
}

export function financeBillCard(rows: FinanceBillRow[], title = '应收账单', extra?: Record<string, unknown>): Card {
  const items = rows.map((r) => ({
    id: r.id,
    studentName: r.student_name,
    title: r.title,
    amountDue: Number(r.amount_due),
    amountPaid: Number(r.amount_paid),
    outstanding: Math.max(0, Number(r.amount_due) - Number(r.amount_paid)),
    status: r.status,
    statusLabel: BILL_LABEL[r.status] ?? r.status,
    dueDate: r.due_date,
  }));
  const due = items.reduce((n, i) => n + i.amountDue, 0);
  const paid = items.reduce((n, i) => n + i.amountPaid, 0);
  const outstanding = items.reduce((n, i) => n + i.outstanding, 0);
  return makeCard(
    'finance_bill',
    title,
    { items, total: items.length, totals: { due, paid, outstanding }, ...(extra ?? {}) },
    `${title}：共 ${items.length} 张，应收 ¥${due}，实收 ¥${paid}，欠费 ¥${outstanding}。` +
      items.map((i) => `${i.studentName} ${i.title}（${i.statusLabel}，欠 ¥${i.outstanding}）`).join('；'),
    { subtitle: `应收 ¥${due} · 实收 ¥${paid} · 欠费 ¥${outstanding}` },
  );
}

export interface PaymentCardRow {
  id: string;
  student_name: string;
  direction: string;
  amount: string | number;
  method: string;
  paid_at: string;
  note: string | null;
  bill_title: string | null;
}

const METHOD_LABEL: Record<string, string> = {
  cash: '现金',
  wechat: '微信',
  alipay: '支付宝',
  bank: '银行转账',
  other: '其他',
};

export function financePaymentCard(rows: PaymentCardRow[], title = '收款流水'): Card {
  const items = rows.map((r) => ({
    id: r.id,
    studentName: r.student_name,
    direction: r.direction,
    directionLabel: r.direction === 'refund' ? '退费' : '收款',
    amount: Number(r.amount),
    method: r.method,
    methodLabel: METHOD_LABEL[r.method] ?? r.method,
    paidAt: r.paid_at,
    note: r.note,
    billTitle: r.bill_title,
  }));
  const receipt = items.filter((i) => i.direction === 'receipt').reduce((n, i) => n + i.amount, 0);
  const refund = items.filter((i) => i.direction === 'refund').reduce((n, i) => n + i.amount, 0);
  return makeCard(
    'finance_payment',
    title,
    { items, total: items.length, receipt, refund, net: receipt - refund },
    `${title}：收款 ¥${receipt}，退费 ¥${refund}，净收 ¥${receipt - refund}。` +
      items.map((i) => `${i.studentName} ${i.directionLabel} ¥${i.amount}（${i.methodLabel}）`).join('；'),
    { subtitle: `净收 ¥${receipt - refund}` },
  );
}

export interface ReconcileData {
  due: number;
  paid: number;
  outstanding: number;
  refund: number;
  bills: FinanceBillRow[];
  payments: PaymentCardRow[];
  period: { start: string | null; end: string | null };
}

export function financeReconcileCard(data: ReconcileData, scopeName: string): Card {
  return makeCard(
    'finance_reconcile',
    '财务对账',
    {
      ...data,
      scopeName,
      billItems: data.bills.map((r) => ({
        id: r.id,
        studentName: r.student_name,
        title: r.title,
        amountDue: Number(r.amount_due),
        amountPaid: Number(r.amount_paid),
        outstanding: Math.max(0, Number(r.amount_due) - Number(r.amount_paid)),
        statusLabel: BILL_LABEL[r.status] ?? r.status,
        dueDate: r.due_date,
      })),
      paymentItems: data.payments.map((r) => ({
        id: r.id,
        studentName: r.student_name,
        direction: r.direction,
        amount: Number(r.amount),
        methodLabel: METHOD_LABEL[r.method] ?? r.method,
        paidAt: r.paid_at,
      })),
    },
    `${scopeName}：应收 ¥${data.due}，实收 ¥${data.paid}，欠费 ¥${data.outstanding}，退费 ¥${data.refund}。`,
    { subtitle: `${scopeName} · 应收 ¥${data.due} · 欠费 ¥${data.outstanding}` },
  );
}

export interface ContractCardRow {
  id: string;
  student_name: string;
  title: string;
  total_amount: string | number;
  total_lessons: number;
  start_date: string;
  end_date: string;
  status: string;
  signed_at: string | null;
  signed_by: string | null;
}

export function contractListCard(rows: ContractCardRow[], title = '合同列表'): Card {
  const today = new Date().toISOString().slice(0, 10);
  const items = rows.map((r) => ({
    id: r.id,
    studentName: r.student_name,
    title: r.title,
    totalAmount: Number(r.total_amount),
    totalLessons: r.total_lessons,
    startDate: r.start_date,
    endDate: r.end_date,
    status: r.status,
    statusLabel: CONTRACT_LABEL[r.status] ?? r.status,
    signedAt: r.signed_at,
    signedBy: r.signed_by,
    expiring: r.status === 'signed' && r.end_date >= today,
  }));
  return makeCard(
    'contract_list',
    title,
    { items, total: items.length },
    `${title}：共 ${items.length} 份。` +
      items.map((i) => `${i.studentName} ${i.title}（${i.statusLabel}，至 ${i.endDate}）`).join('；'),
    { subtitle: `共 ${items.length} 份合同` },
  );
}

export function contractCreatedCard(row: ContractCardRow, compliantNote: string): Card {
  return makeCard(
    'contract_created',
    '合同已签署',
    {
      contractId: row.id,
      studentName: row.student_name,
      title: row.title,
      totalAmount: Number(row.total_amount),
      totalLessons: row.total_lessons,
      startDate: row.start_date,
      endDate: row.end_date,
      status: row.status,
      statusLabel: CONTRACT_LABEL[row.status] ?? row.status,
      signedAt: row.signed_at,
      signedBy: row.signed_by,
      compliance: compliantNote,
    },
    `已为${row.student_name}签署《${row.title}》：${row.total_lessons} 课时 / ¥${Number(row.total_amount)}，${compliantNote}。`,
    { subtitle: `${row.start_date} ~ ${row.end_date} · ${compliantNote}` },
  );
}

export interface MakeupCardRow {
  id: string;
  student_name: string;
  class_name: string | null;
  status: string;
  scheduled_at: string | null;
  note: string | null;
}

export function makeupListCard(rows: MakeupCardRow[], title = '补课安排'): Card {
  const items = rows.map((r) => ({
    id: r.id,
    studentName: r.student_name,
    className: r.class_name,
    status: r.status,
    statusLabel: MAKEUP_LABEL[r.status] ?? r.status,
    scheduledAt: r.scheduled_at,
    note: r.note,
  }));
  return makeCard(
    'makeup_list',
    title,
    { items, total: items.length },
    `${title}：共 ${items.length} 条。` +
      items.map((i) => `${i.studentName}（${i.statusLabel}${i.scheduledAt ? `，${formatDateTime(i.scheduledAt)}` : ''}）`).join('；'),
    { subtitle: `共 ${items.length} 条补课` },
  );
}

export interface OpsColumn {
  key: string;
  label: string;
}

export function opsTableCard(
  title: string,
  columns: OpsColumn[],
  items: Array<Record<string, unknown>>,
  opts: { subtitle?: string; summary?: string; links?: Array<{ label: string; url: string }>; actions?: CardAction[] } = {},
): Card {
  return makeCard(
    'ops_table',
    title,
    { columns, items, total: items.length, summary: opts.summary, links: opts.links ?? [] },
    `${title}：${opts.summary ?? `共 ${items.length} 条`}`,
    { subtitle: opts.subtitle, actions: opts.actions },
  );
}

export function opsAlertCard(
  title: string,
  alerts: Array<{ kind: string; title: string; detail: string; count: number }>,
  extra: Record<string, unknown> = {},
): Card {
  const visible = alerts.filter((a) => a.count > 0);
  return makeCard(
    'ops_alert',
    title,
    { alerts: visible, ...extra },
    `${title}：${visible.map((a) => `${a.title} ${a.count}`).join('、') || '暂无预警'}`,
    { subtitle: `${visible.length} 类预警` },
  );
}
