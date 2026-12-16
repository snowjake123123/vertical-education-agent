import { zodToJsonSchema } from 'zod-to-json-schema';
import type { AuthContext } from '../../shared/permissions';
import { leadTools } from './defs/leads';
import { trialTools } from './defs/trials';
import { studentTools } from './defs/students';
import { taskTools } from './defs/tasks';
import { reportTools } from './defs/reports';
import { memberTools } from './defs/members';
import { courseTools } from './defs/courses';
import { scheduleTools } from './defs/schedules';
import { commentTools } from './defs/comments';
import { attendanceTools } from './defs/attendance';
import { financeTools } from './defs/finance';
import { contractTools } from './defs/contracts';
import { opsTools } from './defs/ops';
import { insightTools } from './defs/insights';
import type { ToolDefinition } from './types';

export const allTools: ToolDefinition[] = [
  ...leadTools,
  ...trialTools,
  ...studentTools,
  ...taskTools,
  ...reportTools,
  ...memberTools,
  ...courseTools,
  ...scheduleTools,
  ...commentTools,
  ...attendanceTools,
  ...financeTools,
  ...contractTools,
  ...opsTools,
  ...insightTools,
];

const registry = new Map(allTools.map((t) => [t.name, t]));

export function getTool(name: string): ToolDefinition | undefined {
  return registry.get(name);
}

export function visibleTools(auth: AuthContext): ToolDefinition[] {
  return allTools.filter(
    (t) => (!t.permission || auth.permissions.has(t.permission)) && t.allowedScopes.includes(auth.scope),
  );
}

function jsonSchema(def: ToolDefinition): Record<string, unknown> {
  const schema = zodToJsonSchema(def.input, { target: 'jsonSchema7', $refStrategy: 'none' }) as Record<string, unknown>;
  delete schema.$schema;
  return schema;
}

export function llmToolSpecs(auth: AuthContext) {
  return visibleTools(auth).map((t) => ({
    type: 'function' as const,
    function: { name: t.name, description: t.description, parameters: jsonSchema(t) },
  }));
}

export function toolCatalogForPrompt(auth: AuthContext): string {
  return visibleTools(auth)
    .filter((t) => t.name !== 'help.commands')
    .map((t) => `${t.name}：${t.description}`)
    .join('\n');
}
