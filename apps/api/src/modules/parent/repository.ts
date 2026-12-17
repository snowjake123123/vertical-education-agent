import type { AuthContext } from '../../shared/permissions';
import { query } from '../../db/client';

export interface ParentOverview {
  children: any[];
  schedules: any[];
  attendance: any[];
  lessons: any[];
  comments: any[];
  notifications: any[];
  bills: any[];
  payments: any[];
  contracts: any[];
  homework: any[];
  messages: any[];
  leaves: any[];
  arrivals: any[];
  assessments: any[];
  reminders: Array<{ kind: string; title: string; detail: string }>;
}

/** 家长端聚合：只返回 parent_user_id = 当前用户 的孩子数据 */
export async function parentOverview(auth: AuthContext, studentId?: string | null): Promise<ParentOverview> {
  const sid = studentId ?? null;
  const children = await query<any>(
    `select s.id, s.name, s.gender, s.status, cg.name as class_name, co.name as course_name,
            ca.name as campus_name
     from student s
     left join class_group cg on cg.id = s.class_group_id
     left join course co on co.id = cg.course_id
     left join campus ca on ca.id = s.campus_id
     where s.org_id = $1 and s.parent_user_id = $2 and ($3::uuid is null or s.id = $3) order by s.created_at`,
    [auth.orgId, auth.userId, sid],
  );
  if (!children.length) {
    return {
      children: [],
      schedules: [],
      attendance: [],
      lessons: [],
      comments: [],
      notifications: [],
      bills: [],
      payments: [],
      contracts: [],
      homework: [],
      messages: [],
      leaves: [],
      arrivals: [],
      assessments: [],
      reminders: [],
    };
  }

  const schedules = await query<any>(
    `select cs.id, cs.start_at, cs.end_at, cs.room, cs.status, cg.name as class_name,
            co.name as course_name, te.name as teacher_name
     from class_schedule cs
     join class_group cg on cg.id = cs.class_group_id
     join course co on co.id = cs.course_id
     left join app_user te on te.id = cs.teacher_id
     where cs.org_id = $1 and cs.class_group_id in (
       select s.class_group_id from student s where s.parent_user_id = $2 and s.class_group_id is not null
     ) and ($3::uuid is null or cs.class_group_id in (select class_group_id from student where id = $3))
       and cs.start_at >= current_date - 1 and cs.status <> 'cancelled'
     order by cs.start_at asc limit 20`,
    [auth.orgId, auth.userId, sid],
  );

  const attendance = await query<any>(
    `select a.id, to_char(a.class_date,'YYYY-MM-DD') as class_date, a.status, a.lesson_units, a.note, s.name as student_name,
            cg.name as class_name, co.name as course_name
     from class_attendance a
     join student s on s.id = a.student_id
     join class_group cg on cg.id = a.class_group_id
     join course co on co.id = cg.course_id
     where a.org_id = $1 and s.parent_user_id = $2 and ($3::uuid is null or s.id = $3)
     order by a.class_date desc limit 30`,
    [auth.orgId, auth.userId, sid],
  );

  const lessons = await query<any>(
    `select sc.id, co.name as course_name, cg.name as class_name,
            sc.total_lessons, sc.used_lessons, sc.remaining_lessons,
            to_char(sc.expires_at,'YYYY-MM-DD') as expires_at, sc.status,
            s.name as student_name
     from student_course sc
     join student s on s.id = sc.student_id
     join course co on co.id = sc.course_id
     left join class_group cg on cg.id = sc.class_group_id
     where sc.org_id = $1 and s.parent_user_id = $2 and ($3::uuid is null or s.id = $3) order by s.name, co.name`,
    [auth.orgId, auth.userId, sid],
  );

  const comments = await query<any>(
    `select c.id, c.kind, c.score, c.content, c.created_at, s.name as student_name, te.name as teacher_name
     from student_comment c
     join student s on s.id = c.student_id
     left join app_user te on te.id = c.teacher_id
     where c.org_id = $1 and s.parent_user_id = $2 and ($3::uuid is null or s.id = $3) and c.visible_to_parent = true
     order by c.created_at desc limit 20`,
    [auth.orgId, auth.userId, sid],
  );

  const notifications = await query<any>(
    `select id, kind, title, body, status, created_at from notification
     where org_id = $1 and user_id = $2 order by created_at desc limit 20`,
    [auth.orgId, auth.userId],
  );

  const bills = await query<any>(
    `select b.id, b.title, b.amount_due, b.amount_paid, b.status,
            to_char(b.due_date,'YYYY-MM-DD') as due_date, s.name as student_name
     from finance_bill b join student s on s.id = b.student_id
     where b.org_id = $1 and s.parent_user_id = $2 and ($3::uuid is null or s.id = $3) order by b.due_date asc nulls last`,
    [auth.orgId, auth.userId, sid],
  );

  const payments = await query<any>(
    `select p.id, p.direction, p.amount, p.method, p.paid_at, p.note, b.title as bill_title,
            s.name as student_name
     from payment p join student s on s.id = p.student_id
     left join finance_bill b on b.id = p.bill_id
     where p.org_id = $1 and s.parent_user_id = $2 and ($3::uuid is null or s.id = $3) order by p.paid_at desc limit 30`,
    [auth.orgId, auth.userId, sid],
  );

  const contracts = await query<any>(
    `select c.id, c.title, c.total_amount, c.total_lessons,
            to_char(c.start_date,'YYYY-MM-DD') as start_date, to_char(c.end_date,'YYYY-MM-DD') as end_date,
            c.status, c.signed_at, c.signed_by, s.name as student_name
     from student_contract c join student s on s.id = c.student_id
     where c.org_id = $1 and s.parent_user_id = $2 and ($3::uuid is null or s.id = $3) order by c.end_date asc`,
    [auth.orgId, auth.userId, sid],
  );

  const homework = await query<any>(
    `select h.id, h.title, h.content, h.due_at, h.status, h.created_at,
            (select row_to_json(x) from (select status, score, feedback, submitted_at from homework_submission
              where homework_id=h.id and student_id in (select id from student where parent_user_id=$2)) x) as submission
     from homework h
     where h.org_id=$1 and h.class_group_id in (
       select class_group_id from student where parent_user_id=$2 and class_group_id is not null
     ) and ($3::uuid is null or h.class_group_id in (select class_group_id from student where id = $3))
     order by h.created_at desc limit 20`,
    [auth.orgId, auth.userId, sid],
  );

  const messages = await query<any>(
    `select m.id, m.direction, m.content, m.status, m.created_at, s.name as student_name
     from parent_message m join student s on s.id=m.student_id
     where m.org_id=$1 and s.parent_user_id=$2 and ($3::uuid is null or s.id = $3) order by m.created_at asc limit 50`,
    [auth.orgId, auth.userId, sid],
  );

  const leaves = await query<any>(
    `select l.id, l.reason, l.status, l.created_at, to_char(l.decided_at,'YYYY-MM-DD HH24:MI') as decided_at,
            s.name as student_name
     from leave_request l join student s on s.id=l.student_id
     where l.org_id=$1 and s.parent_user_id=$2 and ($3::uuid is null or s.id = $3) order by l.created_at desc limit 20`,
    [auth.orgId, auth.userId, sid],
  );

  const arrivals = await query<any>(
    `select a.id, a.event, a.source, a.occurred_at, s.name as student_name
     from arrival_event a join student s on s.id=a.student_id
     where a.org_id=$1 and s.parent_user_id=$2 and ($3::uuid is null or s.id = $3) order by a.occurred_at desc limit 20`,
    [auth.orgId, auth.userId, sid],
  );

  const assessments = await query<any>(
    `select a.id, a.title, a.score, a.full_score, a.weak_points, a.report, a.created_at, s.name as student_name
     from assessment a join student s on s.id=a.student_id
     where a.org_id=$1 and s.parent_user_id=$2 and ($3::uuid is null or s.id = $3) order by a.created_at desc limit 10`,
    [auth.orgId, auth.userId, sid],
  );

  const reminders: ParentOverview['reminders'] = [];  for (const c of contracts) {
    if (c.status !== 'signed') continue;
    const days = Math.ceil((new Date(`${c.end_date}T00:00:00+08:00`).getTime() - Date.now()) / 86400000);
    if (days <= 30) {
      reminders.push({
        kind: 'contract',
        title: `${c.student_name}的合同${days < 0 ? '已到期' : `将在 ${days} 天后到期`}`,
        detail: `${c.title} · ${c.end_date}`,
      });
    }
  }
  for (const l of lessons) {
    if (Number(l.remaining_lessons) <= 5) {
      reminders.push({
        kind: 'lesson',
        title: `${l.student_name}的${l.course_name}剩余 ${l.remaining_lessons} 课时`,
        detail: '课时即将用完，可联系老师续费',
      });
    }
  }
  for (const b of bills) {
    if (b.status === 'unpaid' || b.status === 'partial') {
      reminders.push({
        kind: 'finance',
        title: `${b.student_name}有一笔待缴费用 ¥${Number(b.amount_due) - Number(b.amount_paid)}`,
        detail: `${b.title}${b.due_date ? ` · 截止 ${b.due_date}` : ''}`,
      });
    }
  }

  return {
    children,
    schedules,
    attendance,
    lessons,
    comments,
    notifications,
    bills,
    payments,
    contracts,
    homework,
    messages,
    leaves,
    arrivals,
    assessments,
    reminders,
  };
}
