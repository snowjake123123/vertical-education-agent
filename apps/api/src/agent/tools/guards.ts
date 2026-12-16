import { ForbiddenError } from '../../shared/errors';
import type { AuthContext } from '../../shared/permissions';
import type { ToolDefinition } from './types';

/** 第 2 道闸：执行前守卫。工具可见性之外的二次校验。 */
export function assertAllowed(auth: AuthContext, def: ToolDefinition): void {
  if (def.permission && !auth.permissions.has(def.permission)) {
    throw new ForbiddenError('PERM_DENIED', `缺少权限 ${def.permission}`, {
      tool: def.name,
      permission: def.permission,
    });
  }
  if (!def.allowedScopes.includes(auth.scope)) {
    throw new ForbiddenError('SCOPE_DENIED', '当前数据范围不允许该操作', {
      tool: def.name,
      scope: auth.scope,
    });
  }
}
