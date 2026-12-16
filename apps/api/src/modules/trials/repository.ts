import type { Queryable } from '../../db/client';
import type { AuthContext } from '../../shared/permissions';
import { Params, scopeFragment } from '../../shared/scope-sql';

export interface TrialRow {
  id: string;
  lead_id: string | null;
  student_name: string;
  parent_name: string | null;
  parent_phone: string | null;
  course_id: string | null;
  course_name: string | null;
  teacher_id: string | null;
  teacher_name: string | null;
  consultant_id: string | null;
  consultant_name: string | null;
  campus_id: string;
  campus_name: string | null;
  scheduled_at: string;
  duration_min: number;
  status: string;
  result_note: string | null;
  invite_token: string | null;
  invite_sent_at: string | null;
}

const SELECT = `
  select t.id, t.lead_id, t.student_name, t.parent_name, t.parent_phone,
         t.course_id, co.name as course_name, t.teacher_id, te.name as teacher_name,
         t.consultant_id, cu.name as consultant_name, t.campus_id, ca.name as campus_name,
         t.scheduled_at, t.duration_min, t.status, t.result_note, t.invite_token, t.invite_sent_at
  from trial t
  left join course co on co.id = t.course_id
  left join app_user te on te.id = t.teacher_id
  left join app_user cu on cu.id = t.consultant_id
  left join campus ca on ca.id = t.campus_id`;

export interface TrialFilters {
  dateFrom?: string;
  dateTo?: string;
  status?: string;
  mineOnly?: boolean;
  studentName?: string;
  leadId?: string;
  limit?: number;
}

export async function listTrials(
  q: Queryable,
  auth: AuthContext,
  f: TrialFilters = {},
): Promise<{ items: TrialRow[]; total: number }> {
  const p = new Params();
  const where = [scopeFragment('trial', 't', auth, p)];
  if (f.dateFrom) where.push(`t.scheduled_at >= ${p.add(f.dateFrom)}`);
  if (f.dateTo) where.push(`t.scheduled_at <= ${p.add(f.dateTo)}`);
  if (f.status) where.push(`t.status = ${p.add(f.status)}`);
  if (f.studentName) where.push(`t.student_name ilike ${p.add(`%${f.studentName}%`)}`);
  if (f.leadId) where.push(`t.lead_id = ${p.add(f.leadId)}`);
  if (f.mineOnly) {
    const meField = auth.roleKey === 'teacher' ? 'teacher_id' : 'consultant_id';
    where.push(`t.${meField} = ${p.add(auth.userId)}`);
  }
  const limit = Math.min(f.limit ?? 20, 50);
  const clause = where.join(' and ');
  const total = await q.query<{ c: number }>(`select count(*)::int as c from trial t where ${clause}`, p.values);
  const p2 = new Params();
  const where2 = [scopeFragment('trial', 't', auth, p2)];
  if (f.dateFrom) where2.push(`t.scheduled_at >= ${p2.add(f.dateFrom)}`);
  if (f.dateTo) where2.push(`t.scheduled_at <= ${p2.add(f.dateTo)}`);
  if (f.status) where2.push(`t.status = ${p2.add(f.status)}`);
  if (f.studentName) where2.push(`t.student_name ilike ${p2.add(`%${f.studentName}%`)}`);
  if (f.leadId) where2.push(`t.lead_id = ${p2.add(f.leadId)}`);
  if (f.mineOnly) {
    const meField = auth.roleKey === 'teacher' ? 'teacher_id' : 'consultant_id';
    where2.push(`t.${meField} = ${p2.add(auth.userId)}`);
  }
  const rows = await q.query<TrialRow>(
    `${SELECT} where ${where2.join(' and ')} order by t.scheduled_at asc limit ${p2.add(limit)}`,
    p2.values,
  );
  return { items: rows, total: total[0]?.c ?? 0 };
}

export async function getTrial(q: Queryable, auth: AuthContext, id: string): Promise<TrialRow | null> {
  const p = new Params();
  const scope = scopeFragment('trial', 't', auth, p);
  const rows = await q.query<TrialRow>(`${SELECT} where ${scope} and t.id = ${p.add(id)}`, p.values);
  return rows[0] ?? null;
}

export async function findTrialsByName(q: Queryable, auth: AuthContext, name: string, limit = 5) {
  const p = new Params();
  const scope = scopeFragment('trial', 't', auth, p);
  return q.query<TrialRow>(
    `${SELECT} where ${scope} and t.student_name ilike ${p.add(`%${name}%`)} order by t.scheduled_at desc limit ${p.add(limit)}`,
    p.values,
  );
}

export async function listScopedTrials(q: Queryable, auth: AuthContext, limit = 300) {
  const p = new Params();
  const scope = scopeFragment('trial', 't', auth, p);
  return q.query<TrialRow>(`${SELECT} where ${scope} order by t.scheduled_at desc limit ${p.add(limit)}`, p.values);
}

export async function findDuplicateTrial(
  q: Queryable,
  orgId: string,
  leadId: string,
  courseId: string,
  dateStart: string,
  dateEnd: string,
) {
  return q.query<{ id: string; scheduled_at: string }>(
    `select id, scheduled_at from trial
     where org_id = $1 and lead_id = $2 and course_id = $3 and status = 'booked'
       and scheduled_at >= $4 and scheduled_at <= $5 limit 1`,
    [orgId, leadId, courseId, dateStart, dateEnd],
  );
}

export async function createTrial(
  tx: Queryable,
  auth: AuthContext,
  input: {
    leadId: string | null;
    studentName: string;
    parentName?: string | null;
    parentPhone: string;
    courseId: string;
    teacherId?: string | null;
    consultantId?: string | null;
    scheduledAt: string;
    durationMin?: number;
    campusId: string;
    inviteToken?: string | null;
  },
): Promise<TrialRow> {
  const rows = await tx.query<{ id: string }>(
    `insert into trial (org_id, campus_id, lead_id, student_name, parent_name, parent_phone,
                        course_id, teacher_id, consultant_id, scheduled_at, duration_min, status,
                        invite_token, created_by)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'booked',$12, $13)
     returning id`,
    [
      auth.orgId,
      input.campusId,
      input.leadId,
      input.studentName,
      input.parentName ?? null,
      input.parentPhone,
      input.courseId,
      input.teacherId ?? null,
      input.consultantId ?? auth.userId,
      input.scheduledAt,
      input.durationMin ?? 60,
      input.inviteToken ?? null,
      auth.userId,
    ],
  );
  const p = new Params();
  const scope = scopeFragment('trial', 't', auth, p);
  const full = await tx.query<TrialRow>(`${SELECT} where ${scope} and t.id = ${p.add(rows[0].id)}`, p.values);
  return full[0];
}

export async function recordTrialResult(
  tx: Queryable,
  auth: AuthContext,
  id: string,
  status: string,
  resultNote?: string | null,
): Promise<{ before: TrialRow; after: TrialRow } | null> {
  const before = await getTrial(tx, auth, id);
  if (!before) return null;
  await tx.query(`update trial set status = $1, result_note = $2 where id = $3 and org_id = $4`, [
    status,
    resultNote ?? before.result_note,
    id,
    auth.orgId,
  ]);
  const after = await getTrial(tx, auth, id);
  return after ? { before, after } : null;
}

export async function setInviteToken(tx: Queryable, auth: AuthContext, id: string, token: string) {
  await tx.query(`update trial set invite_token = $1, invite_sent_at = now() where id = $2 and org_id = $3`, [
    token,
    id,
    auth.orgId,
  ]);
}
