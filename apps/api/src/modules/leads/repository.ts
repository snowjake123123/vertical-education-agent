import type { Queryable } from '../../db/client';
import type { AuthContext } from '../../shared/permissions';
import { Params, scopeFragment } from '../../shared/scope-sql';

export interface LeadFilters {
  keyword?: string;
  status?: string;
  intentionLevel?: string;
  owner?: 'mine' | 'open' | 'all';
  campusId?: string;
  limit?: number;
  offset?: number;
  includeLost?: boolean;
}

export interface LeadRow {
  id: string;
  student_name: string;
  parent_name: string | null;
  parent_phone: string | null;
  grade: string | null;
  status: string;
  intention_level: string;
  score: number;
  owner_user_id: string | null;
  owner_name: string | null;
  next_action: string | null;
  next_follow_at: string | null;
  campus_id: string;
  campus_name: string | null;
  tags: string[] | null;
  updated_at: string;
}

const SELECT = `
  select l.id, l.student_name, l.parent_name, l.parent_phone, l.grade, l.status,
         l.intention_level, l.score, l.owner_user_id, u.name as owner_name,
         l.next_action, l.next_follow_at, l.campus_id, c.name as campus_name,
         l.tags, l.updated_at
  from lead l
  left join app_user u on u.id = l.owner_user_id
  left join campus c on c.id = l.campus_id`;

function filterSql(auth: AuthContext, f: LeadFilters, p: Params): string {
  const where = [scopeFragment('lead', 'l', auth, p)];
  if (f.status) where.push(`l.status = ${p.add(f.status)}`);
  else if (!f.includeLost) where.push(`l.status <> 'lost'`);
  if (f.intentionLevel) where.push(`l.intention_level = ${p.add(f.intentionLevel)}`);
  if (f.owner === 'mine') where.push(`l.owner_user_id = ${p.add(auth.userId)}`);
  if (f.owner === 'open') where.push(`l.owner_user_id is null`);
  if (f.campusId) where.push(`l.campus_id = ${p.add(f.campusId)}`);
  if (f.keyword) {
    const kw = p.add(`%${f.keyword}%`);
    where.push(`(l.student_name ilike ${kw} or l.parent_phone ilike ${kw} or l.parent_name ilike ${kw})`);
  }
  return where.join(' and ');
}

export async function searchLeads(
  q: Queryable,
  auth: AuthContext,
  f: LeadFilters = {},
): Promise<{ items: LeadRow[]; total: number }> {
  const limit = Math.min(f.limit ?? 20, 50);
  const p = new Params();
  const where = filterSql(auth, f, p);
  const totalRows = await q.query<{ c: number }>(`select count(*)::int as c from lead l where ${where}`, p.values);
  const lp = new Params();
  const where2 = filterSql(auth, f, lp);
  const rows = await q.query<LeadRow>(
    `${SELECT} where ${where2} order by l.score desc, l.updated_at desc limit ${lp.add(limit)} offset ${lp.add(f.offset ?? 0)}`,
    lp.values,
  );
  return { items: rows, total: totalRows[0]?.c ?? 0 };
}

export async function getLead(
  q: Queryable,
  auth: AuthContext,
  id: string,
): Promise<{
  lead: LeadRow & { remark: string | null; created_at: string };
  profile: {
    ai_summary: string | null;
    intent_score: number | null;
    intent_curve: Array<{ date: string; score: number }>;
    parent_persona: Record<string, unknown>;
    tags: string[];
  } | null;
  followups: Array<{ content: string; channel: string; created_at: string; user_name: string | null }>;
} | null> {
  const p = new Params();
  const scope = scopeFragment('lead', 'l', auth, p);
  const idp = p.add(id);
  const rows = await q.query<LeadRow & { remark: string | null; created_at: string }>(
    `${SELECT} where ${scope} and l.id = ${idp}`,
    p.values,
  );
  const lead = rows[0];
  if (!lead) return null;
  const profiles = await q.query<any>(
    `select p.ai_summary, p.intent_score, p.intent_curve, p.parent_persona, p.tags
     from lead_profile p where p.lead_id = $1 and p.org_id = $2`,
    [id, auth.orgId],
  );
  const followups = await q.query<any>(
    `select f.content, f.channel, f.created_at, u.name as user_name
     from lead_followup f left join app_user u on u.id = f.user_id
     where f.lead_id = $1 and f.org_id = $2 order by f.created_at desc limit 5`,
    [id, auth.orgId],
  );
  return { lead, profile: profiles[0] ?? null, followups };
}

export async function findLeadsByName(q: Queryable, auth: AuthContext, name: string, limit = 5) {
  const p = new Params();
  const scope = scopeFragment('lead', 'l', auth, p);
  return q.query<LeadRow>(
    `${SELECT} where ${scope} and l.student_name ilike ${p.add(`%${name}%`)} order by l.updated_at desc limit ${p.add(limit)}`,
    p.values,
  );
}

export async function listScopedLeads(q: Queryable, auth: AuthContext, limit = 500) {
  const p = new Params();
  const scope = scopeFragment('lead', 'l', auth, p);
  return q.query<LeadRow>(
    `${SELECT} where ${scope} order by l.updated_at desc limit ${p.add(limit)}`,
    p.values,
  );
}

export async function createLead(
  tx: Queryable,
  auth: AuthContext,
  input: {
    studentName: string;
    parentPhone?: string | null;
    parentName?: string | null;
    grade?: string | null;
    childAge?: number | null;
    source?: string;
    remark?: string | null;
    campusId: string;
    ownerUserId?: string | null;
  },
): Promise<LeadRow> {
  const rows = await tx.query<LeadRow>(
    `insert into lead (org_id, campus_id, student_name, parent_name, parent_phone, grade, child_age,
                       source, status, intention_level, score, owner_user_id, next_action, remark, created_by)
     values ($1,$2,$3,$4,$5,$6,$7,$8,'new','medium',30,$9,'首次回访',$10,$11)
     returning id`,
    [
      auth.orgId,
      input.campusId,
      input.studentName,
      input.parentName ?? null,
      input.parentPhone ?? null,
      input.grade ?? null,
      input.childAge ?? null,
      input.source ?? 'other',
      input.ownerUserId ?? auth.userId,
      input.remark ?? null,
      auth.userId,
    ],
  );
  const p = new Params();
  const scope = scopeFragment('lead', 'l', auth, p);
  const full = await tx.query<LeadRow>(`${SELECT} where ${scope} and l.id = ${p.add(rows[0].id)}`, p.values);
  return full[0];
}

export async function updateLead(
  tx: Queryable,
  auth: AuthContext,
  id: string,
  patch: { status?: string; intentionLevel?: string; nextAction?: string; nextFollowAt?: string; remark?: string },
): Promise<{ before: LeadRow; after: LeadRow } | null> {
  const p = new Params();
  const scope = scopeFragment('lead', 'l', auth, p);
  const found = await tx.query<LeadRow>(`${SELECT} where ${scope} and l.id = ${p.add(id)}`, p.values);
  const before = found[0];
  if (!before) return null;
  const sets: string[] = [];
  const params: unknown[] = [];
  const add = (v: unknown) => {
    params.push(v);
    return `$${params.length + 1}`;
  };
  if (patch.status) sets.push(`status = ${add(patch.status)}`);
  if (patch.intentionLevel) sets.push(`intention_level = ${add(patch.intentionLevel)}`);
  if (patch.nextAction !== undefined) sets.push(`next_action = ${add(patch.nextAction)}`);
  if (patch.nextFollowAt) sets.push(`next_follow_at = ${add(patch.nextFollowAt)}`);
  if (patch.remark !== undefined) sets.push(`remark = ${add(patch.remark)}`);
  if (!sets.length) return { before, after: before };
  await tx.query(`update lead set ${sets.join(', ')} where id = $1`, [id, ...params]);
  const p2 = new Params();
  const scope2 = scopeFragment('lead', 'l', auth, p2);
  const rows = await tx.query<LeadRow>(`${SELECT} where ${scope2} and l.id = ${p2.add(id)}`, p2.values);
  return { before, after: rows[0] };
}

export async function assignLeads(
  tx: Queryable,
  auth: AuthContext,
  leadIds: string[],
  assigneeUserId: string,
): Promise<LeadRow[]> {
  const p = new Params();
  const assignee = p.add(assigneeUserId);
  const scope = scopeFragment('lead', 'l', auth, p);
  const ids = p.add(`{${leadIds.join(',')}}`);
  await tx.query(
    `update lead l set owner_user_id = ${assignee} where ${scope} and l.id = any(${ids}::uuid[])`,
    p.values,
  );
  const p2 = new Params();
  const scope2 = scopeFragment('lead', 'l', auth, p2);
  return tx.query<LeadRow>(
    `${SELECT} where ${scope2} and l.id = any(${p2.add(`{${leadIds.join(',')}}`)}::uuid[])`,
    p2.values,
  );
}

export async function findLeadsWithPhone(q: Queryable, auth: AuthContext, phone: string) {
  const p = new Params();
  const scope = scopeFragment('lead', 'l', auth, p);
  return q.query<LeadRow>(`${SELECT} where ${scope} and l.parent_phone = ${p.add(phone)} limit 5`, p.values);
}
