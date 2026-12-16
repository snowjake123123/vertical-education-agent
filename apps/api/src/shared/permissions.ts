import type { RoleKey, Scope } from '@va/shared';

export interface AuthContext {
  userId: string;
  name: string;
  orgId: string;
  roleKey: RoleKey;
  roleName: string;
  scope: Scope;
  campusIds: string[];
  permissions: Set<string>;
}

export const SCOPE_DESC: Record<Scope, string> = {
  org: '全机构数据',
  campus: '所辖校区数据',
  own: '本人负责的数据',
  class: '本人任教班级的数据',
  self: '本人及子女的数据',
};

export function hasPermission(auth: AuthContext, code: string | null): boolean {
  if (!code) return true;
  return auth.permissions.has(code);
}

export function permissionCodes(auth: AuthContext): string[] {
  return [...auth.permissions].sort();
}

/** 角色 × 权限矩阵在 DB 中由 seed 固化；此常量用于登录前的角色顺序 */
export const ROLE_ORDER: RoleKey[] = ['admin', 'principal', 'consultant', 'teacher', 'parent'];
