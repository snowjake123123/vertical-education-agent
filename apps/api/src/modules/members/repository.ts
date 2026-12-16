import type { Queryable } from '../../db/client';

export interface MemberRow {
  id: string;
  name: string;
  phone: string | null;
  role_code: string;
  role_name: string;
  scope: string;
  campus_ids: string[];
}

export async function searchMembers(
  q: Queryable,
  orgId: string,
  f: { keyword?: string; role?: string } = {},
): Promise<MemberRow[]> {
  const params: unknown[] = [orgId];
  let sql = `
    select u.id, u.name, u.phone, r.code as role_code, r.name as role_name, ur.scope, ur.campus_ids
    from app_user u
    join user_role ur on ur.user_id = u.id
    join app_role r on r.id = ur.role_id
    where u.org_id = $1 and u.status = 'active'`;
  if (f.keyword) {
    params.push(`%${f.keyword}%`);
    sql += ` and u.name ilike $${params.length}`;
  }
  if (f.role) {
    params.push(f.role);
    sql += ` and r.code = $${params.length}`;
  }
  sql += ` order by case r.code when 'consultant' then 0 when 'principal' then 1 when 'teacher' then 2 else 3 end, u.name limit 50`;
  return q.query<MemberRow>(sql, params);
}

export async function getMember(q: Queryable, orgId: string, id: string): Promise<MemberRow | null> {
  const rows = await q.query<MemberRow>(
    `select u.id, u.name, u.phone, r.code as role_code, r.name as role_name, ur.scope, ur.campus_ids
     from app_user u join user_role ur on ur.user_id=u.id join app_role r on r.id=ur.role_id
     where u.org_id=$1 and u.id=$2 and u.status='active' limit 1`,
    [orgId, id],
  );
  return rows[0] ?? null;
}

export async function listCampus(q: Queryable, orgId: string) {
  return q.query<{ id: string; name: string }>(
    `select id, name from campus where org_id=$1 and status='active' order by name`,
    [orgId],
  );
}
