import type { AuthContext } from '../../shared/permissions';
import { ForbiddenError } from '../../shared/errors';
import { Params, scopeFragment } from '../../shared/scope-sql';
import { maskPhone } from '../../shared/text';
import { query } from '../../db/client';
import { STATUS_LABEL } from '../../agent/cards/builders';

export interface ViewResult {
  view: string;
  columns: Array<{ key: string; label: string }>;
  rows: Array<Record<string, unknown>>;
  total: number;
  page: number;
  pageSize: number;
}

function pageOf(query: Record<string, unknown>) {
  const page = Math.max(1, Number(query.page ?? 1));
  const pageSize = Math.min(100, Math.max(1, Number(query.pageSize ?? 20)));
  return { page, pageSize, offset: (page - 1) * pageSize };
}

export async function leadsView(auth: AuthContext, qs: Record<string, any>): Promise<ViewResult> {
  const { page, pageSize, offset } = pageOf(qs);
  const p = new Params();
  const where = [scopeFragment('lead', 'l', auth, p)];
  if (qs.status) where.push(`l.status = ${p.add(qs.status)}`);
  if (qs.intentionLevel) where.push(`l.intention_level = ${p.add(qs.intentionLevel)}`);
  if (qs.keyword) {
    const kw = p.add(`%${qs.keyword}%`);
    where.push(`(l.student_name ilike ${kw} or l.parent_phone ilike ${kw} or l.parent_name ilike ${kw})`);
  }
  if (qs.owner === 'me') where.push(`l.owner_user_id = ${p.add(auth.userId)}`);
  if (qs.campusId) where.push(`l.campus_id = ${p.add(qs.campusId)}`);
  const clause = where.join(' and ');
  const total = await query<{ c: number }>(`select count(*)::int as c from lead l where ${clause}`, p.values);
  const p2 = new Params();
  const where2 = [scopeFragment('lead', 'l', auth, p2)];
  if (qs.status) where2.push(`l.status = ${p2.add(qs.status)}`);
  if (qs.intentionLevel) where2.push(`l.intention_level = ${p2.add(qs.intentionLevel)}`);
  if (qs.keyword) {
    const kw = p2.add(`%${qs.keyword}%`);
    where2.push(`(l.student_name ilike ${kw} or l.parent_phone ilike ${kw} or l.parent_name ilike ${kw})`);
  }
  if (qs.owner === 'me') where2.push(`l.owner_user_id = ${p2.add(auth.userId)}`);
  if (qs.campusId) where2.push(`l.campus_id = ${p2.add(qs.campusId)}`);
  const rows = await query<any>(
    `select l.id, l.student_name, l.parent_phone, l.grade, l.status, l.intention_level, l.score,
            u.name as owner_name, c.name as campus_name, l.next_follow_at
     from lead l left join app_user u on u.id=l.owner_user_id left join campus c on c.id=l.campus_id
     where ${where2.join(' and ')} order by l.score desc, l.updated_at desc
     limit ${p2.add(pageSize)} offset ${p2.add(offset)}`,
    p2.values,
  );
  return {
    view: 'leads',
    columns: [
      { key: 'studentName', label: '学员' },
      { key: 'parentPhone', label: '家长电话' },
      { key: 'grade', label: '年级' },
      { key: 'statusLabel', label: '状态' },
      { key: 'intentionLabel', label: '意向' },
      { key: 'score', label: '评分' },
      { key: 'ownerName', label: '归属' },
      { key: 'nextFollowAt', label: '下次跟进' },
    ],
    rows: rows.map((r) => ({
      id: r.id,
      studentName: r.student_name,
      parentPhone: maskPhone(r.parent_phone),
      grade: r.grade ?? '—',
      statusLabel: STATUS_LABEL[r.status] ?? r.status,
      intentionLabel: r.intention_level === 'high' ? '高' : r.intention_level === 'medium' ? '中' : '低',
      score: r.score,
      ownerName: r.owner_name ?? '公海',
      nextFollowAt: r.next_follow_at,
      _rowText: `看下${r.student_name}的画像`,
    })),
    total: total[0]?.c ?? 0,
    page,
    pageSize,
  };
}

export async function trialsView(auth: AuthContext, qs: Record<string, any>): Promise<ViewResult> {
  const { page, pageSize, offset } = pageOf(qs);
  const build = (p: Params) => {
    const where = [scopeFragment('trial', 't', auth, p)];
    if (qs.dateFrom) where.push(`t.scheduled_at >= ${p.add(qs.dateFrom)}`);
    if (qs.dateTo) where.push(`t.scheduled_at <= ${p.add(qs.dateTo)}`);
    if (qs.status) where.push(`t.status = ${p.add(qs.status)}`);
    if (qs.mine === 'true') {
      const field = auth.roleKey === 'teacher' ? 'teacher_id' : 'consultant_id';
      where.push(`t.${field} = ${p.add(auth.userId)}`);
    }
    return where.join(' and ');
  };
  const p = new Params();
  const total = await query<{ c: number }>(`select count(*)::int as c from trial t where ${build(p)}`, p.values);
  const p2 = new Params();
  const rows = await query<any>(
    `select t.id, t.student_name, t.parent_phone, co.name as course_name, te.name as teacher_name,
            cu.name as consultant_name, ca.name as campus_name, t.scheduled_at, t.status
     from trial t left join course co on co.id=t.course_id left join app_user te on te.id=t.teacher_id
     left join app_user cu on cu.id=t.consultant_id left join campus ca on ca.id=t.campus_id
     where ${build(p2)} order by t.scheduled_at desc limit ${p2.add(pageSize)} offset ${p2.add(offset)}`,
    p2.values,
  );
  return {
    view: 'trials',
    columns: [
      { key: 'studentName', label: '学员' },
      { key: 'courseName', label: '课程' },
      { key: 'teacherName', label: '老师' },
      { key: 'scheduledAt', label: '时间' },
      { key: 'statusLabel', label: '状态' },
      { key: 'consultantName', label: '顾问' },
      { key: 'campusName', label: '校区' },
    ],
    rows: rows.map((r) => ({
      id: r.id,
      studentName: r.student_name,
      courseName: r.course_name ?? '—',
      teacherName: r.teacher_name ?? '待定',
      scheduledAt: r.scheduled_at,
      statusLabel: STATUS_LABEL[r.status] ?? r.status,
      consultantName: r.consultant_name ?? '—',
      campusName: r.campus_name ?? '—',
      _rowText: `生成${r.student_name}的试听邀约链接`,
    })),
    total: total[0]?.c ?? 0,
    page,
    pageSize,
  };
}

export async function studentsView(auth: AuthContext, qs: Record<string, any>): Promise<ViewResult> {
  const { page, pageSize, offset } = pageOf(qs);
  const build = (p: Params) => {
    const where = [scopeFragment('student', 's', auth, p)];
    if (qs.keyword) {
      const kw = p.add(`%${qs.keyword}%`);
      where.push(`(s.name ilike ${kw} or s.parent_name ilike ${kw} or s.parent_phone ilike ${kw})`);
    }
    if (qs.classGroupId) where.push(`s.class_group_id = ${p.add(qs.classGroupId)}`);
    if (qs.status) where.push(`s.status = ${p.add(qs.status)}`);
    if (qs.campusId) where.push(`s.campus_id = ${p.add(qs.campusId)}`);
    return where.join(' and ');
  };
  const p = new Params();
  const total = await query<{ c: number }>(`select count(*)::int as c from student s where ${build(p)}`, p.values);
  const p2 = new Params();
  const rows = await query<any>(
    `select s.id, s.name, s.parent_phone, cg.name as class_name, co.name as course_name,
            s.status, s.balance, ca.name as campus_name
     from student s left join class_group cg on cg.id=s.class_group_id
     left join course co on co.id=cg.course_id left join campus ca on ca.id=s.campus_id
     where ${build(p2)} order by s.enrolled_at desc nulls last limit ${p2.add(pageSize)} offset ${p2.add(offset)}`,
    p2.values,
  );
  return {
    view: 'students',
    columns: [
      { key: 'name', label: '学员' },
      { key: 'className', label: '班级' },
      { key: 'courseName', label: '课程' },
      { key: 'statusLabel', label: '状态' },
      { key: 'balance', label: '余额(元)' },
      { key: 'parentPhone', label: '家长电话' },
      { key: 'campusName', label: '校区' },
    ],
    rows: rows.map((r) => ({
      id: r.id,
      name: r.name,
      className: r.class_name ?? '未分班',
      courseName: r.course_name ?? '—',
      statusLabel: STATUS_LABEL[r.status] ?? r.status,
      balance: Number(r.balance),
      parentPhone: maskPhone(r.parent_phone),
      campusName: r.campus_name ?? '—',
      _rowText: `查一下${r.name}`,
    })),
    total: total[0]?.c ?? 0,
    page,
    pageSize,
  };
}

export async function tasksView(auth: AuthContext, qs: Record<string, any>): Promise<ViewResult> {
  const { page, pageSize, offset } = pageOf(qs);
  const build = (p: Params) => {
    const where = [scopeFragment('task', 't', auth, p)];
    if (qs.status) where.push(`t.status = ${p.add(qs.status)}`);
    if (qs.assignee === 'me') where.push(`t.assignee_user_id = ${p.add(auth.userId)}`);
    if (qs.overdue === 'true') where.push(`t.due_at < now() and t.status in ('pending','in_progress')`);
    return where.join(' and ');
  };
  const p = new Params();
  const total = await query<{ c: number }>(`select count(*)::int as c from task t where ${build(p)}`, p.values);
  const p2 = new Params();
  const rows = await query<any>(
    `select t.id, t.title, t.status, t.priority, t.due_at, t.result_note,
            a.name as assignee_name, c.name as creator_name,
            (t.due_at < now() and t.status in ('pending','in_progress')) as overdue
     from task t left join app_user a on a.id=t.assignee_user_id left join app_user c on c.id=t.creator_user_id
     where ${build(p2)} order by t.created_at desc limit ${p2.add(pageSize)} offset ${p2.add(offset)}`,
    p2.values,
  );
  return {
    view: 'tasks',
    columns: [
      { key: 'title', label: '任务' },
      { key: 'statusLabel', label: '状态' },
      { key: 'priorityLabel', label: '优先级' },
      { key: 'assigneeName', label: '责任人' },
      { key: 'creatorName', label: '派发人' },
      { key: 'dueAt', label: '截止' },
    ],
    rows: rows.map((r) => ({
      id: r.id,
      title: r.title,
      statusLabel: STATUS_LABEL[r.status] ?? r.status,
      priorityLabel: r.priority === 'high' ? '高' : r.priority === 'medium' ? '中' : '低',
      assigneeName: r.assignee_name ?? '—',
      creatorName: r.creator_name ?? '—',
      dueAt: r.due_at,
      overdue: Boolean(r.overdue),
      _rowText: `完成任务：${r.title}`,
    })),
    total: total[0]?.c ?? 0,
    page,
    pageSize,
  };
}

export async function auditView(auth: AuthContext, qs: Record<string, any>): Promise<ViewResult> {
  const { page, pageSize, offset } = pageOf(qs);
  const build = (p: Params) => {
    const org = p.add(auth.orgId);
    const where = [`a.org_id = ${org}`];
    if (auth.scope === 'campus') {
      const ids = p.add(`{${auth.campusIds.join(',')}}`);
      where.push(
        `(a.actor_user_id in (select ur.user_id from user_role ur where ur.org_id=${org} and ur.campus_ids && ${ids}::uuid[]))`,
      );
    }
    if (qs.decision) where.push(`a.decision = ${p.add(qs.decision)}`);
    if (qs.action) where.push(`a.action ilike ${p.add(`%${qs.action}%`)}`);
    if (qs.actorUserId) where.push(`a.actor_user_id = ${p.add(qs.actorUserId)}`);
    if (qs.dateFrom) where.push(`a.created_at >= ${p.add(qs.dateFrom)}`);
    if (qs.dateTo) where.push(`a.created_at <= ${p.add(qs.dateTo)}`);
    return where.join(' and ');
  };
  const p = new Params();
  const total = await query<{ c: number }>(`select count(*)::int as c from audit_log a where ${build(p)}`, p.values);
  const p2 = new Params();
  const rows = await query<any>(
    `select a.id, a.created_at, a.actor_role, a.action, a.resource_type, a.resource_id,
            a.decision, a.reason, a.request_id, u.name as actor_name, a.after
     from audit_log a left join app_user u on u.id=a.actor_user_id
     where ${build(p2)} order by a.created_at desc limit ${p2.add(pageSize)} offset ${p2.add(offset)}`,
    p2.values,
  );
  return {
    view: 'audit',
    columns: [
      { key: 'createdAt', label: '时间' },
      { key: 'actorName', label: '操作人' },
      { key: 'actorRole', label: '角色' },
      { key: 'action', label: '动作' },
      { key: 'resourceType', label: '资源' },
      { key: 'decision', label: '结果' },
      { key: 'reason', label: '原因' },
      { key: 'requestId', label: 'requestId' },
    ],
    rows: rows.map((r) => ({
      id: String(r.id),
      createdAt: r.created_at,
      actorName: r.actor_name ?? '系统',
      actorRole: r.actor_role ?? '—',
      action: r.action,
      resourceType: r.resource_type,
      decision: r.decision,
      reason: r.reason ?? '',
      requestId: r.request_id ?? '',
      after: r.after,
    })),
    total: total[0]?.c ?? 0,
    page,
    pageSize,
  };
}

export async function permissionsView(auth: AuthContext): Promise<ViewResult> {
  const roles = await query<{ code: string; name: string; description: string }>(
    `select code, name, description from app_role order by case code
       when 'admin' then 0 when 'principal' then 1 when 'consultant' then 2 when 'teacher' then 3 else 4 end`,
  );
  const perms = await query<{ code: string; description: string }>(`select code, description from permission order by code`);
  const granted = await query<{ role_code: string; perm_code: string }>(
    `select r.code as role_code, p.code as perm_code from role_permission rp
     join app_role r on r.id=rp.role_id join permission p on p.id=rp.permission_id`,
  );
  const set = new Set(granted.map((g) => `${g.role_code}:${g.perm_code}`));
  return {
    view: 'permissions',
    columns: [{ key: 'roleName', label: '角色' }, ...perms.map((p) => ({ key: p.code, label: p.code }))],
    rows: roles.map((r) => {
      const row: Record<string, unknown> = { id: r.code, roleName: r.name, roleCode: r.code, current: r.code === auth.roleKey };
      for (const p of perms) row[p.code] = set.has(`${r.code}:${p.code}`);
      return row;
    }),
    total: roles.length,
    page: 1,
    pageSize: roles.length,
  };
}

export async function coursesView(auth: AuthContext, qs: Record<string, any>): Promise<ViewResult> {
  const params: unknown[] = [auth.orgId];
  let where = `c.org_id=$1`;
  if (qs.status) {
    params.push(qs.status);
    where += ` and c.status=$${params.length}`;
  }
  const rows = await query<any>(
    `select c.id, c.name, c.category, c.price, c.duration_min, c.status
     from course c where ${where} order by c.name limit 100`,
    params,
  );
  return {
    view: 'courses',
    columns: [
      { key: 'name', label: '课程' },
      { key: 'category', label: '类别' },
      { key: 'price', label: '价格(元)' },
      { key: 'durationMin', label: '时长(分钟)' },
      { key: 'statusLabel', label: '状态' },
    ],
    rows: rows.map((r) => ({
      id: r.id,
      name: r.name,
      category: r.category ?? '—',
      price: Number(r.price),
      durationMin: r.duration_min,
      statusLabel: STATUS_LABEL[r.status] ?? r.status,
      _rowText: `新建课程：${r.name}，价格 ${Number(r.price)}`,
    })),
    total: rows.length,
    page: 1,
    pageSize: rows.length,
  };
}

export async function schedulesView(auth: AuthContext, qs: Record<string, any>): Promise<ViewResult> {
  const { page, pageSize, offset } = pageOf(qs);
  const params: unknown[] = [auth.orgId];
  const where = [`s.org_id=$1`];
  if (auth.scope === 'campus') {
    params.push(`{${auth.campusIds.join(',')}}`);
    where.push(`s.campus_id = any($${params.length}::uuid[])`);
  }
  if (auth.scope === 'class' || auth.scope === 'own') {
    params.push(auth.userId);
    where.push(`(s.teacher_id = $${params.length} or s.created_by = $${params.length})`);
  }
  if (qs.mine === 'true') {
    params.push(auth.userId);
    where.push(`s.teacher_id=$${params.length}`);
  }
  if (qs.dateFrom) {
    params.push(qs.dateFrom);
    where.push(`s.start_at >= $${params.length}`);
  }
  if (qs.dateTo) {
    params.push(qs.dateTo);
    where.push(`s.start_at <= $${params.length}`);
  }
  const clause = where.join(' and ');
  const total = await query<{ c: number }>(`select count(*)::int as c from class_schedule s where ${clause}`, params);
  const p2 = [...params, pageSize, offset];
  const rows = await query<any>(
    `select s.id, s.start_at, s.end_at, s.room, s.status, cg.name as class_name, co.name as course_name,
            te.name as teacher_name, ca.name as campus_name
     from class_schedule s
     join class_group cg on cg.id=s.class_group_id
     join course co on co.id=s.course_id
     left join app_user te on te.id=s.teacher_id
     left join campus ca on ca.id=s.campus_id
     where ${clause} order by s.start_at asc limit $${params.length + 1} offset $${params.length + 2}`,
    p2,
  );
  return {
    view: 'schedules',
    columns: [
      { key: 'startAt', label: '上课时间' },
      { key: 'className', label: '班级' },
      { key: 'courseName', label: '课程' },
      { key: 'teacherName', label: '老师' },
      { key: 'room', label: '教室' },
      { key: 'statusLabel', label: '状态' },
    ],
    rows: rows.map((r) => ({
      id: r.id,
      startAt: r.start_at,
      endAt: r.end_at,
      className: r.class_name,
      courseName: r.course_name,
      teacherName: r.teacher_name ?? '待定',
      room: r.room ?? '—',
      campusName: r.campus_name ?? '—',
      statusLabel: STATUS_LABEL[r.status] ?? r.status,
      _rowText: `为${r.class_name}排课`,
    })),
    total: total[0]?.c ?? 0,
    page,
    pageSize,
  };
}

export async function commentsView(auth: AuthContext, qs: Record<string, any>): Promise<ViewResult> {
  const { page, pageSize, offset } = pageOf(qs);
  const build = (p: Params) => {
    const where = [scopeFragment('student', 's', auth, p)];
    if (auth.scope === 'self') where.push(`c.visible_to_parent = true`);
    if (qs.keyword) {
      const kw = p.add(`%${qs.keyword}%`);
      where.push(`(s.name ilike ${kw} or c.content ilike ${kw})`);
    }
    return where.join(' and ');
  };
  const p = new Params();
  const total = await query<{ c: number }>(
    `select count(*)::int as c from student_comment c join student s on s.id=c.student_id where ${build(p)}`,
    p.values,
  );
  const p2 = new Params();
  const rows = await query<any>(
    `select c.id, c.created_at, c.kind, c.score, c.content, c.visible_to_parent,
            s.name as student_name, te.name as teacher_name
     from student_comment c join student s on s.id=c.student_id
     left join app_user te on te.id=c.teacher_id
     where ${build(p2)} order by c.created_at desc limit ${p2.add(pageSize)} offset ${p2.add(offset)}`,
    p2.values,
  );
  return {
    view: 'comments',
    columns: [
      { key: 'createdAt', label: '时间' },
      { key: 'studentName', label: '学员' },
      { key: 'teacherName', label: '老师' },
      { key: 'kindLabel', label: '类型' },
      { key: 'score', label: '评分' },
      { key: 'content', label: '内容' },
      { key: 'visibleLabel', label: '家长可见' },
    ],
    rows: rows.map((r) => ({
      id: r.id,
      createdAt: r.created_at,
      studentName: r.student_name,
      teacherName: r.teacher_name ?? '—',
      kindLabel: r.kind === 'trial' ? '试听反馈' : r.kind === 'monthly' ? '月度点评' : r.kind === 'general' ? '综合反馈' : '课堂点评',
      score: r.score ?? '—',
      content: r.content,
      visibleLabel: r.visible_to_parent ? '是' : '否',
    })),
    total: total[0]?.c ?? 0,
    page,
    pageSize,
  };
}

export async function membersView(auth: AuthContext, qs: Record<string, any>): Promise<ViewResult> {
  const params: unknown[] = [auth.orgId];
  let where = `u.org_id=$1`;
  if (qs.keyword) {
    params.push(`%${qs.keyword}%`);
    where += ` and (u.name ilike $${params.length} or u.phone ilike $${params.length})`;
  }
  if (qs.role) {
    params.push(qs.role);
    where += ` and r.code=$${params.length}`;
  }
  const rows = await query<any>(
    `select u.id, u.name, u.phone, u.status, u.last_login_at, r.code as role_code, r.name as role_name,
            ur.scope, ur.campus_ids
     from app_user u join user_role ur on ur.user_id=u.id join app_role r on r.id=ur.role_id
     where ${where} order by u.name limit 100`,
    params,
  );
  return {
    view: 'members',
    columns: [
      { key: 'name', label: '姓名' },
      { key: 'phone', label: '手机号' },
      { key: 'roleName', label: '角色' },
      { key: 'scopeLabel', label: '数据范围' },
      { key: 'statusLabel', label: '状态' },
      { key: 'lastLoginAt', label: '最近登录' },
    ],
    rows: rows.map((r) => ({
      id: r.id,
      name: r.name,
      phone: maskPhone(r.phone),
      roleName: r.role_name,
      roleCode: r.role_code,
      scopeLabel: r.scope,
      statusLabel: r.status === 'active' ? '启用' : '停用',
      lastLoginAt: r.last_login_at,
    })),
    total: rows.length,
    page: 1,
    pageSize: rows.length,
  };
}

export async function notificationsView(auth: AuthContext, qs: Record<string, any>): Promise<ViewResult> {
  const { page, pageSize, offset } = pageOf(qs);
  const params: unknown[] = [auth.orgId, auth.userId];
  let where = `n.org_id=$1 and n.user_id=$2`;
  if (qs.status) {
    params.push(qs.status);
    where += ` and n.status=$${params.length}`;
  }
  const total = await query<{ c: number }>(`select count(*)::int as c from notification n where ${where}`, params);
  params.push(pageSize, offset);
  const rows = await query<any>(
    `select n.id, n.kind, n.title, n.body, n.channel, n.status, n.created_at, n.read_at
     from notification n where ${where} order by n.created_at desc
     limit $${params.length - 1} offset $${params.length}`,
    params,
  );
  return {
    view: 'notifications',
    columns: [
      { key: 'createdAt', label: '时间' },
      { key: 'title', label: '标题' },
      { key: 'body', label: '内容' },
      { key: 'channel', label: '渠道' },
      { key: 'statusLabel', label: '状态' },
    ],
    rows: rows.map((r) => ({
      id: r.id,
      createdAt: r.created_at,
      title: r.title,
      body: r.body,
      channel: r.channel,
      statusLabel: r.status === 'read' ? '已读' : '未读',
      status: r.status,
    })),
    total: total[0]?.c ?? 0,
    page,
    pageSize,
  };
}

export async function reportsView(auth: AuthContext, qs: Record<string, any>): Promise<ViewResult> {
  const { page, pageSize, offset } = pageOf(qs);
  const total = await query<{ c: number }>(`select count(*)::int as c from report_snapshot where org_id=$1`, [auth.orgId]);
  const rows = await query<any>(
    `select r.id, r.period_type, r.period_start, r.period_end, r.created_at, r.metrics, u.name as generator
     from report_snapshot r left join app_user u on u.id=r.generated_by
     where r.org_id=$1 order by r.created_at desc limit $2 offset $3`,
    [auth.orgId, pageSize, offset],
  );
  return {
    view: 'reports',
    columns: [
      { key: 'periodType', label: '周期' },
      { key: 'periodStart', label: '开始' },
      { key: 'periodEnd', label: '结束' },
      { key: 'leads', label: '线索' },
      { key: 'trials', label: '试听' },
      { key: 'conversions', label: '签约' },
      { key: 'revenue', label: '首期金额' },
      { key: 'generator', label: '生成人' },
    ],
    rows: rows.map((r) => ({
      id: String(r.id),
      periodType: r.period_type,
      periodStart: r.period_start,
      periodEnd: r.period_end,
      leads: r.metrics?.leads ?? 0,
      trials: r.metrics?.trials ?? 0,
      conversions: r.metrics?.conversions ?? 0,
      revenue: Number(r.metrics?.revenue ?? 0),
      generator: r.generator ?? '—',
      createdAt: r.created_at,
    })),
    total: total[0]?.c ?? 0,
    page,
    pageSize,
  };
}

export async function attendanceView(auth: AuthContext, qs: Record<string, any>): Promise<ViewResult> {
  const { page, pageSize, offset } = pageOf(qs);
  const p = new Params();
  const where = [`a.org_id = ${p.add(auth.orgId)}`];
  if (auth.scope === 'campus') where.push(`a.campus_id = any(${p.add(`{${auth.campusIds.join(',')}}`)}::uuid[])`);
  if (auth.scope === 'class') where.push(`cg.teacher_id = ${p.add(auth.userId)}`);
  if (auth.scope === 'own') {
    const me = p.add(auth.userId);
    where.push(`(a.created_by = ${me} or a.teacher_id = ${me})`);
  }
  if (auth.scope === 'self') where.push(`s.parent_user_id = ${p.add(auth.userId)}`);
  if (qs.status) where.push(`a.status = ${p.add(qs.status)}`);
  if (qs.studentId) where.push(`a.student_id = ${p.add(qs.studentId)}`);
  const clause = where.join(' and ');
  const total = await query<{ c: number }>(
    `select count(*)::int as c from class_attendance a join student s on s.id=a.student_id
     join class_group cg on cg.id=a.class_group_id where ${clause}`,
    p.values,
  );
  const p2 = new Params();
  const where2: string[] = [`a.org_id = ${p2.add(auth.orgId)}`];
  if (auth.scope === 'campus') where2.push(`a.campus_id = any(${p2.add(`{${auth.campusIds.join(',')}}`)}::uuid[])`);
  if (auth.scope === 'class') where2.push(`cg.teacher_id = ${p2.add(auth.userId)}`);
  if (auth.scope === 'own') {
    const me = p2.add(auth.userId);
    where2.push(`(a.created_by = ${me} or a.teacher_id = ${me})`);
  }
  if (auth.scope === 'self') where2.push(`s.parent_user_id = ${p2.add(auth.userId)}`);
  if (qs.status) where2.push(`a.status = ${p2.add(qs.status)}`);
  if (qs.studentId) where2.push(`a.student_id = ${p2.add(qs.studentId)}`);
  const rows = await query<any>(
    `select a.id, to_char(a.class_date,'YYYY-MM-DD') as class_date, a.status, a.lesson_units, a.note, s.name as student_name,
            cg.name as class_name, co.name as course_name, te.name as teacher_name
     from class_attendance a join student s on s.id=a.student_id
     join class_group cg on cg.id=a.class_group_id join course co on co.id=cg.course_id
     left join app_user te on te.id=a.teacher_id
     where ${where2.join(' and ')} order by a.class_date desc, s.name
     limit ${p2.add(pageSize)} offset ${p2.add(offset)}`,
    p2.values,
  );
  const label: Record<string, string> = { present: '到场', leave: '请假', absent: '缺席' };
  return {
    view: 'attendance',
    columns: [
      { key: 'classDate', label: '日期' },
      { key: 'studentName', label: '学员' },
      { key: 'className', label: '班级' },
      { key: 'statusLabel', label: '状态' },
      { key: 'lessonUnits', label: '扣课时' },
      { key: 'teacherName', label: '老师' },
      { key: 'note', label: '备注' },
    ],
    rows: rows.map((r) => ({
      id: r.id,
      classDate: r.class_date,
      studentName: r.student_name,
      className: r.class_name,
      courseName: r.course_name,
      statusLabel: label[r.status] ?? r.status,
      lessonUnits: Number(r.lesson_units),
      teacherName: r.teacher_name ?? '—',
      note: r.note ?? '',
      _rowText: `看下${r.student_name}的剩余课时`,
    })),
    total: total[0]?.c ?? 0,
    page,
    pageSize,
  };
}

export async function lessonsView(auth: AuthContext, qs: Record<string, any>): Promise<ViewResult> {
  const { page, pageSize, offset } = pageOf(qs);
  const p = new Params();
  const where = [scopeFragment('student', 's', auth, p)];
  if (qs.keyword) where.push(`s.name ilike ${p.add(`%${qs.keyword}%`)}`);
  const clause = where.join(' and ');
  const total = await query<{ c: number }>(
    `select count(*)::int as c from student_course sc join student s on s.id=sc.student_id where ${clause}`,
    p.values,
  );
  const p2 = new Params();
  const where2 = [scopeFragment('student', 's', auth, p2)];
  if (qs.keyword) where2.push(`s.name ilike ${p2.add(`%${qs.keyword}%`)}`);
  const rows = await query<any>(
    `select sc.id, sc.total_lessons, sc.used_lessons, sc.remaining_lessons,
            to_char(sc.expires_at,'YYYY-MM-DD') as expires_at, sc.status,
            s.name as student_name, co.name as course_name, cg.name as class_name
     from student_course sc join student s on s.id=sc.student_id
     join course co on co.id=sc.course_id left join class_group cg on cg.id=sc.class_group_id
     where ${where2.join(' and ')} order by s.name, co.name
     limit ${p2.add(pageSize)} offset ${p2.add(offset)}`,
    p2.values,
  );
  return {
    view: 'lessons',
    columns: [
      { key: 'studentName', label: '学员' },
      { key: 'courseName', label: '课程' },
      { key: 'className', label: '班级' },
      { key: 'totalLessons', label: '总课时' },
      { key: 'usedLessons', label: '已用' },
      { key: 'remainingLessons', label: '剩余' },
      { key: 'expiresAt', label: '到期' },
      { key: 'statusLabel', label: '状态' },
    ],
    rows: rows.map((r) => ({
      id: r.id,
      studentName: r.student_name,
      courseName: r.course_name,
      className: r.class_name ?? '未分班',
      totalLessons: r.total_lessons,
      usedLessons: r.used_lessons,
      remainingLessons: r.remaining_lessons,
      expiresAt: r.expires_at,
      statusLabel: r.status === 'active' ? '正常' : r.status === 'exhausted' ? '已用完' : r.status === 'expired' ? '已过期' : '已退费',
      _rowText: `查一下${r.student_name}剩余课时`,
    })),
    total: total[0]?.c ?? 0,
    page,
    pageSize,
  };
}

export async function financeBillsView(auth: AuthContext, qs: Record<string, any>): Promise<ViewResult> {
  const { page, pageSize, offset } = pageOf(qs);
  const p = new Params();
  const where = [scopeFragment('student', 's', auth, p)];
  if (qs.status) where.push(`b.status = ${p.add(qs.status)}`);
  if (qs.studentId) where.push(`b.student_id = ${p.add(qs.studentId)}`);
  const clause = where.join(' and ');
  const total = await query<{ c: number }>(
    `select count(*)::int as c from finance_bill b join student s on s.id=b.student_id where ${clause}`,
    p.values,
  );
  const p2 = new Params();
  const where2 = [scopeFragment('student', 's', auth, p2)];
  if (qs.status) where2.push(`b.status = ${p2.add(qs.status)}`);
  if (qs.studentId) where2.push(`b.student_id = ${p2.add(qs.studentId)}`);
  const rows = await query<any>(
    `select b.id, b.title, b.amount_due, b.amount_paid, b.status,
            to_char(b.due_date,'YYYY-MM-DD') as due_date, s.name as student_name
     from finance_bill b join student s on s.id=b.student_id
     where ${where2.join(' and ')} order by b.due_date asc nulls last
     limit ${p2.add(pageSize)} offset ${p2.add(offset)}`,
    p2.values,
  );
  return {
    view: 'finance_bills',
    columns: [
      { key: 'studentName', label: '学员' },
      { key: 'title', label: '账单' },
      { key: 'amountDue', label: '应收' },
      { key: 'amountPaid', label: '实收' },
      { key: 'outstanding', label: '欠费' },
      { key: 'statusLabel', label: '状态' },
      { key: 'dueDate', label: '应收日期' },
    ],
    rows: rows.map((r) => ({
      id: r.id,
      studentName: r.student_name,
      title: r.title,
      amountDue: Number(r.amount_due),
      amountPaid: Number(r.amount_paid),
      outstanding: Math.max(0, Number(r.amount_due) - Number(r.amount_paid)),
      statusLabel: r.status === 'paid' ? '已结清' : r.status === 'partial' ? '部分收款' : r.status === 'refunded' ? '已退费' : '未收',
      dueDate: r.due_date,
      _rowText: `收到${r.student_name}学费${Math.max(0, Number(r.amount_due) - Number(r.amount_paid))}元`,
    })),
    total: total[0]?.c ?? 0,
    page,
    pageSize,
  };
}

export async function paymentsView(auth: AuthContext, qs: Record<string, any>): Promise<ViewResult> {
  const { page, pageSize, offset } = pageOf(qs);
  const p = new Params();
  const where = [scopeFragment('student', 's', auth, p)];
  if (qs.studentId) where.push(`p.student_id = ${p.add(qs.studentId)}`);
  const clause = where.join(' and ');
  const total = await query<{ c: number }>(
    `select count(*)::int as c from payment p join student s on s.id=p.student_id where ${clause}`,
    p.values,
  );
  const p2 = new Params();
  const where2 = [scopeFragment('student', 's', auth, p2)];
  if (qs.studentId) where2.push(`p.student_id = ${p2.add(qs.studentId)}`);
  const rows = await query<any>(
    `select p.id, p.direction, p.amount, p.method, p.paid_at, p.note, s.name as student_name,
            b.title as bill_title
     from payment p join student s on s.id=p.student_id left join finance_bill b on b.id=p.bill_id
     where ${where2.join(' and ')} order by p.paid_at desc
     limit ${p2.add(pageSize)} offset ${p2.add(offset)}`,
    p2.values,
  );
  const method: Record<string, string> = { cash: '现金', wechat: '微信', alipay: '支付宝', bank: '银行', other: '其他' };
  return {
    view: 'payments',
    columns: [
      { key: 'paidAt', label: '时间' },
      { key: 'studentName', label: '学员' },
      { key: 'directionLabel', label: '方向' },
      { key: 'amount', label: '金额' },
      { key: 'methodLabel', label: '方式' },
      { key: 'billTitle', label: '账单' },
      { key: 'note', label: '备注' },
    ],
    rows: rows.map((r) => ({
      id: r.id,
      paidAt: r.paid_at,
      studentName: r.student_name,
      directionLabel: r.direction === 'refund' ? '退费' : '收款',
      amount: Number(r.amount),
      methodLabel: method[r.method] ?? r.method,
      billTitle: r.bill_title ?? '—',
      note: r.note ?? '',
    })),
    total: total[0]?.c ?? 0,
    page,
    pageSize,
  };
}

export async function contractsView(auth: AuthContext, qs: Record<string, any>): Promise<ViewResult> {
  const { page, pageSize, offset } = pageOf(qs);
  const p = new Params();
  const where = [scopeFragment('student', 's', auth, p)];
  if (qs.status) where.push(`c.status = ${p.add(qs.status)}`);
  const clause = where.join(' and ');
  const total = await query<{ c: number }>(
    `select count(*)::int as c from student_contract c join student s on s.id=c.student_id where ${clause}`,
    p.values,
  );
  const p2 = new Params();
  const where2 = [scopeFragment('student', 's', auth, p2)];
  if (qs.status) where2.push(`c.status = ${p2.add(qs.status)}`);
  const rows = await query<any>(
    `select c.id, c.title, c.total_amount, c.total_lessons,
            to_char(c.start_date,'YYYY-MM-DD') as start_date, to_char(c.end_date,'YYYY-MM-DD') as end_date,
            c.status, c.signed_at, c.signed_by, s.name as student_name
     from student_contract c join student s on s.id=c.student_id
     where ${where2.join(' and ')} order by c.end_date asc
     limit ${p2.add(pageSize)} offset ${p2.add(offset)}`,
    p2.values,
  );
  return {
    view: 'contracts',
    columns: [
      { key: 'studentName', label: '学员' },
      { key: 'title', label: '合同' },
      { key: 'totalAmount', label: '金额' },
      { key: 'totalLessons', label: '课时' },
      { key: 'period', label: '期限' },
      { key: 'statusLabel', label: '状态' },
      { key: 'signedBy', label: '签署人' },
    ],
    rows: rows.map((r) => ({
      id: r.id,
      studentName: r.student_name,
      title: r.title,
      totalAmount: Number(r.total_amount),
      totalLessons: r.total_lessons,
      period: `${r.start_date} ~ ${r.end_date}`,
      statusLabel: r.status === 'signed' ? '已签署' : r.status === 'draft' ? '草稿' : r.status === 'expired' ? '已到期' : '已终止',
      signedBy: r.signed_by ?? '—',
      endDate: r.end_date,
      _rowText: `查一下${r.student_name}的合同`,
    })),
    total: total[0]?.c ?? 0,
    page,
    pageSize,
  };
}

export const VIEW_PERMISSIONS: Record<string, string | null> = {
  leads: 'lead:read',
  trials: 'trial:read',
  students: 'student:read',
  tasks: 'task:read',
  audit: 'audit:read',
  courses: 'course:read',
  schedules: 'schedule:read',
  comments: 'comment:read',
  members: 'member:read',
  notifications: null,
  reports: 'report:read',
  attendance: 'attendance:read',
  lessons: 'lesson:read',
  finance_bills: 'finance:read',
  payments: 'finance:read',
  contracts: 'contract:read',
};

export async function loadView(auth: AuthContext, name: string, qs: Record<string, any>): Promise<ViewResult> {
  if (name === 'permissions') return permissionsView(auth);
  if (!(name in VIEW_PERMISSIONS)) throw new ForbiddenError('PERM_DENIED', '未知视图');
  const needed = VIEW_PERMISSIONS[name];
  if (needed && !auth.permissions.has(needed)) {
    throw new ForbiddenError('PERM_DENIED', `缺少权限 ${needed}`, { permission: needed });
  }
  if (name === 'leads') return leadsView(auth, qs);
  if (name === 'trials') return trialsView(auth, qs);
  if (name === 'students') return studentsView(auth, qs);
  if (name === 'tasks') return tasksView(auth, qs);
  if (name === 'audit') return auditView(auth, qs);
  if (name === 'courses') return coursesView(auth, qs);
  if (name === 'schedules') return schedulesView(auth, qs);
  if (name === 'comments') return commentsView(auth, qs);
  if (name === 'members') return membersView(auth, qs);
  if (name === 'notifications') return notificationsView(auth, qs);
  if (name === 'reports') return reportsView(auth, qs);
  if (name === 'attendance') return attendanceView(auth, qs);
  if (name === 'lessons') return lessonsView(auth, qs);
  if (name === 'finance_bills') return financeBillsView(auth, qs);
  if (name === 'payments') return paymentsView(auth, qs);
  if (name === 'contracts') return contractsView(auth, qs);
  return auditView(auth, qs);
}
