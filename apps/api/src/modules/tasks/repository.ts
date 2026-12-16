import type { Queryable } from '../../db/client';
import type { AuthContext } from '../../shared/permissions';
import { Params, scopeFragment } from '../../shared/scope-sql';

export interface TaskRow {
  id: string;
  title: string;
  description: string | null;
  type: string;
  priority: string;
  status: string;
  assignee_user_id: string;
  assignee_name: string | null;
  creator_user_id: string | null;
  creator_name: string | null;
  due_at: string | null;
  completed_at: string | null;
  result_note: string | null;
  campus_id: string | null;
  overdue: boolean;
}

const SELECT = `
  select t.id, t.title, t.description, t.type, t.priority, t.status,
         t.assignee_user_id, a.name as assignee_name, t.creator_user_id, c.name as creator_name,
         t.due_at, t.completed_at, t.result_note, t.campus_id,
         (t.due_at is not null and t.due_at < now() and t.status in ('pending','in_progress')) as overdue
  from task t
  left join app_user a on a.id = t.assignee_user_id
  left join app_user c on c.id = t.creator_user_id`;

export interface TaskFilters {
  status?: string;
  scope?: 'mine' | 'created' | 'all';
  overdue?: boolean;
  limit?: number;
}

export async function listTasks(q: Queryable, auth: AuthContext, f: TaskFilters = {}): Promise<TaskRow[]> {
  const p = new Params();
  const where = [scopeFragment('task', 't', auth, p)];
  if (f.status) where.push(`t.status = ${p.add(f.status)}`);
  if (f.scope === 'mine') where.push(`t.assignee_user_id = ${p.add(auth.userId)}`);
  if (f.scope === 'created') where.push(`t.creator_user_id = ${p.add(auth.userId)}`);
  if (f.overdue) where.push(`t.due_at < now() and t.status in ('pending','in_progress')`);
  const rows = await q.query<TaskRow>(
    `${SELECT} where ${where.join(' and ')} order by
       case when t.status in ('pending','in_progress') then 0 else 1 end,
       t.due_at asc nulls last, t.created_at desc
     limit ${p.add(Math.min(f.limit ?? 20, 50))}`,
    p.values,
  );
  return rows;
}

export async function getTask(q: Queryable, auth: AuthContext, id: string): Promise<TaskRow | null> {
  const p = new Params();
  const scope = scopeFragment('task', 't', auth, p);
  const rows = await q.query<TaskRow>(`${SELECT} where ${scope} and t.id = ${p.add(id)}`, p.values);
  return rows[0] ?? null;
}

export async function createTask(
  tx: Queryable,
  auth: AuthContext,
  input: {
    title: string;
    assigneeUserId: string;
    description?: string | null;
    dueAt?: string | null;
    priority?: string;
    type?: string;
    campusId?: string | null;
  },
): Promise<TaskRow> {
  const rows = await tx.query<{ id: string }>(
    `insert into task (org_id, campus_id, title, description, type, priority, status,
                       assignee_user_id, creator_user_id, due_at)
     values ($1,$2,$3,$4,$5,$6,'pending',$7,$8,$9)
     returning id`,
    [
      auth.orgId,
      input.campusId ?? null,
      input.title,
      input.description ?? null,
      input.type ?? 'other',
      input.priority ?? 'medium',
      input.assigneeUserId,
      auth.userId,
      input.dueAt ?? null,
    ],
  );
  const p = new Params();
  const scope = scopeFragment('task', 't', auth, p);
  const full = await tx.query<TaskRow>(`${SELECT} where ${scope} and t.id = ${p.add(rows[0].id)}`, p.values);
  return full[0];
}

export async function insertTaskEvent(
  tx: Queryable,
  orgId: string,
  taskId: string,
  actorId: string,
  event: string,
  detail: Record<string, unknown> = {},
) {
  await tx.query(
    `insert into task_event (org_id, task_id, actor_id, event, detail) values ($1,$2,$3,$4,$5)`,
    [orgId, taskId, actorId, event, JSON.stringify(detail)],
  );
}

export async function completeTask(
  tx: Queryable,
  auth: AuthContext,
  id: string,
  resultNote?: string | null,
): Promise<TaskRow | null> {
  const before = await getTask(tx, auth, id);
  if (!before) return null;
  const updated = await tx.query<{ id: string }>(
    `update task set status='done', completed_at=now(), result_note=$1
     where id=$2 and org_id=$3 and assignee_user_id=$4 returning id`,
    [resultNote ?? before.result_note, id, auth.orgId, auth.userId],
  );
  if (!updated.length) return null;
  await insertTaskEvent(tx, auth.orgId, id, auth.userId, 'completed', { note: resultNote ?? null });
  return getTask(tx, auth, id);
}

export async function ensureTaskSession(
  tx: Queryable,
  orgId: string,
  userId: string,
  taskId: string,
  title: string,
): Promise<string> {
  const existing = await tx.query<{ id: string }>(
    `select id from agent_session where org_id=$1 and user_id=$2 and task_id=$3 and kind='task' limit 1`,
    [orgId, userId, taskId],
  );
  if (existing[0]) return existing[0].id;
  const created = await tx.query<{ id: string }>(
    `insert into agent_session (org_id, user_id, task_id, kind, title) values ($1,$2,$3,'task',$4) returning id`,
    [orgId, userId, taskId, title],
  );
  return created[0].id;
}

export async function insertNotification(
  tx: Queryable,
  input: {
    orgId: string;
    userId: string;
    kind: string;
    title: string;
    body?: string;
    payload?: Record<string, unknown>;
    dedupeKey: string;
  },
) {
  await tx.query(
    `insert into notification (org_id, user_id, kind, title, body, payload, dedupe_key)
     values ($1,$2,$3,$4,$5,$6,$7) on conflict (user_id, dedupe_key) do nothing`,
    [
      input.orgId,
      input.userId,
      input.kind,
      input.title,
      input.body ?? '',
      JSON.stringify(input.payload ?? {}),
      input.dedupeKey,
    ],
  );
}

export async function listMyOpenTasks(q: Queryable, auth: AuthContext) {
  return q.query<TaskRow>(
    `${SELECT} where t.org_id=$1 and t.assignee_user_id=$2 and t.status in ('pending','in_progress')
     order by t.due_at asc nulls last limit 20`,
    [auth.orgId, auth.userId],
  );
}
