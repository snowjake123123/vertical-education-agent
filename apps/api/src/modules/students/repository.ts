import type { Queryable } from '../../db/client';
import type { AuthContext } from '../../shared/permissions';
import { Params, scopeFragment } from '../../shared/scope-sql';

export interface StudentRow {
  id: string;
  name: string;
  gender: string | null;
  parent_name: string | null;
  parent_phone: string | null;
  parent_user_id: string | null;
  lead_id: string | null;
  source_trial_id: string | null;
  class_group_id: string | null;
  class_name: string | null;
  course_name: string | null;
  status: string;
  balance: string;
  enrolled_at: string | null;
  campus_id: string;
  campus_name: string | null;
}

const SELECT = `
  select s.id, s.name, s.gender, s.parent_name, s.parent_phone, s.parent_user_id,
         s.lead_id, s.source_trial_id, s.class_group_id, cg.name as class_name,
         co.name as course_name, s.status, s.balance, s.enrolled_at,
         s.campus_id, ca.name as campus_name
  from student s
  left join class_group cg on cg.id = s.class_group_id
  left join course co on co.id = cg.course_id
  left join campus ca on ca.id = s.campus_id`;

export interface StudentFilters {
  keyword?: string;
  classGroupId?: string;
  status?: string;
  campusId?: string;
  limit?: number;
  offset?: number;
}

function clause(auth: AuthContext, f: StudentFilters, p: Params): string {
  const where = [scopeFragment('student', 's', auth, p)];
  if (f.status) where.push(`s.status = ${p.add(f.status)}`);
  if (f.classGroupId) where.push(`s.class_group_id = ${p.add(f.classGroupId)}`);
  if (f.campusId) where.push(`s.campus_id = ${p.add(f.campusId)}`);
  if (f.keyword) {
    const kw = p.add(`%${f.keyword}%`);
    where.push(`(s.name ilike ${kw} or s.parent_name ilike ${kw} or s.parent_phone ilike ${kw})`);
  }
  return where.join(' and ');
}

export async function listStudents(
  q: Queryable,
  auth: AuthContext,
  f: StudentFilters = {},
): Promise<{ items: StudentRow[]; total: number }> {
  const limit = Math.min(f.limit ?? 20, 50);
  const p = new Params();
  const total = await q.query<{ c: number }>(`select count(*)::int as c from student s where ${clause(auth, f, p)}`, p.values);
  const p2 = new Params();
  const rows = await q.query<StudentRow>(
    `${SELECT} where ${clause(auth, f, p2)} order by s.enrolled_at desc nulls last limit ${p2.add(limit)} offset ${p2.add(f.offset ?? 0)}`,
    p2.values,
  );
  return { items: rows, total: total[0]?.c ?? 0 };
}

export async function listScopedStudents(q: Queryable, auth: AuthContext, limit = 500) {
  const p = new Params();
  const scope = scopeFragment('student', 's', auth, p);
  return q.query<StudentRow>(`${SELECT} where ${scope} order by s.created_at desc limit ${p.add(limit)}`, p.values);
}

export async function findStudentByLead(q: Queryable, auth: AuthContext, leadId: string) {
  const rows = await q.query<StudentRow>(
    `${SELECT} where s.org_id = $1 and s.lead_id = $2 limit 1`,
    [auth.orgId, leadId],
  );
  return rows[0] ?? null;
}

export async function createStudentFromLead(
  tx: Queryable,
  auth: AuthContext,
  input: {
    leadId: string;
    name: string;
    campusId: string;
    parentName?: string | null;
    parentPhone?: string | null;
    parentUserId?: string | null;
    classGroupId?: string | null;
    sourceTrialId?: string | null;
    balance?: number;
  },
): Promise<StudentRow> {
  const rows = await tx.query<{ id: string }>(
    `insert into student (org_id, campus_id, name, parent_name, parent_phone, parent_user_id,
                          lead_id, source_trial_id, class_group_id, status, enrolled_at, balance)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,'active',current_date,$10)
     returning id`,
    [
      auth.orgId,
      input.campusId,
      input.name,
      input.parentName ?? null,
      input.parentPhone ?? null,
      input.parentUserId ?? null,
      input.leadId,
      input.sourceTrialId ?? null,
      input.classGroupId ?? null,
      input.balance ?? 0,
    ],
  );
  const p = new Params();
  const scope = scopeFragment('student', 's', auth, p);
  const full = await tx.query<StudentRow>(`${SELECT} where ${scope} and s.id = ${p.add(rows[0].id)}`, p.values);
  return full[0];
}

export async function findParentUserByPhone(q: Queryable, orgId: string, phone?: string | null) {
  if (!phone) return null;
  const rows = await q.query<{ id: string; name: string }>(
    `select u.id, u.name from app_user u
     join user_role ur on ur.user_id = u.id
     join app_role r on r.id = ur.role_id
     where u.org_id = $1 and u.phone = $2 and r.code = 'parent' limit 1`,
    [orgId, phone],
  );
  return rows[0] ?? null;
}
