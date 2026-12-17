import type { AuthContext } from '../../shared/permissions';
import { plain, query } from '../../db/client';
import { listScopedLeads } from '../../modules/leads/repository';
import { listScopedTrials } from '../../modules/trials/repository';
import { listScopedStudents } from '../../modules/students/repository';
import { listTasks } from '../../modules/tasks/repository';
import { searchMembers, listCampus } from '../../modules/members/repository';
import { INTENTS, getIntent, type IntentSpec } from './catalog';
import {
  extractPhone,
  intentionFromText,
  normalizeDateTime,
  parsePeriod,
  priorityFromText,
  statusFromText,
  trialResultFromText,
} from '../slots/normalizers';

export interface RuleDraft {
  intent: string;
  slots: Record<string, unknown>;
  missing: string[];
}

export interface RuleResult {
  intent: string;
  tool: string;
  slots: Record<string, unknown>;
  missing: string[];
  confidence: number;
  cancelled?: boolean;
}

interface Data {
  courses: Array<{ id: string; name: string }>;
  classes: Array<{ id: string; name: string; course_name: string }>;
  campuses: Array<{ id: string; name: string }>;
  members: Array<{ id: string; name: string; role_code: string; role_name: string }>;
  leads: Awaited<ReturnType<typeof listScopedLeads>>;
  students: Awaited<ReturnType<typeof listScopedStudents>>;
  trials: Awaited<ReturnType<typeof listScopedTrials>>;
  tasks: Awaited<ReturnType<typeof listTasks>>;
  schedules: Array<{ id: string; class_name: string; course_name: string; start_at: string; class_group_id: string }>;
}

const EMPTY: Data = {
  courses: [],
  classes: [],
  campuses: [],
  members: [],
  leads: [],
  students: [],
  trials: [],
  tasks: [],
  schedules: [],
};

async function loadData(auth: AuthContext): Promise<Data> {
  try {
    const [courses, classes, campuses, members, leads, students, trials, tasks, schedules] = await Promise.all([
      query<{ id: string; name: string }>(
        `select id, name from course where org_id=$1 and status='active' order by name`,
        [auth.orgId],
      ),
      query<{ id: string; name: string; course_name: string }>(
        `select cg.id, cg.name, co.name as course_name from class_group cg
         join course co on co.id=cg.course_id where cg.org_id=$1 and cg.status='active' order by cg.name`,
        [auth.orgId],
      ),
      listCampus(plain, auth.orgId),
      searchMembers(plain, auth.orgId),
      listScopedLeads(plain, auth, 500),
      listScopedStudents(plain, auth, 500),
      listScopedTrials(plain, auth, 300),
      listTasks(plain, auth, { scope: 'mine', limit: 50 }),
      query<{ id: string; class_name: string; course_name: string; start_at: string; class_group_id: string }>(
        `select s.id, cg.name as class_name, co.name as course_name, s.start_at, s.class_group_id
         from class_schedule s join class_group cg on cg.id=s.class_group_id join course co on co.id=s.course_id
         where s.org_id=$1 and s.start_at >= current_date - 2 and s.start_at <= current_date + 3
           and s.status <> 'cancelled' order by s.start_at limit 100`,
        [auth.orgId],
      ),
    ]);
    return { courses, classes, campuses, members, leads, students, trials, tasks, schedules };
  } catch (err) {
    console.error('[resolver] loadData failed', err);
    return EMPTY;
  }
}

function norm(s: string): string {
  return s.replace(/\s+/g, '').toLowerCase();
}

function matchNamed<T>(text: string, rows: T[], nameOf: (row: T) => string): T | null {
  const t = norm(text);
  const hits = rows
    .filter((r) => nameOf(r) && t.includes(norm(nameOf(r))))
    .sort((a, b) => nameOf(b).length - nameOf(a).length);
  return hits[0] ?? null;
}

/** 「李老师」这类称呼没有全名时，按姓氏匹配成员（M12-03 指代 + 指人） */
function matchMemberLoose<T extends { name: string }>(text: string, rows: T[]): T | null {
  const direct = matchNamed(text, rows, (r) => r.name);
  if (direct) return direct;
  const m = text.match(/([\u4e00-\u9fa5])老师/);
  if (!m) return null;
  return rows.filter((r) => r.name.startsWith(m[1])).sort((a, b) => a.name.length - b.name.length)[0] ?? null;
}

const REF_PRONOUN = /(他|她|它|刚才|刚刚|上面|上一条|上一位|那个|这个)/;

/** 多轮指代：把「刚才那个线索/他」解析到上一轮工具结果（M12-03） */
function referenceSlots(
  text: string,
  ref?: { tool: string; ids: string[] } | null,
): Record<string, unknown> {
  if (!ref || !ref.ids?.length || !REF_PRONOUN.test(text)) return {};
  if (ref.tool.startsWith('lead')) return { leadId: ref.ids[0] };
  if (ref.tool.startsWith('student')) return { __studentId: ref.ids[0] };
  return {};
}

function matchCourse(text: string, courses: Array<{ id: string; name: string }>) {
  const t = norm(text);
  const exact = courses.find((c) => t.includes(norm(c.name)));
  if (exact) return exact;
  return courses.find((c) => norm(c.name).length >= 2 && t.includes(norm(c.name).slice(0, 2))) ?? null;
}

function matchClass(text: string, classes: Array<{ id: string; name: string; course_name: string }>) {
  const t = norm(text);
  return (
    classes.find((c) => t.includes(norm(c.name))) ??
    classes.find((c) => t.includes(norm(c.course_name)) && /班/.test(text)) ??
    null
  );
}

function matchCampus(text: string, campuses: Array<{ id: string; name: string }>) {
  return campuses.find((c) => norm(text).includes(norm(c.name).replace('校区', ''))) ?? null;
}

function matchSchedule(
  text: string,
  data: Data,
): { id: string; class_name: string; course_name: string; start_at: string; class_group_id: string } | null {
  const klass = matchClass(text, data.classes);
  if (!klass) return null;
  const candidates = data.schedules.filter((s) => s.class_group_id === klass.id);
  if (!candidates.length) return null;
  const dt = hasTimeMarker(text) ? normalizeDateTime(text) : null;
  if (dt) {
    const day = dt.iso.slice(0, 10);
    const sameDay = candidates.find((s) => new Date(s.start_at).toISOString().slice(0, 10) === day);
    if (sameDay) return sameDay;
  }
  return candidates[0];
}

function attendanceRecords(text: string, data: Data, classGroupId: string) {
  const roster = data.students.filter((s) => s.class_group_id === classGroupId);
  const matched = data.students.filter((s) => norm(text).includes(norm(s.name)));
  const pool = matched.length ? matched : roster;
  return pool.map((s) => {
    const idx = norm(text).indexOf(norm(s.name));
    const rest = idx >= 0 ? text.slice(idx + s.name.length) : '';
    const clause = (rest.split(/[，,。；;！!？?\s]/)[0] ?? '').slice(0, 6);
    const status = /请假/.test(clause) ? 'leave' : /缺席|旷课|没来|未到/.test(clause) ? 'absent' : 'present';
    return { studentId: s.id, status };
  });
}

function amountFrom(text: string): number | null {
  const m =
    text.match(/(?:金额|学费|价格|收款|收到|收费|退费)[：:，,\s]*(\d+(?:\.\d+)?)/) ??
    text.match(/(\d+(?:\.\d+)?)\s*(?:元|块)/);
  return m ? Number(m[1]) : null;
}


function extractNameAfterGive(text: string): string | null {
  const m =
    text.match(/给([\u4e00-\u9fa5]{2,4}?)(?:安排|约|预约|登记)/) ??
    text.match(/为([\u4e00-\u9fa5]{2,4}?)(?:安排|约|预约|登记)/) ??
    text.match(/给([\u4e00-\u9fa5]{2,4})(?:报|约|安|登)/);
  return m?.[1] ?? null;
}

function hasTimeMarker(text: string): boolean {
  return /今天|今日|明天|明日|后天|周[一二三四五六日天]|星期|\d{1,2}月\d{1,2}|\d{1,2}[日号]|\d{1,2}[点时]|\d{1,2}:\d{2}|上午|下午|晚上|中午/.test(
    text,
  );
}

/** 关键词打分 + 规则加权（规则模式的唯一判定入口） */
const WRITE_INTENTS = new Set([
  'trial.create', 'trial.record', 'invite.create', 'lead.create', 'lead.update', 'lead.assign',
  'lead.claim', 'lead.followup', 'lead.call', 'student.assign_class', 'student.convert', 'student.status',
  'student.transfer', 'course.create', 'schedule.create', 'schedule.reschedule', 'schedule.cancel',
  'schedule.transfer_campus', 'comment.create', 'attendance.mark', 'makeup.create', 'makeup.complete',
  'finance.payment.receive',
  'finance.bill.create', 'contract.create', 'contract.sign', 'task.create', 'task.complete',
  'campaign.create', 'referral.create', 'referral.settle', 'homework.create', 'homework.grade',
  'assessment.create', 'finance.order.create', 'finance.refund.request', 'finance.plan.create',
  'charge_item.create', 'contract.template.create', 'ops.undo',
]);

function isReadOnlyPhrase(text: string): boolean {
  const readVerb = /(查|看|查看|查询|有哪些|列表|情况|多少|统计|日志|记录|漏斗|展示)/.test(text);
  if (!readVerb) return false;
  const writeCommand =
    /^(请|帮我|麻烦|给我|把|将|给|为)?\s*(创建|新建|新增|添加|生成|安排|约|登记|录入|记录|补充|写|布置|发起|提交|申请|收款|收到|签|点名|标记|改成|分给|认领|撤销|调课|停课|转班|导入|删除|修改|办|做)/.test(
      text,
    ) || /(把|将).{0,20}(导入|标记|改成|转到|停掉|调课|签|退费|收款|分给|撤销)/.test(text);
  return !writeCommand;
}

export function scoreIntent(text: string): { spec: IntentSpec; score: number } {
  const t = norm(text);
  const readOnly = isReadOnlyPhrase(text);
  let best = INTENTS[INTENTS.length - 1];
  let bestScore = 0;
  for (const spec of INTENTS) {
    if (readOnly && WRITE_INTENTS.has(spec.intent)) continue;
    let score = 0;
    for (const k of spec.strong) if (t.includes(norm(k))) score += 2;
    for (const k of spec.weak) if (t.includes(norm(k))) score += 1;
    if (spec.intent === 'lead.search' && /(查|看看|看下|哪些|找|列).{0,10}(线索|公海)/.test(text)) score += 2;
    if (spec.intent === 'trial.create' && /(安排|约|预约|登记|报名).{0,12}试听/.test(text)) score += 2;
    if (spec.intent === 'lead.profile' && /画像|家长电话|联系方式/.test(text)) score += 3;
    if (spec.intent === 'task.create' && /让.{1,6}(今天|明天|本周)?.*(跟进|回访|整理|提交|完成|做|联系)/.test(text)) score += 3;
    if (spec.intent === 'task.complete' && /(任务)?(完成了|做完了|搞定了)/.test(text)) score += 2;
    if (spec.intent === 'report.business' && /(报表|经营|招生|收入|签约)/.test(text)) score += 2;
    if (spec.intent === 'trial.record' && /(试听).{0,6}(到了|反馈|没到|未到|结果)/.test(text)) score += 2;
    if (spec.intent === 'invite.create' && /(邀约|链接)/.test(text)) score += 2;
    if (spec.intent === 'student.list' && /孩子|学员|班级/.test(text)) score += 1;
    if (spec.intent === 'trial.list' && /(试听).{0,6}(安排|哪些|今天|明天)/.test(text)) score += 1;
    if (spec.intent === 'schedule.create' && /(排课|加课|安排).{0,20}(课|班|教室)/.test(text) && !/(查|看|哪些|课表)/.test(text)) score += 3;
    if (spec.intent === 'schedule.list' && /(查|看|哪些|课表)/.test(text)) score += 3;
    if (spec.intent === 'comment.create' && /(写|添加|填写|录入|记录).{0,6}(点评|反馈|评语)/.test(text)) score += 3;
    if (spec.intent === 'comment.list' && /(查|看|哪些|最近).{0,8}(点评|反馈|评价)/.test(text)) score += 2;
    if (spec.intent === 'lead.claim' && /(认领|领取)/.test(text)) score += 2;
    if (spec.intent === 'lead.followup' && /(记录|写下|补充).{0,6}(跟进|回访|沟通)/.test(text)) score += 2;
    if (spec.intent === 'lead.call' && /(打个?电话|外呼|拨号|电话联系|打给|联系家长)/.test(text)) score += 4;
    if (spec.intent === 'course.create' && /(新建|新增|创建|加一门)/.test(text)) score += 2;
    if (spec.intent === 'attendance.mark' && /(点名|考勤|签到|点到)/.test(text)) score += 4;
    if (spec.intent === 'attendance.list' && /(考勤记录|出勤情况|点名记录|谁请假)/.test(text)) score += 4;
    if (spec.intent === 'lesson.balance' && /(剩余课时|还剩多少课|课消|课时余额|扣了多少课)/.test(text)) score += 4;
    if (spec.intent === 'makeup.list' && /(补课安排|待补课|补课记录)/.test(text)) score += 4;
    if (spec.intent === 'makeup.create' && /(安排补课|约补课|补一节)/.test(text)) score += 4;
    if (spec.intent === 'finance.reconcile' && /(对账|欠费|应收实收|收款流水|财务|缴费记录|缴费情况|收款记录|费用明细)/.test(text)) score += 4;
    if (spec.intent === 'finance.payment.receive' && /(收款|收到|学费|缴费|交费|退费|退款)/.test(text)) score += 3;
    if (spec.intent === 'finance.bill.create' && /(应收|账单)/.test(text)) score += 3;
    if (spec.intent === 'contract.create' && /(签合同|签署合同|新建合同|签一份合同)/.test(text)) score += 5;
    if (spec.intent === 'contract.sign' && /(合同签署|合同签字|确认签署)/.test(text)) score += 4;
    if (spec.intent === 'contract.list' && /(合同列表|查合同|电子合同|签过的.{0,4}合同|合同到期|到期提醒|即将到期)/.test(text)) score += 5;
    if (spec.intent === 'parent.visibility' && /(家长).{0,6}(能看|可见|看得到|看什么)/.test(text)) score += 5;
    if (spec.intent === 'report.funnel' && /(漏斗|渠道归因|顾问业绩)/.test(text)) score += 5;
    if (spec.intent === 'audit.list' && /(审计|操作日志)/.test(text)) score += 5;
    if (spec.intent === 'campus.list' && /(切换).{0,4}校区|有哪些校区|校区列表/.test(text)) score += 5;
    if (spec.intent === 'student.import' && /(导入|数据迁移)/.test(text)) score += 5;
    if (spec.intent === 'campaign.create' && /(创建|生成|新建|办|做).{0,8}(活动|招生|拼团)/.test(text)) score += 3;
    if (spec.intent === 'campaign.list' && /(查|看|查看|有哪些|列表|情况|数据).{0,8}(活动|招生)/.test(text)) score += 3;
    if (spec.intent === 'referral.create' && /(推荐码|老带新|分享链接)/.test(text)) score += 3;
    if (spec.intent === 'referral.settle' && /(结算|发放).{0,6}(转介绍|推荐).{0,4}奖励|奖励结算/.test(text)) score += 5;
    if (spec.intent === 'student.status' && /(休学|退学|流失|恢复上课)/.test(text)) score += 4;
    if (spec.intent === 'student.transfer' && /(转班|转课|换班)/.test(text)) score += 4;
    if (spec.intent === 'schedule.reschedule' && /(调课|改时间|换教室|改到|调到|调至|挪到|延期)/.test(text)) score += 4;
    if (spec.intent === 'schedule.transfer_campus' && /(跨校区|换校区|调到.{0,6}校区|校区调整)/.test(text)) score += 5;
    if (spec.intent === 'schedule.cancel' && /(停课|取消这节|不上课)/.test(text)) score += 4;
    if (spec.intent === 'makeup.complete' && /(补课).{0,6}(完成|销账|已上)/.test(text)) score += 4;
    if (spec.intent === 'homework.create' && /(布置|发).{0,4}作业/.test(text)) score += 4;
    if (spec.intent === 'assessment.create' && /(学情|测评).{0,6}(报告|分析)/.test(text)) score += 4;
    if (spec.intent === 'finance.order.create' && /(报名订单|下单|优惠|9折|折扣)/.test(text)) score += 3;
    if (spec.intent === 'finance.refund.request' && /(申请|提交).{0,4}退费/.test(text)) score += 4;
    if (spec.intent === 'ai.copy' && /(写|生成|帮我).{0,6}(课评|通知|话术|评语)/.test(text)) score += 4;
    if (spec.intent === 'ops.alerts' && /(经营预警|今日预警|风险提醒|经营简报)/.test(text)) score += 4;
    if (spec.intent === 'ops.undo' && /(撤销|撤回|回滚)/.test(text)) score += 4;
    if (spec.intent === 'charge_item.create' && /(新增|维护|添加).{0,4}收费(项目|目录)/.test(text)) score += 4;
    if (spec.intent === 'contract.template.create' && /(新增|维护|添加).{0,4}(合同)?模板/.test(text)) score += 4;
    if (spec.intent === 'finance.plan.create' && /(新增|新建|创建).{0,4}(收费方案|课时包)/.test(text)) score += 4;
    if (score > bestScore) {
      best = spec;
      bestScore = score;
    }
  }
  return { spec: best, score: bestScore };
}

function baseSlots(text: string, data: Data, lastResultRef?: { tool: string; ids: string[] } | null): Record<string, unknown> {
  const slots: Record<string, unknown> = { ...referenceSlots(text, lastResultRef) };
  const phone = extractPhone(text);
  if (phone) slots.parentPhone = phone;
  if (hasTimeMarker(text)) {
    const dt = normalizeDateTime(text);
    if (dt) slots.__dt = dt;
  }
  const lead = matchNamed(text, data.leads, (r) => r.student_name);
  if (lead) {
    slots.leadId = lead.id;
    slots.studentName = lead.student_name;
    if (!slots.parentPhone && lead.parent_phone) slots.parentPhone = lead.parent_phone;
  }
  const student = matchNamed(text, data.students, (r) => r.name);
  if (student) {
    slots.studentName = slots.studentName ?? student.name;
    slots.__studentId = student.id;
  }
  const course = matchCourse(text, data.courses);
  if (course) slots.courseId = course.id;
  const klass = matchClass(text, data.classes);
  if (klass) slots.classGroupId = klass.id;
  const campus = matchCampus(text, data.campuses);
  if (campus) slots.campusId = campus.id;
  return slots;
}

function taskTitleFrom(text: string, memberName?: string): string {
  let s = text.trim();
  s = s.replace(/^(麻烦|请)?(安排任务|派任务)[：:，,\s]*/, '');
  s = s.replace(/^让/, '').replace(/^给/, '');
  if (memberName) s = s.replace(memberName, '');
  s = s.replace(/^(今天|明天|后天|本周|这周)[，,\s]*/, '');
  s = s.replace(/[。！!]$/, '').trim();
  return s || text;
}

function buildSlots(intent: string, text: string, data: Data, slotsIn: Record<string, unknown>, taskIdHint?: string) {
  const s: Record<string, unknown> = { ...slotsIn };
  const dt = s.__dt as { iso: string; hasTime: boolean } | undefined;
  delete s.__dt;
  const memberInText = matchNamed(text, data.members, (m) => m.name);

  switch (intent) {
    case 'trial.create': {
      if (!s.studentName) s.studentName = extractNameAfterGive(text) ?? undefined;
      if (dt) s.scheduledAt = dt.iso;
      if (memberInText && memberInText.role_code === 'teacher') s.teacherId = memberInText.id;
      break;
    }
    case 'trial.list': {
      if (dt) {
        const day = dt.iso.slice(0, 10);
        s.dateFrom = `${day}T00:00:00+08:00`;
        s.dateTo = `${day}T23:59:00+08:00`;
      }
      if (!dt) {
        const today = new Date().toISOString();
        void today;
      }
      if (/我的/.test(text)) s.mineOnly = true;
      break;
    }
    case 'trial.record': {
      const trial = matchNamed(text, data.trials, (r) => r.student_name);
      if (trial) s.trialId = trial.id;
      const result = trialResultFromText(text);
      if (result) s.result = result;
      s.note = text.replace(/^(陈果果|李朵朵|王小明|张乐乐)?(昨天|今天)?/, '').slice(0, 120);
      break;
    }
    case 'invite.create': {
      const trial = matchNamed(text, data.trials, (r) => r.student_name);
      if (trial) s.trialId = trial.id;
      break;
    }
    case 'lead.search': {
      if (/公海|待认领/.test(text)) s.owner = 'open';
      else if (/我的/.test(text)) s.owner = 'mine';
      const st = statusFromText(text);
      if (st) s.status = st;
      const intent = intentionFromText(text);
      if (intent) s.intentionLevel = intent;
      break;
    }
    case 'lead.profile': {
      break;
    }
    case 'lead.create': {
      const m = text.match(/新线索[：:，,\s]*([^\s，,。0-9]{2,5})/);
      if (m) s.studentName = m[1];
      const grade = text.match(/([一二三四五六七八九]年级|幼儿园[^\s，,。]*|初[一二三])/);
      if (grade) s.grade = grade[1];
      if (/转介绍/.test(text)) s.source = 'referral';
      else if (/活动/.test(text)) s.source = 'campaign';
      else if (/到店/.test(text)) s.source = 'walk_in';
      break;
    }
    case 'lead.update': {
      const st = statusFromText(text);
      if (st) s.status = st;
      const intent = intentionFromText(text);
      if (intent) s.intentionLevel = intent;
      break;
    }
    case 'lead.assign': {
      const member = matchMemberLoose(text, data.members);
      if (member) s.assigneeUserId = member.id;
      if (/公海|待认领/.test(text)) {
        const count = Number(text.match(/(\d+)\s*[条个]/)?.[1] ?? 3);
        const open = data.leads.filter((l) => !l.owner_user_id).slice(0, count);
        if (open.length) s.leadIds = open.map((l) => l.id);
      } else if (s.leadId) {
        s.leadIds = [s.leadId];
      }
      delete s.leadId;
      break;
    }
    case 'lead.claim': {
      const count = Number(text.match(/(\d+)\s*[条个]/)?.[1] ?? 1);
      s.count = Math.min(Math.max(count, 1), 20);
      break;
    }
    case 'lead.followup': {
      if (!s.leadId) {
        const lead = matchNamed(text, data.leads, (r) => r.student_name);
        if (lead) s.leadId = lead.id;
      }
      let content = text
        .replace(/^(麻烦|请)?(帮我)?(记录|写下|补充)?(一下)?([\u4e00-\u9fa5]{0,6})?(跟进|回访|沟通)(记录)?[：:，,\s]*/, '')
        .trim();
      if (s.studentName) content = content.replace(new RegExp(String(s.studentName), 'g'), '').trim();
      content = content.replace(/^[，,：:\s]+/, '').trim();
      if (content) s.content = content.slice(0, 200);
      if (dt) s.nextFollowAt = dt.iso;
      const next = text.match(/下次(?:跟进|动作|回访)[：:，,\s]*([^。；;]+)/);
      if (next) s.nextAction = next[1].trim().slice(0, 80);
      break;
    }
    case 'lead.call': {
      if (!s.leadId) {
        const lead = matchNamed(text, data.leads, (r) => r.student_name);
        if (lead) {
          s.leadId = lead.id;
          s.keyword = lead.student_name;
        }
      }
      const duration = text.match(/(\d+)\s*(秒|分钟)/);
      if (duration) s.durationSec = duration[2] === '分钟' ? Number(duration[1]) * 60 : Number(duration[1]);
      if (/未接|没接|没人接|无人接听/.test(text)) s.result = 'no_answer';
      else if (/拒接|挂断/.test(text)) s.result = 'rejected';
      else if (/空号|停机/.test(text)) s.result = 'invalid';
      else s.result = 'connected';
      s.note = text.slice(0, 120);
      break;
    }
    case 'student.assign_class': {
      const student = data.students.find((st) => s.studentName && norm(st.name) === norm(String(s.studentName)));
      if (student) s.studentId = student.id;
      else if (s.__studentId) s.studentId = s.__studentId;
      const klass = matchClass(text, data.classes);
      if (klass) s.classGroupId = klass.id;
      delete s.__studentId;
      break;
    }
    case 'course.create': {
      const m =
        text.match(/(?:新建|新增|创建|加一门)(?:一门)?课程?[：:，,\s]*([^\s，,。0-9]{2,12})/) ??
        text.match(/([\u4e00-\u9fa5]{2,12})(?:课程)?[，,]?\s*(?:价格|学费)/);
      if (m) s.name = m[1].replace(/课程$/, '');
      const price = text.match(/(?:价格|学费|收费)[：:，,\s]*(\d+(?:\.\d+)?)/) ?? text.match(/(\d+(?:\.\d+)?)\s*元/);
      if (price) s.price = Number(price[1]);
      const dur = text.match(/(\d+)\s*分钟/);
      if (dur) s.durationMin = Number(dur[1]);
      if (/学科/.test(text)) s.category = '学科';
      else if (/素质|兴趣/.test(text)) s.category = '素质';
      break;
    }
    case 'course.list': {
      break;
    }
    case 'schedule.create': {
      if (dt) {
        s.startAt = dt.iso;
        s.endAt = new Date(new Date(dt.iso).getTime() + 60 * 60000).toISOString();
      }
      const room = text.match(/(?:教室|地点)[：:，,\s]*([A-Za-z0-9\-]{2,12})/) ?? text.match(/([A-Za-z]?\d{2,4})\s*(?:教室|室)/);
      if (room) s.room = room[1];
      break;
    }
    case 'schedule.list': {
      if (dt) {
        const day = dt.iso.slice(0, 10);
        s.dateFrom = `${day}T00:00:00+08:00`;
        s.dateTo = `${day}T23:59:00+08:00`;
      }
      if (/我的|任教/.test(text)) s.mineOnly = true;
      break;
    }
    case 'comment.create': {
      const student = data.students.find((st) => s.studentName && norm(st.name) === norm(String(s.studentName)));
      if (student) s.studentId = student.id;
      else if (s.__studentId) s.studentId = s.__studentId;
      delete s.__studentId;
      let content = text
        .replace(/^(麻烦|请)?(帮我)?(给)?/, '')
        .replace(/^[\u4e00-\u9fa5]{2,5}(?=(写|添加|填写|录入|点评))/, '')
        .replace(/^(写|添加|填写|录入)?(一下)?(点评|反馈|评语)[：:，,\s]*/, '')
        .trim();
      if (s.studentName) content = content.replace(new RegExp(String(s.studentName), 'g'), '').trim();
      content = content.replace(/^[，,：:\s]+/, '').replace(/[，,、\s]*[1-5]\s*分\s*$/, '').trim();
      if (content) s.content = content.slice(0, 300);
      const score = text.match(/([1-5])\s*分/);
      if (score) s.score = Number(score[1]);
      if (/试听/.test(text)) s.kind = 'trial';
      else if (/月度/.test(text)) s.kind = 'monthly';
      if (/不(?:要)?给家长|仅内部/.test(text)) s.visibleToParent = false;
      break;
    }
    case 'comment.list': {
      const student = data.students.find((st) => s.studentName && norm(st.name) === norm(String(s.studentName)));
      if (student) s.studentId = student.id;
      else if (s.__studentId) s.studentId = s.__studentId;
      delete s.__studentId;
      break;
    }
    case 'attendance.mark': {
      const schedule = matchSchedule(text, data);
      if (schedule) {
        s.scheduleId = schedule.id;
        s.records = attendanceRecords(text, data, schedule.class_group_id);
      }
      if (dt) s.note = `点名时间 ${dt.iso.slice(0, 10)}`;
      break;
    }
    case 'attendance.list': {
      const student = data.students.find((st) => s.studentName && norm(st.name) === norm(String(s.studentName)));
      if (student) s.studentId = student.id;
      else if (s.__studentId) s.studentId = s.__studentId;
      if (/请假/.test(text)) s.status = 'leave';
      else if (/缺席|旷课/.test(text)) s.status = 'absent';
      if (dt) {
        const day = dt.iso.slice(0, 10);
        s.dateFrom = day;
        s.dateTo = day;
      }
      delete s.__studentId;
      break;
    }
    case 'lesson.balance': {
      const student = data.students.find((st) => s.studentName && norm(st.name) === norm(String(s.studentName)));
      if (student) s.studentId = student.id;
      else if (s.studentName) s.keyword = s.studentName;
      delete s.__studentId;
      break;
    }
    case 'makeup.create': {
      const student = data.students.find((st) => s.studentName && norm(st.name) === norm(String(s.studentName)));
      if (student) s.studentId = student.id;
      else if (s.__studentId) s.studentId = s.__studentId;
      if (dt) s.scheduledAt = dt.iso;
      s.note = s.studentName ? `${s.studentName}补课` : '补课安排';
      delete s.__studentId;
      break;
    }
    case 'makeup.list': {
      if (/待补|未安排/.test(text)) s.status = 'pending';
      const student = data.students.find((st) => s.studentName && norm(st.name) === norm(String(s.studentName)));
      if (student) s.studentId = student.id;
      delete s.__studentId;
      break;
    }
    case 'finance.payment.receive': {
      const student = data.students.find((st) => s.studentName && norm(st.name) === norm(String(s.studentName)));
      if (student) s.studentId = student.id;
      else if (s.__studentId) s.studentId = s.__studentId;
      const amount = amountFrom(text);
      if (amount !== null) s.amount = amount;
      if (/退费|退款/.test(text)) s.direction = 'refund';
      else if (/收款|收到|学费|缴费/.test(text)) s.direction = 'receipt';
      if (/微信/.test(text)) s.method = 'wechat';
      else if (/支付宝/.test(text)) s.method = 'alipay';
      else if (/银行|转账/.test(text)) s.method = 'bank';
      else if (/现金/.test(text)) s.method = 'cash';
      delete s.__studentId;
      break;
    }
    case 'finance.bill.create': {
      const student = data.students.find((st) => s.studentName && norm(st.name) === norm(String(s.studentName)));
      if (student) s.studentId = student.id;
      else if (s.__studentId) s.studentId = s.__studentId;
      const amount = amountFrom(text);
      if (amount !== null) s.amountDue = amount;
      s.title = `${s.studentName ?? '学员'}学费账单`;
      if (dt) s.dueDate = dt.iso.slice(0, 10);
      delete s.__studentId;
      break;
    }
    case 'finance.reconcile': {
      if (dt) {
        const day = dt.iso.slice(0, 10);
        s.dateFrom = day;
        s.dateTo = day;
      }
      break;
    }
    case 'contract.create': {
      const student = data.students.find((st) => s.studentName && norm(st.name) === norm(String(s.studentName)));
      if (student) s.studentId = student.id;
      else if (s.__studentId) s.studentId = s.__studentId;
      const amount = amountFrom(text);
      if (amount !== null) s.totalAmount = amount;
      const lessons = text.match(/(\d+)\s*(?:课时|节课|次课)/);
      if (lessons) s.totalLessons = Number(lessons[1]);
      const dates = [...text.matchAll(/(\d{4}-\d{2}-\d{2})/g)].map((m) => m[1]);
      if (dates.length >= 2) {
        s.startDate = dates[0];
        s.endDate = dates[1];
      } else if (dates.length === 1) {
        s.startDate = dates[0];
      }
      s.title = s.studentName ? `${s.studentName} · 课程培训服务合同` : '课程培训服务合同';
      s.sign = true;
      delete s.__studentId;
      break;
    }
    case 'contract.list': {
      const student = data.students.find((st) => s.studentName && norm(st.name) === norm(String(s.studentName)));
      if (student) s.studentId = student.id;
      if (/到期|即将/.test(text)) s.expiringDays = 30;
      if (/草稿/.test(text)) s.status = 'draft';
      delete s.__studentId;
      break;
    }
    case 'campaign.create': {
      const m = text.match(/(?:创建|生成|新建|办|做)(?:一个|一期)?([\u4e00-\u9fa5A-Za-z0-9]{2,20}?)(?:的)?(?:招生活动|活动|招生方案)/);
      s.name = m?.[1] ? `${m[1]}招生活动` : '春季招生活动';
      if (/拼团/.test(text)) s.templateKey = 'group_buy';
      else if (/限时|秒杀|折扣/.test(text)) s.templateKey = 'limited_discount';
      else if (/转介绍|老带新/.test(text)) s.templateKey = 'referral';
      else s.templateKey = 'trial_class';
      const quota = text.match(/(?:限额|名额)\s*(\d+)/);
      if (quota) s.quota = Number(quota[1]);
      const price = text.match(/(?:价格|收费)\s*(\d+(?:\.\d+)?)/);
      if (price) s.price = Number(price[1]);
      break;
    }
    case 'campaign.list':
      break;
    case 'referral.create': {
      const student = data.students.find((st) => s.studentName && norm(st.name) === norm(String(s.studentName)));
      if (student) s.studentId = student.id;
      else if (s.__studentId) s.studentId = s.__studentId;
      if (s.studentName) s.keyword = s.studentName;
      delete s.__studentId;
      break;
    }
    case 'student.status': {
      const student = data.students.find((st) => s.studentName && norm(st.name) === norm(String(s.studentName)));
      if (student) s.studentId = student.id;
      else if (s.__studentId) s.studentId = s.__studentId;
      if (/退学|流失/.test(text)) s.status = 'left';
      else if (/休学|暂停/.test(text)) s.status = 'paused';
      else if (/恢复|复课/.test(text)) s.status = 'active';
      delete s.__studentId;
      break;
    }
    case 'student.transfer': {
      const student = data.students.find((st) => s.studentName && norm(st.name) === norm(String(s.studentName)));
      if (student) s.studentId = student.id;
      else if (s.__studentId) s.studentId = s.__studentId;
      const target =
        data.classes.find((c) => norm(text).includes(norm(c.name)) && (!student || c.id !== student.class_group_id)) ??
        data.classes.find((c) => norm(text).includes(norm(c.course_name)) && (!student || c.id !== student.class_group_id));
      if (target) s.toClassGroupId = target.id;
      const diff = text.match(/(?:补差价|差价|补缴|退差价)\s*(\d+(?:\.\d+)?)/);
      if (diff) s.priceDiff = Number(diff[1]);
      delete s.__studentId;
      break;
    }
    case 'schedule.reschedule': {
      const targetText = text.split(/(?:调到|调至|改到|挪到|延到|延期到)/)[1] ?? text;
      const targetDt = normalizeDateTime(targetText) ?? dt;
      const sourceText = text.split(/(?:调到|调至|改到|挪到|延到|延期到)/)[0] ?? '';
      const sourceDt = hasTimeMarker(sourceText) ? normalizeDateTime(sourceText) : null;
      const klass = matchClass(text, data.classes);
      const courseHit =
        data.courses.find((c) => norm(text).includes(norm(c.name))) ??
        data.courses.find((c) => norm(c.name).length >= 2 && norm(text).includes(norm(c.name).slice(0, 2)));
      const pool = data.schedules.filter(
        (x) =>
          (klass && x.class_group_id === klass.id) ||
          (courseHit && norm(x.course_name).includes(norm(courseHit.name).slice(0, 2))),
      );
      const candidates = pool.length ? pool : data.schedules;
      const srcDay = sourceDt ? sourceDt.iso.slice(0, 10) : null;
      const schedule =
        (srcDay && candidates.find((x) => new Date(x.start_at).toISOString().slice(0, 10) === srcDay)) ??
        candidates[0] ??
        null;
      if (schedule) s.scheduleId = schedule.id;
      if (targetDt) {
        s.startAt = targetDt.iso;
        s.endAt = new Date(new Date(targetDt.iso).getTime() + 60 * 60000).toISOString();
      }
      const room = text.match(/(?:教室|换到)\s*([A-Za-z0-9\-]{2,12})/);
      if (room) s.room = room[1];
      break;
    }
    case 'schedule.transfer_campus': {
      const klass = matchClass(text, data.classes);
      const courseHit = data.courses.find((c) => norm(text).includes(norm(c.name)));
      const schedule =
        data.schedules.find((x) => klass && x.class_group_id === klass.id) ??
        data.schedules.find((x) => courseHit && norm(x.course_name).includes(norm(courseHit.name).slice(0, 2))) ??
        data.schedules[0];
      if (schedule) s.scheduleId = schedule.id;
      const campus = matchCampus(text, data.campuses);
      if (campus) s.campusId = campus.id;
      break;
    }
    case 'schedule.cancel': {
      const schedule =
        data.schedules.find((x) => norm(text).includes(norm(x.class_name))) ??
        data.schedules.find((x) => norm(text).includes(norm(x.course_name))) ??
        data.schedules[0];
      if (schedule) s.scheduleId = schedule.id;
      s.createMakeup = !/不生成补课|不用补课/.test(text);
      break;
    }
    case 'makeup.complete': {
      const student = data.students.find((st) => s.studentName && norm(st.name) === norm(String(s.studentName)));
      if (student) s.studentId = student.id;
      else if (s.__studentId) s.studentId = s.__studentId;
      delete s.__studentId;
      break;
    }
    case 'homework.create': {
      let body = text.replace(/^.*?(?:布置作业|发作业|作业布置)[：:，,\s]*/, '').trim();
      body = body.replace(/(给|为)?[\u4e00-\u9fa5]{2,10}班/, '').replace(/^[，,：:\s]+/, '');
      s.title = (body.split(/[，,。；;]/)[0] || '课后作业').slice(0, 40);
      s.content = body || '完成课后练习';
      if (dt) s.dueAt = dt.iso;
      break;
    }
    case 'assessment.create': {
      const student = data.students.find((st) => s.studentName && norm(st.name) === norm(String(s.studentName)));
      if (student) s.studentId = student.id;
      else if (s.__studentId) s.studentId = s.__studentId;
      const score = text.match(/(?:测评|得分|考了)?\s*(\d{1,3})\s*分/);
      if (score) s.score = Number(score[1]);
      s.title = s.studentName ? `${s.studentName}学情测评` : '学情测评';
      const weak = text.match(/薄弱点(?:是|：|:)?\s*([^。；;]+)/);
      if (weak) s.weakPoints = weak[1].trim().slice(0, 100);
      delete s.__studentId;
      break;
    }
    case 'homework.grade': {
      const student = data.students.find((st) => s.studentName && norm(st.name) === norm(String(s.studentName)));
      if (student) s.studentId = student.id;
      else if (s.__studentId) s.studentId = s.__studentId;
      const score = text.match(/(\d{1,3})\s*分/);
      if (score) s.score = Number(score[1]);
      const fb = text.match(/分[，,：:\s]*(.+)$/);
      s.feedback = fb?.[1]?.trim() ?? '已完成批改';
      delete s.__studentId;
      break;
    }
    case 'finance.order.create': {
      const student = data.students.find((st) => s.studentName && norm(st.name) === norm(String(s.studentName)));
      if (student) s.studentId = student.id;
      else if (s.__studentId) s.studentId = s.__studentId;
      const amount = amountFrom(text);
      if (amount !== null) s.amount = amount;
      s.title = `${s.studentName ?? '学员'}报名订单`;
      const discount = text.match(/(\d(?:\.\d)?)\s*折/);
      if (discount && s.amount) {
        const rate = Number(discount[1]) / 10;
        s.discountAmount = Number((Number(s.amount) * (1 - rate)).toFixed(2));
        s.discountLabel = `${discount[1]} 折`;
      }
      delete s.__studentId;
      break;
    }
    case 'finance.refund.request': {
      const student = data.students.find((st) => s.studentName && norm(st.name) === norm(String(s.studentName)));
      if (student) s.studentId = student.id;
      else if (s.__studentId) s.studentId = s.__studentId;
      const amount = amountFrom(text);
      if (amount !== null) s.amount = amount;
      const reason = text.match(/(?:原因|因为|理由是)[：:，,\s]*([^。；;]+)/);
      if (reason) s.reason = reason[1].slice(0, 100);
      delete s.__studentId;
      break;
    }
    case 'charge_item.create': {
      const m = text.match(/收费(?:项目|目录)[：:\s]*([^，,。；;]+)/);
      s.name = (m?.[1] ?? '新增收费项目').slice(0, 40);
      const amount = amountFrom(text);
      if (amount !== null) s.amount = amount;
      const lessons = text.match(/(\d+)\s*课时/);
      if (lessons) s.lessons = Number(lessons[1]);
      break;
    }
    case 'contract.template.create': {
      const m = text.match(/模板[：:\s]*([^，,。；;]+)/);
      s.name = (m?.[1] ?? '标准培训合同').slice(0, 50);
      s.content = text.replace(/^.*?模板[：:\s]*/, '').trim() || '标准培训合同，包含课时、退费、有效期与双方权利义务条款。';
      const v = text.match(/v(\d+)/i);
      s.version = v ? `v${v[1]}` : 'v1';
      break;
    }
    case 'finance.plan.create': {
      const m = text.match(/(?:收费方案|课时包)[：:\s]*([^，,。；;]+)/);
      s.name = (m?.[1] ?? '新收费方案').slice(0, 40);
      const price = amountFrom(text);
      if (price !== null) s.price = price;
      const lessons = text.match(/(\d+)\s*课时/);
      if (lessons) s.lessons = Number(lessons[1]);
      if (/按期|季度|月/.test(text)) s.mode = 'period';
      break;
    }
    case 'ai.copy': {
      if (/通知/.test(text)) s.kind = 'notice';
      else if (/话术/.test(text)) s.kind = 'script';
      else s.kind = 'comment';
      const student = data.students.find((st) => s.studentName && norm(st.name) === norm(String(s.studentName)));
      if (student) s.studentId = student.id;
      else if (s.__studentId) s.studentId = s.__studentId;
      delete s.__studentId;
      break;
    }
    case 'ops.alerts':
    case 'ops.undo':
      break;
    case 'student.list': {
      if (s.studentName) s.keyword = s.studentName;
      if (dt) {
        const day = dt.iso.slice(0, 10);
        s.dateFrom = `${day}T00:00:00+08:00`;
      }
      break;
    }
    case 'student.convert': {
      break;
    }
    case 'report.business': {
      const p = parsePeriod(text);
      s.period = { start: p.start, end: p.end, label: p.label };
      if (/全机构/.test(text)) delete s.campusId;
      break;
    }
    case 'task.create': {
      const member = memberInText;
      if (member) s.assigneeUserId = member.id;
      s.title = s.title ?? taskTitleFrom(text, member?.name);
      if (dt) s.dueAt = dt.hasTime ? dt.iso : `${dt.iso.slice(0, 10)}T18:00:00+08:00`;
      else if (/今天/.test(text) || /明天/.test(text)) {
        const d = normalizeDateTime(text);
        if (d) s.dueAt = `${d.iso.slice(0, 10)}T18:00:00+08:00`;
      }
      s.priority = priorityFromText(text);
      if (/回访|跟进|联系/.test(text)) s.type = 'followup';
      else if (/邀约/.test(text)) s.type = 'trial_invite';
      else if (/报表/.test(text)) s.type = 'report';
      else if (/整理|提交|反馈/.test(text)) s.type = 'ops';
      break;
    }
    case 'task.list': {
      const st = statusFromText(text);
      if (st === 'pending' || /待办/.test(text)) s.status = 'pending';
      if (/我创建|我派发/.test(text)) s.scope = 'created';
      break;
    }
    case 'task.complete': {
      if (taskIdHint) s.taskId = taskIdHint;
      if (!s.taskId) {
        const task = data.tasks.find((t) => norm(text).includes(norm(t.title).slice(0, 6)));
        if (task) s.taskId = task.id;
      }
      if (!s.taskId) {
        const open = data.tasks.filter((t) => t.status === 'pending' || t.status === 'in_progress');
        if (open.length === 1) s.taskId = open[0].id;
      }
      const note = text.replace(/.*?(完成了|做完了|搞定了)[，,。\s]*/, '').trim();
      if (note) s.resultNote = note;
      break;
    }
    case 'member.search': {
      if (/顾问/.test(text)) s.role = 'consultant';
      else if (/老师/.test(text)) s.role = 'teacher';
      else if (/校长/.test(text)) s.role = 'principal';
      break;
    }
    default:
      break;
  }
  return s;
}

function requiredOf(intent: string): string[] {
  return getIntent(intent)?.required ?? [];
}

function missingOf(intent: string, slots: Record<string, unknown>): string[] {
  return requiredOf(intent).filter((k) => {
    const v = slots[k];
    if (Array.isArray(v)) return v.length === 0;
    return v === undefined || v === null || v === '';
  });
}

const PRONOUN = /(他|她|这位|这位学员|这个(学生|孩子|学员)|该(学生|学员)|刚才那个|上一位|上一个)/;

/** 会话内指代承接：上文刚操作过的学员，用「他/这个学生」等指代时自动补槽 */
function applyEntityHint(
  result: RuleResult,
  text: string,
  hint: { tool: string; ids: string[] } | null | undefined,
  data: Data,
): RuleResult {
  if (!hint?.ids?.length || !PRONOUN.test(text)) return result;
  const student = data.students.find((s) => s.id === hint.ids[0]);
  if (!student) return result;
  const slots = { ...result.slots };
  const required = requiredOf(result.intent);
  let filled = false;
  if (required.includes('studentId') && !slots.studentId) {
    slots.studentId = student.id;
    filled = true;
  }
  if (required.includes('studentName') && !slots.studentName) {
    slots.studentName = student.name;
    filled = true;
  }
  if (required.includes('leadId') && !slots.leadId) {
    const lead = data.leads.find((l) => l.student_name === student.name);
    if (lead) {
      slots.leadId = lead.id;
      filled = true;
    }
  }
  if (!filled) return result;
  return {
    ...result,
    slots,
    missing: missingOf(result.intent, slots),
    confidence: Math.max(result.confidence, 2),
  };
}

function continueDraft(text: string, draft: RuleDraft, data: Data, taskIdHint?: string): RuleResult {
  const slots: Record<string, unknown> = { ...draft.slots };
  const before = JSON.stringify(slots);
  const dt = hasTimeMarker(text) ? normalizeDateTime(text) : null;
  if (dt && draft.missing.includes('scheduledAt')) slots.scheduledAt = dt.iso;
  if (draft.missing.includes('dueAt') && dt) slots.dueAt = dt.iso;
  const phone = extractPhone(text);
  if (phone) slots.parentPhone = phone;
  const course = matchCourse(text, data.courses);
  if (course && draft.missing.includes('courseId')) slots.courseId = course.id;
  const lead = matchNamed(text, data.leads, (r) => r.student_name);
  if (lead) {
    if (draft.missing.includes('studentName')) slots.studentName = lead.student_name;
    slots.leadId = slots.leadId ?? lead.id;
  }
  const member = matchNamed(text, data.members, (m) => m.name);
  if (member && draft.missing.includes('assigneeUserId')) slots.assigneeUserId = member.id;
  const klass = matchClass(text, data.classes);
  if (klass && draft.missing.includes('classGroupId')) slots.classGroupId = klass.id;
  const trial = matchNamed(text, data.trials, (r) => r.student_name);
  if (trial && draft.missing.includes('trialId')) slots.trialId = trial.id;
  if (taskIdHint && draft.missing.includes('taskId')) slots.taskId = taskIdHint;
  if (draft.missing.includes('status')) {
    const st = statusFromText(text);
    if (st) slots.status = st;
  }
  if (draft.missing.includes('result')) {
    const r = trialResultFromText(text);
    if (r) slots.result = r;
  }
  if (draft.missing.includes('period')) {
    const p = parsePeriod(text);
    slots.period = { start: p.start, end: p.end, label: p.label };
  }
  if (draft.missing.includes('studentId')) {
    const student = matchNamed(text, data.students, (r) => r.name);
    if (student) slots.studentId = student.id;
  }
  if (draft.missing.includes('startAt') && dt) slots.startAt = dt.iso;
  if (draft.missing.includes('content')) {
    const raw = text.trim();
    if (raw.length >= 2 && !/^(确认|取消|好的|可以|算了|不用了)$/.test(raw)) slots.content = raw.slice(0, 300);
  }
  if (draft.intent === 'course.create' && draft.missing.includes('name')) {
    const raw = text.trim();
    if (/^[\u4e00-\u9fa5A-Za-z0-9]{2,15}$/.test(raw)) slots.name = raw;
  }
  if (draft.intent === 'course.create' && draft.missing.includes('price')) {
    const price = text.match(/(\d+(?:\.\d+)?)/);
    if (price) slots.price = Number(price[1]);
  }

  const raw = text.trim();
  if (
    !slots.studentName &&
    draft.missing.includes('studentName') &&
    /^[\u4e00-\u9fa5]{2,5}$/.test(raw) &&
    !/^(确认|取消|好的|可以|算了|不用了)$/.test(raw)
  ) {
    slots.studentName = raw;
  }

  const missing = missingOf(draft.intent, slots);
  const spec = getIntent(draft.intent)!;
  const filled = JSON.stringify(slots) !== before;
  return { intent: draft.intent, tool: spec.tool, slots, missing, confidence: filled ? 3 : 1 };
}

export async function resolveByRules(input: {
  text: string;
  auth: AuthContext;
  draft?: RuleDraft | null;
  taskIdHint?: string | null;
  entityHint?: { tool: string; ids: string[] } | null;
  lastResultRef?: { tool: string; ids: string[] } | null;
}): Promise<RuleResult> {
  const text = input.text.trim();
  const data = await loadData(input.auth);
  const withHint = (r: RuleResult) => applyEntityHint(r, text, input.entityHint, data);

  if (/^(算了|取消|不用了|先不弄了|不弄了)[。!！]?$/.test(text)) {
    return { intent: 'cancelled', tool: '', slots: {}, missing: [], confidence: 9, cancelled: true };
  }

  const { spec, score } = scoreIntent(text);

  if (input.draft && input.draft.missing.length) {
    // 明显的其他意图（含关键词）时切换；否则视为补充槽位
    if (!(score >= 2 && spec.intent !== input.draft.intent)) {
      const continued = continueDraft(text, input.draft, data, input.taskIdHint ?? undefined);
      // 用户既没补上槽位，也不是一句短答案：放弃草稿，按新问题处理
      if (continued.confidence > 1 || text.trim().length <= 8) return withHint(continued);
      if (score < 2) {
        return { intent: 'help', tool: 'help.commands', slots: {}, missing: [], confidence: score };
      }
    }
  }

  if (score < 2) {
    return { intent: 'help', tool: 'help.commands', slots: {}, missing: [], confidence: score };
  }

  const base = baseSlots(text, data, input.lastResultRef);
  const slots = buildSlots(spec.intent, text, data, base, input.taskIdHint ?? undefined);
  const missing = missingOf(spec.intent, slots);
  return withHint({ intent: spec.intent, tool: spec.tool, slots, missing, confidence: score });
}

export function slotQuestion(intent: string, missing: string[], slots: Record<string, unknown>): string {
  const name = (slots.studentName as string) || '这位学员';
  const first = missing[0];
  const map: Record<string, string> = {
    studentName: '请问学员叫什么名字？',
    parentPhone: '请提供家长手机号（11 位）',
    courseId: '试听哪门课程？',
    scheduledAt: '安排在什么时间？例如"明天下午 3 点"',
    teacherId: '由哪位老师试听？',
    leadId: '是哪一位线索？',
    trialId: '是哪一条试听记录？',
    taskId: '要完成哪个任务？',
    title: '任务内容是什么？',
    assigneeUserId: '任务分派给谁？',
    dueAt: '截止时间是什么时候？',
    classGroupId: '分到哪个班级？',
    status: '要改成什么状态？',
    leadIds: '要转移哪几条线索？',
    result: '试听结果如何？',
    period: '要哪个时间段的报表？',
    studentId: '是哪位学员？',
    content: '要记录的跟进/点评内容是什么？',
    score: '给多少分（1-5）？',
    kind: '是哪一类（试听/课堂/月度/综合）？',
    name: '课程名称是什么？',
    price: '课程价格是多少？',
    durationMin: '课程时长多少分钟？',
    startAt: '安排在哪一天几点上课？',
    endAt: '几点下课？',
    room: '在哪个教室？',
    count: '要认领几条线索？',
    amount: '金额是多少元？',
    amountDue: '应收金额是多少元？',
    records: '点名名单里有哪些学员？',
    contractId: '要签署哪一份合同？',
    signedBy: '由谁签署？',
    totalAmount: '合同金额是多少元？',
    totalLessons: '合同包含多少课时？',
    startDate: '合同从哪天开始？',
    endDate: '合同到哪天结束？',
    terms: '合同条款需要补充吗？',
    sign: '是否立即签署？',
    direction: '是收款还是退费？',
    method: '收款方式是什么（现金/微信/支付宝/银行）？',
    expiringDays: '要看多少天内到期的合同？',
  };
  if (intent === 'trial.create' && first === 'courseId') return `${name}试听哪门课？`;
  if (intent === 'trial.create' && first === 'scheduledAt') return `${name}的试听安排在什么时间？`;
  return map[first] ?? '还需要补充一个信息。';
}
