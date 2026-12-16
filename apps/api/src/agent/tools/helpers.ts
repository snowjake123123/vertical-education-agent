import { randomBytes, createHash } from 'node:crypto';
import type { Queryable } from '../../db/client';
import type { AuthContext } from '../../shared/permissions';
import { shanghaiParts, isoShanghai, pad2 } from '../../shared/text';
import { Params, scopeFragment } from '../../shared/scope-sql';
import { env } from '../../config/env';

export async function pickCampusId(q: Queryable, auth: AuthContext, preferred?: string | null): Promise<string> {
  if (preferred) return preferred;
  if (auth.campusIds.length) return auth.campusIds[0];
  const rows = await q.query<{ id: string }>(
    `select id from campus where org_id = $1 and status = 'active' order by name limit 1`,
    [auth.orgId],
  );
  if (!rows[0]) throw new Error('机构尚未配置校区');
  return rows[0].id;
}

export async function courseById(q: Queryable, orgId: string, id: string) {
  const rows = await q.query<{ id: string; name: string; price: string; duration_min: number }>(
    `select id, name, price, duration_min from course where org_id = $1 and id = $2 limit 1`,
    [orgId, id],
  );
  return rows[0] ?? null;
}

export async function classById(q: Queryable, orgId: string, id: string) {
  const rows = await q.query<{
    id: string;
    name: string;
    campus_id: string;
    course_id: string;
    course_name: string;
    price: string;
    duration_min: number;
    teacher_id: string | null;
  }>(
    `select cg.id, cg.name, cg.campus_id, cg.course_id, co.name as course_name, co.price,
            co.duration_min, cg.teacher_id
     from class_group cg join course co on co.id = cg.course_id
     where cg.org_id = $1 and cg.id = $2 limit 1`,
    [orgId, id],
  );
  return rows[0] ?? null;
}

export async function campusById(q: Queryable, orgId: string, id: string | null) {
  if (!id) return null;
  const rows = await q.query<{ id: string; name: string }>(
    `select id, name from campus where org_id = $1 and id = $2 limit 1`,
    [orgId, id],
  );
  return rows[0] ?? null;
}

export function makeInviteToken(): string {
  return `inv_${randomBytes(18).toString('hex')}`;
}

export function inviteUrl(token: string): string {
  return `${env.PUBLIC_BASE_URL.replace(/\/$/, '')}/i/${token}`;
}

export function dayRange(dateIso: string): { start: string; end: string } {
  const d = new Date(dateIso);
  const p = shanghaiParts(d);
  return { start: isoShanghai(p.y, p.m, p.d, 0, 0), end: isoShanghai(p.y, p.m, p.d, 23, 59) };
}

export function dateOnly(iso: string): string {
  const p = shanghaiParts(new Date(iso));
  return `${p.y}-${pad2(p.m)}-${pad2(p.d)}`;
}

export function shiftIso(iso: string, minutes: number): string {
  return new Date(new Date(iso).getTime() + minutes * 60000).toISOString();
}

export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`)
    .join(',')}}`;
}

export function idempotencyKey(sessionId: string, clientMsgId: string, tool: string, args: unknown): string {
  return createHash('sha256').update(`${sessionId}:${clientMsgId}:${tool}:${stableStringify(args)}`).digest('hex');
}

export function roundMoney(n: number): number {
  return Math.round(n * 100) / 100;
}

export interface ScopedStudent {
  id: string;
  name: string;
  campus_id: string;
  class_group_id: string | null;
  parent_user_id: string | null;
  parent_name: string | null;
  balance: string;
}

/** 读取当前角色数据范围内的学员，越权返回 null */
export async function scopedStudent(q: Queryable, auth: AuthContext, id: string): Promise<ScopedStudent | null> {
  const p = new Params();
  const scope = scopeFragment('student', 's', auth, p);
  const rows = await q.query<ScopedStudent>(
    `select s.id, s.name, s.campus_id, s.class_group_id, s.parent_user_id, s.parent_name, s.balance
     from student s where ${scope} and s.id = ${p.add(id)} limit 1`,
    p.values,
  );
  return rows[0] ?? null;
}

