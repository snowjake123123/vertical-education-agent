import type { AuthContext } from '../../shared/permissions';
import { query } from '../../db/client';
import { ensureInbox, insertAssistantMessage } from '../sessions/service';
import { digestCard, type DigestSection } from '../../agent/cards/builders';
import { formatDateTime, endOfTodayIso, startOfTodayIso, todayDate } from '../../shared/text';
import { listMyOpenTasks, insertNotification } from '../tasks/repository';
import { withTx } from '../../db/client';
import { Params, scopeFragment } from '../../shared/scope-sql';
import { notifyWebhook } from './webhook';

function item(id: string, title: string, meta: string, text: string) {
  return { id, title, meta, text };
}

export type ReportMetric = 'leads' | 'trials' | 'conversions' | 'revenue' | 'attendance';

export async function computeReportMetrics(
  orgId: string,
  metrics: ReportMetric[],
): Promise<Array<{ key: ReportMetric; label: string; value: string }>> {
  const out: Array<{ key: ReportMetric; label: string; value: string }> = [];
  for (const key of metrics) {
    if (key === 'leads') {
      const r = await query<{ c: number }>(
        `select count(*)::int as c from lead where org_id=$1 and created_at >= date_trunc('week', now())`,
        [orgId],
      );
      out.push({ key, label: '本周新增线索', value: `${r[0]?.c ?? 0} 条` });
    } else if (key === 'trials') {
      const r = await query<{ c: number }>(
        `select count(*)::int as c from trial where org_id=$1 and created_at >= date_trunc('week', now())`,
        [orgId],
      );
      out.push({ key, label: '本周试听预约', value: `${r[0]?.c ?? 0} 节` });
    } else if (key === 'conversions') {
      const r = await query<{ c: number }>(
        `select count(*)::int as c from student where org_id=$1 and created_at >= date_trunc('week', now())`,
        [orgId],
      );
      out.push({ key, label: '本周新增学员', value: `${r[0]?.c ?? 0} 人` });
    } else if (key === 'revenue') {
      const r = await query<{ s: number }>(
        `select coalesce(sum(amount), 0)::numeric as s from payment
         where org_id=$1 and direction='receipt' and paid_at >= date_trunc('week', now())`,
        [orgId],
      );
      out.push({ key, label: '本周收款', value: `¥${Number(r[0]?.s ?? 0).toLocaleString('zh-CN')}` });
    } else if (key === 'attendance') {
      const r = await query<{ present: number; total: number }>(
        `select count(*) filter (where status='present')::int as present, count(*)::int as total
         from class_attendance where org_id=$1 and class_date >= date_trunc('week', now())::date`,
        [orgId],
      );
      out.push({ key, label: '本周出勤', value: `${r[0]?.present ?? 0}/${r[0]?.total ?? 0} 次` });
    }
  }
  return out;
}

async function buildTemplateSection(auth: AuthContext): Promise<DigestSection | null> {
  const org = await query<any>(`select settings from org where id=$1`, [auth.orgId]);
  const templateId = org[0]?.settings?.digestTemplateId;
  if (!templateId) return null;
  const rows = await query<any>(`select * from report_template where org_id=$1 and id=$2`, [auth.orgId, templateId]);
  const tpl = rows[0];
  if (!tpl) return null;
  const metrics = (tpl.metrics ?? []).filter((m: string) => ['leads', 'trials', 'conversions', 'revenue', 'attendance'].includes(m)) as ReportMetric[];
  if (!metrics.length) return null;
  const values = await computeReportMetrics(auth.orgId, metrics);
  return {
    key: 'report',
    title: `${tpl.name}（本周）`,
    items: values.map((m) => item(m.key, `${m.label}：${m.value}`, '招生周报', `查一下${m.label}`)),
  };
}

export async function buildSections(auth: AuthContext): Promise<DigestSection[]> {
  const sections: DigestSection[] = [];
  const report = await buildTemplateSection(auth);
  if (report) sections.push(report);
  const p = new Params();
  const taskScope = scopeFragment('task', 't', auth, p);
  const tasks = await query<any>(
    `select t.id, t.title, t.due_at, t.priority,
            (t.due_at < now() and t.status in ('pending','in_progress')) as overdue
     from task t where ${taskScope} and t.assignee_user_id = ${p.add(auth.userId)}
       and t.status in ('pending','in_progress')
     order by t.due_at asc nulls last limit 10`,
    p.values,
  );
  if (tasks.length) {
    sections.push({
      key: 'tasks',
      title: '今日待办',
      items: tasks.map((t) =>
        item(t.id, t.title, t.overdue ? '已逾期' : t.due_at ? `截止 ${formatDateTime(t.due_at)}` : '待处理', `完成任务：${t.title}`),
      ),
    });
  }

  const start = startOfTodayIso();
  const end = endOfTodayIso();

  if (auth.roleKey === 'consultant' || auth.roleKey === 'teacher') {
    const tq = new Params();
    const trialScope = scopeFragment('trial', 't', auth, tq);
    const trials = await query<any>(
      `select t.id, t.student_name, t.scheduled_at, co.name as course_name
       from trial t left join course co on co.id=t.course_id
       where ${trialScope} and t.scheduled_at >= ${tq.add(start)} and t.scheduled_at <= ${tq.add(end)}
       order by t.scheduled_at asc limit 10`,
      tq.values,
    );
    if (trials.length) {
      sections.push({
        key: 'trials',
        title: '今日试听',
        items: trials.map((t) =>
          item(t.id, `${formatDateTime(t.scheduled_at)} ${t.student_name} · ${t.course_name ?? ''}`, '试听', `生成${t.student_name}的试听邀约链接`),
        ),
      });
    }
  }

  if (auth.roleKey === 'consultant') {
    const lq = new Params();
    const leadScope = scopeFragment('lead', 'l', auth, lq);
    const leads = await query<any>(
      `select l.id, l.student_name, l.intention_level, l.score, l.next_follow_at
       from lead l where ${leadScope} and l.next_follow_at <= ${lq.add(end)}
         and l.status not in ('converted','lost')
       order by l.score desc limit 10`,
      lq.values,
    );
    if (leads.length) {
      sections.push({
        key: 'leads',
        title: '待跟进线索',
        items: leads.map((l) =>
          item(
            l.id,
            `${l.student_name}（${l.intention_level === 'high' ? '高' : l.intention_level === 'medium' ? '中' : '低'}意向 ${l.score} 分）`,
            l.next_follow_at ? `计划 ${formatDateTime(l.next_follow_at)}` : '待安排',
            `看下${l.student_name}的画像`,
          ),
        ),
      });
    }
    const pending = await query<{ c: number }>(
      `select count(*)::int as c from agent_pending_action where user_id=$1 and status='pending'`,
      [auth.userId],
    );
    if ((pending[0]?.c ?? 0) > 0) {
      sections.push({
        key: 'pending',
        title: '待确认动作',
        items: [item('pending', `${pending[0].c} 个高风险操作等待确认`, '10 分钟内有效', '查看我的待办')],
      });
    }
  }

  if (auth.roleKey === 'principal') {
    const campusIds = auth.campusIds.length ? auth.campusIds : [];
    const arr = `{${campusIds.join(',')}}`;
    const trials = await query<{ c: number }>(
      `select count(*)::int as c from trial where org_id=$1 and campus_id = any($2::uuid[])
       and scheduled_at >= $3 and scheduled_at <= $4`,
      [auth.orgId, arr, start, end],
    );
    const openLeads = await query<{ c: number }>(
      `select count(*)::int as c from lead where org_id=$1 and campus_id = any($2::uuid[]) and owner_user_id is null`,
      [auth.orgId, arr],
    );
    const overdue = await query<{ c: number }>(
      `select count(*)::int as c from task where org_id=$1 and campus_id = any($2::uuid[])
       and due_at < now() and status in ('pending','in_progress')`,
      [auth.orgId, arr],
    );
    sections.push({
      key: 'campus',
      title: '校区经营提醒',
      items: [
        item('trials', `今日试听 ${trials[0]?.c ?? 0} 节`, '金水校区', '今天有哪些试听'),
        item('open', `未认领线索 ${openLeads[0]?.c ?? 0} 条`, '公海', '查一下公海线索'),
        item('overdue', `逾期任务 ${overdue[0]?.c ?? 0} 条`, '需跟进', '查一下逾期任务'),
      ],
    });
  }

  if (auth.roleKey === 'admin') {
    const unsent = await query<{ c: number }>(
      `select count(*)::int as c from trial where org_id=$1 and invite_token is not null and invite_sent_at is null`,
      [auth.orgId],
    );
    const noFollow = await query<{ c: number }>(
      `select count(*)::int as c from lead where org_id=$1 and owner_user_id is null and status='new'`,
      [auth.orgId],
    );
    sections.push({
      key: 'admin',
      title: '机构异常提醒',
      items: [
        item('unsent', `${unsent[0]?.c ?? 0} 条试听邀约未发送`, '检查邀约', '今天有哪些试听'),
        item('nofollow', `${noFollow[0]?.c ?? 0} 条新线索无人跟进`, '公海', '查一下公海线索'),
      ],
    });
  }

  if (auth.roleKey === 'parent') {
    const children = await query<any>(
      `select s.id, s.name, cg.name as class_name, co.name as course_name, s.balance
       from student s left join class_group cg on cg.id=s.class_group_id left join course co on co.id=cg.course_id
       where s.org_id=$1 and s.parent_user_id=$2`,
      [auth.orgId, auth.userId],
    );
    if (children.length) {
      sections.push({
        key: 'children',
        title: '孩子学习提醒',
        items: children.map((c) =>
          item(c.id, `${c.name} · ${c.class_name ?? '未分班'}`, `余额 ¥${Number(c.balance)}`, '查一下我孩子的信息'),
        ),
      });
    }
    const trials = await query<any>(
      `select t.id, t.student_name, t.scheduled_at from trial t
       where t.org_id=$1 and (t.parent_phone in (select parent_phone from student where parent_user_id=$2)
         or t.lead_id in (select lead_id from student where parent_user_id=$2 and lead_id is not null))
         and t.scheduled_at >= $3 order by t.scheduled_at asc limit 5`,
      [auth.orgId, auth.userId, start],
    );
    if (trials.length) {
      sections.push({
        key: 'trials',
        title: '试听安排',
        items: trials.map((t) => item(t.id, `${t.student_name} ${formatDateTime(t.scheduled_at)}`, '试听提醒', '我孩子的试听安排')),
      });
    }
  }

  if (auth.roleKey === 'principal' || auth.roleKey === 'admin') {
    const expiring = await query<any>(
      `select c.id, to_char(c.end_date,'YYYY-MM-DD') as end_date, c.title, s.name as student_name
       from student_contract c join student s on s.id=c.student_id
       where c.org_id=$1 and c.status='signed' and c.end_date <= current_date + 30
       order by c.end_date asc limit 10`,
      [auth.orgId],
    );
    if (expiring.length) {
      sections.push({
        key: 'contracts',
        title: '合同到期提醒',
        items: expiring.map((c) =>
          item(c.id, `${c.student_name} · ${c.title}`, `到期 ${c.end_date}`, `查一下${c.student_name}的合同`),
        ),
      });
    }
    const unpaid = await query<{ c: number; total: string }>(
      `select count(*)::int as c, coalesce(sum(amount_due - amount_paid), 0) as total
       from finance_bill where org_id=$1 and status in ('unpaid','partial')`,
      [auth.orgId],
    );
    if ((unpaid[0]?.c ?? 0) > 0) {
      sections.push({
        key: 'finance',
        title: '欠费提醒',
        items: [
          item(
            'unpaid',
            `${unpaid[0].c} 笔账单未结清，共 ¥${Number(unpaid[0].total)}`,
            '财务对账',
            '查一下当前欠费对账',
          ),
        ],
      });
    }
  }

  if (auth.roleKey === 'parent') {
    const contracts = await query<any>(
      `select c.id, to_char(c.end_date,'YYYY-MM-DD') as end_date, c.title, s.name as student_name
       from student_contract c join student s on s.id=c.student_id
       where c.org_id=$1 and s.parent_user_id=$2 and c.status='signed' and c.end_date <= current_date + 30
       order by c.end_date asc limit 5`,
      [auth.orgId, auth.userId],
    );
    if (contracts.length) {
      sections.push({
        key: 'contracts',
        title: '合同到期提醒',
        items: contracts.map((c) => item(c.id, `${c.student_name} · ${c.title}`, `到期 ${c.end_date}`, '孩子的合同信息')),
      });
    }
    const bills = await query<any>(
      `select b.id, b.title, b.amount_due, b.amount_paid, s.name as student_name
       from finance_bill b join student s on s.id=b.student_id
       where b.org_id=$1 and s.parent_user_id=$2 and b.status in ('unpaid','partial') limit 5`,
      [auth.orgId, auth.userId],
    );
    if (bills.length) {
      sections.push({
        key: 'finance',
        title: '待缴费用',
        items: bills.map((b) =>
          item(b.id, `${b.student_name} · ${b.title}`, `待缴 ¥${Number(b.amount_due) - Number(b.amount_paid)}`, '孩子的缴费记录'),
        ),
      });
    }
  }

  return sections.filter((s) => s.items.length > 0);
}

async function logDigestRun(auth: AuthContext, after: Record<string, unknown>) {
  try {
    await query(
      `insert into ops_change_log (org_id, entity_type, entity_id, action, after, created_by)
       values ($1,'digest',$1,'run_user',$2,$3)`,
      [auth.orgId, JSON.stringify(after), auth.userId],
    );
  } catch (err) {
    console.warn('[digest] log run failed', (err as Error).message);
  }
}

export async function runDigestForUser(auth: AuthContext): Promise<{
  skipped: boolean;
  sections: DigestSection[];
  sessionId?: string;
  messageId?: string;
}> {
  const sections = await buildSections(auth);
  if (!sections.length) {
    await logDigestRun(auth, { status: 'skipped', sections: 0, userId: auth.userId });
    return { skipped: true, sections };
  }
  const session = await ensureInbox(auth);
  const date = todayDate();
  const card = digestCard(date, sections);
  card.meta = {
    tables: sections.map((s) => ({ table: s.key, rows: s.items.length, op: 'read' as const })),
    audited: false,
    mode: 'digest',
  };
  const messageId = await insertAssistantMessage({
    orgId: auth.orgId,
    sessionId: session.id,
    content: `早上好，${auth.name}。今天有 ${sections.reduce((n, s) => n + s.items.length, 0)} 项待办。`,
    cards: [card],
    toolCalls: [],
  });
  await withTx((tx) =>
    insertNotification(tx, {
      orgId: auth.orgId,
      userId: auth.userId,
      kind: 'digest',
      title: '今日待办',
      body: sections.map((s) => `${s.title} ${s.items.length} 项`).join('，'),
      payload: { date, sections },
      dedupeKey: `digest:${auth.userId}:${date}`,
    }),
  );
  notifyWebhook(
    auth.orgId,
    `【今日待办】${auth.name}：` + sections.map((s) => `${s.title} ${s.items.length} 项`).join('，'),
  );
  await logDigestRun(auth, {
    status: 'sent',
    userId: auth.userId,
    sections: sections.length,
    items: sections.reduce((n, s) => n + s.items.length, 0),
    titles: sections.map((s) => s.title),
  });
  return { skipped: false, sections, sessionId: session.id, messageId };
}

async function authForUser(row: {
  id: string;
  name: string;
  org_id: string;
  role_key: string;
  role_name: string;
  scope: string;
  campus_ids: string[];
}): Promise<AuthContext> {
  const perms = await query<{ code: string }>(
    `select p.code from role_permission rp join permission p on p.id=rp.permission_id
     join app_role r on r.id=rp.role_id where r.code=$1`,
    [row.role_key],
  );
  return {
    userId: row.id,
    name: row.name,
    orgId: row.org_id,
    roleKey: row.role_key as AuthContext['roleKey'],
    roleName: row.role_name,
    scope: row.scope as AuthContext['scope'],
    campusIds: row.campus_ids ?? [],
    permissions: new Set(perms.map((p) => p.code)),
  };
}

export async function runDigestAll(
  trigger: 'manual' | 'schedule' | 'retry' = 'manual',
  onlyUserIds?: string[],
): Promise<{ runId: string; users: number; sent: number; skipped: number; failed: number; detail: Array<Record<string, unknown>> }> {
  const run = (
    await query<{ id: string }>(`insert into digest_run (trigger, status) values ($1,'running') returning id`, [trigger])
  )[0];
  const userRows = await query<any>(
    `select distinct u.id, u.name, u.org_id, r.code as role_key, r.name as role_name, ur.scope, ur.campus_ids
     from app_user u join user_role ur on ur.user_id=u.id join app_role r on r.id=ur.role_id
     left join digest_subscription ds on ds.user_id=u.id
     where u.status='active' and r.code in ('admin','principal','consultant','teacher','parent')
       and coalesce(ds.enabled, true) = true
       and ($1::uuid[] is null or u.id = any($1::uuid[]))`,
    [onlyUserIds?.length ? `{${onlyUserIds.join(',')}}` : null],
  );
  let sent = 0;
  let skipped = 0;
  let failed = 0;
  const detail: Array<Record<string, unknown>> = [];
  for (const u of userRows) {
    try {
      const auth = await authForUser(u);
      const r = await runDigestForUser(auth);
      if (r.skipped) {
        skipped++;
        detail.push({ userId: u.id, name: u.name, status: 'skipped', reason: '今日无待办' });
      } else {
        sent++;
        detail.push({ userId: u.id, name: u.name, status: 'sent', sessionId: r.sessionId, messageId: r.messageId });
      }
    } catch (err) {
      failed++;
      detail.push({ userId: u.id, name: u.name, status: 'failed', error: (err as Error).message });
    }
  }
  const status = failed === 0 ? 'success' : sent + skipped > 0 ? 'partial' : 'failed';
  await query(
    `update digest_run set status=$1, users=$2, sent=$3, skipped=$4, failed=$5, detail=$6, finished_at=now() where id=$7`,
    [status, userRows.length, sent, skipped, failed, JSON.stringify(detail), run.id],
  );
  return { runId: run.id, users: userRows.length, sent, skipped, failed, detail };
}

/** 重跑某次简报中失败的用户，并保留原运行记录可追溯 */
export async function retryDigestRun(runId: string) {
  const rows = await query<any>(`select * from digest_run where id=$1`, [runId]);
  const run = rows[0];
  if (!run) return null;
  const failedIds = (Array.isArray(run.detail) ? run.detail : [])
    .filter((d: any) => d.status === 'failed')
    .map((d: any) => d.userId)
    .filter(Boolean);
  if (!failedIds.length) return { retried: 0, runId: null, sourceRunId: runId };
  const result = await runDigestAll('retry', failedIds);
  return { retried: failedIds.length, sourceRunId: runId, ...result };
}

export { listMyOpenTasks };
