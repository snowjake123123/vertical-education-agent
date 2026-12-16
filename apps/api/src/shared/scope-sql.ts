import type { AuthContext } from './permissions';

export class Params {
  values: unknown[] = [];
  add(value: unknown): string {
    this.values.push(value);
    return `$${this.values.length}`;
  }
}

export type ScopeResource = 'lead' | 'trial' | 'student' | 'task';

/**
 * 数据作用域 SQL 的唯一出口。
 * 调用方无法覆盖：所有 Repository 必须使用该片段。
 */
export function scopeFragment(resource: ScopeResource, alias: string, auth: AuthContext, p: Params): string {
  const a = alias;
  // 不支持的作用域组合直接返回 false，避免产生未使用的占位参数
  if ((auth.scope === 'class' || auth.scope === 'self') && resource === 'lead') return 'false';
  if (auth.scope === 'self' && resource === 'task') return 'false';

  const org = p.add(auth.orgId);
  switch (auth.scope) {
    case 'org':
      return `${a}.org_id = ${org}`;
    case 'campus': {
      const ids = p.add(`{${auth.campusIds.join(',')}}`);
      return `${a}.org_id = ${org} and ${a}.campus_id = any(${ids}::uuid[])`;
    }
    case 'own': {
      const me = p.add(auth.userId);
      if (resource === 'lead') return `${a}.org_id = ${org} and ${a}.owner_user_id = ${me}`;
      if (resource === 'trial') return `${a}.org_id = ${org} and ${a}.consultant_id = ${me}`;
      if (resource === 'student') {
        return `${a}.org_id = ${org} and ${a}.lead_id in (select l2.id from lead l2 where l2.owner_user_id = ${me})`;
      }
      return `${a}.org_id = ${org} and (${a}.assignee_user_id = ${me} or ${a}.creator_user_id = ${me})`;
    }
    case 'class': {
      const me = p.add(auth.userId);
      if (resource === 'trial') return `${a}.org_id = ${org} and ${a}.teacher_id = ${me}`;
      if (resource === 'student') {
        return `${a}.org_id = ${org} and ${a}.class_group_id in (select cg.id from class_group cg where cg.teacher_id = ${me})`;
      }
      return `${a}.org_id = ${org} and (${a}.assignee_user_id = ${me} or ${a}.creator_user_id = ${me})`;
    }
    case 'self': {
      const me = p.add(auth.userId);
      if (resource === 'student') return `${a}.org_id = ${org} and ${a}.parent_user_id = ${me}`;
      return `${a}.org_id = ${org} and (${a}.lead_id in (select s.lead_id from student s where s.parent_user_id = ${me} and s.lead_id is not null) or ${a}.parent_phone in (select s.parent_phone from student s where s.parent_user_id = ${me} and s.parent_phone is not null))`;
    }
  }
}

/** 报表等聚合资源：只区分机构与校区（报表仅管理员/校长可用） */
export function orgCampusScope(alias: string, auth: AuthContext, p: Params): string {
  const org = p.add(auth.orgId);
  const base = `${alias}.org_id = ${org}`;
  if (auth.scope === 'campus') {
    const ids = p.add(`{${auth.campusIds.join(',')}}`);
    return `${base} and ${alias}.campus_id = any(${ids}::uuid[])`;
  }
  return base;
}
