import type { ZodTypeAny } from 'zod';
import type { Card, CardTableMeta, Scope } from '@va/shared';
import type { Tx } from '../../db/client';
import type { AuthContext } from '../../shared/permissions';

export type RiskLevel = 'read' | 'low' | 'high';
export type ResourceType =
  | 'lead'
  | 'trial'
  | 'student'
  | 'task'
  | 'report'
  | 'member'
  | 'course'
  | 'schedule'
  | 'comment'
  | 'attendance'
  | 'lesson'
  | 'makeup'
  | 'finance'
  | 'contract'
  | 'growth'
  | 'academic'
  | 'platform'
  | 'help';

export interface ToolContext {
  tx: Tx;
  auth: AuthContext;
  sessionId: string;
  requestId: string;
}

export interface ToolOutcome {
  text: string;
  cards: Card[];
  resourceType: ResourceType;
  resourceId?: string | null;
  tables: CardTableMeta[];
  after?: Record<string, unknown>;
  before?: Record<string, unknown> | null;
  result?: Record<string, unknown>;
}

export interface PrepareResult {
  summary: string;
  impact: string;
}

export interface ToolDefinition {
  name: string;
  description: string;
  input: ZodTypeAny;
  permission: string | null;
  resource: ResourceType;
  risk: RiskLevel;
  allowedScopes: Scope[];
  handler: (ctx: ToolContext, args: any) => Promise<ToolOutcome>;
  prepare?: (args: any, auth: AuthContext) => Promise<PrepareResult>;
}

export function outcome(
  text: string,
  cards: Card[],
  resourceType: ResourceType,
  tables: CardTableMeta[],
  extra: Partial<ToolOutcome> = {},
): ToolOutcome {
  return { text, cards, resourceType, tables, ...extra };
}

export function t(table: string, rows: number, op: 'read' | 'write' | 'cache_write' = 'read'): CardTableMeta {
  return { table, rows, op };
}
