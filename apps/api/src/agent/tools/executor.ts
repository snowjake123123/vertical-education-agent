import type { Card } from '@va/shared';
import type { Tx } from '../../db/client';
import { query, withTx } from '../../db/client';
import { AppError, ForbiddenError, ToolError } from '../../shared/errors';
import type { AuthContext } from '../../shared/permissions';
import { sanitizeDeep } from '../../shared/text';
import { assertAllowed } from './guards';
import { getTool } from './registry';
import type { ToolDefinition, ToolOutcome } from './types';
import { confirmCard } from '../cards/builders';
import { emitToolEvent } from '../../modules/push/webhook';

export interface ToolCall {
  name: string;
  arguments: Record<string, unknown>;
}

export interface ExecOpts {
  call: ToolCall;
  auth: AuthContext;
  sessionId: string;
  requestId: string;
  clientMsgId: string;
  idempotencyKey: string;
  ip?: string | null;
  userAgent?: string | null;
  mode?: string;
  confirmed?: boolean;
}

export type ExecuteResult =
  | { kind: 'done'; outcome: ToolOutcome }
  | { kind: 'pending'; outcome: ToolOutcome; actionId: string; expiresAt: string };

function withMeta(outcome: ToolOutcome, requestId: string, mode?: string): ToolOutcome {
  const cards: Card[] = outcome.cards.map((c) => ({
    ...c,
    meta: { ...(c.meta ?? { tables: outcome.tables, audited: true }), requestId, mode, audited: true },
  }));
  return { ...outcome, cards };
}

export async function writeAudit(
  tx: Tx,
  opts: {
    auth: AuthContext;
    sessionId: string;
    requestId: string;
    action: string;
    resourceType: string;
    resourceId?: string | null;
    decision: 'allow' | 'deny';
    reason: string;
    before?: Record<string, unknown> | null;
    after?: Record<string, unknown> | null;
    ip?: string | null;
    userAgent?: string | null;
  },
): Promise<string> {
  const rows = await tx.query<{ id: string }>(
    `insert into audit_log (org_id, actor_user_id, actor_role, session_id, request_id, action,
       resource_type, resource_id, decision, reason, before, after, ip, user_agent)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) returning id`,
    [
      opts.auth.orgId,
      opts.auth.userId,
      opts.auth.roleKey,
      opts.sessionId,
      opts.requestId,
      opts.action,
      opts.resourceType,
      opts.resourceId ?? null,
      opts.decision,
      opts.reason,
      opts.before ? JSON.stringify(sanitizeDeep(opts.before)) : null,
      opts.after ? JSON.stringify(sanitizeDeep(opts.after)) : null,
      opts.ip ?? null,
      opts.userAgent ?? null,
    ],
  );
  return String(rows[0].id);
}

/** 越权/失败审计独立提交（业务事务回滚也要留痕） */
export async function writeDenyAudit(opts: {
  auth: AuthContext;
  sessionId: string;
  requestId: string;
  action: string;
  resourceType: string;
  reason: string;
  ip?: string | null;
  userAgent?: string | null;
}) {
  await withTx((tx) =>
    writeAudit(tx, {
      auth: opts.auth,
      sessionId: opts.sessionId,
      requestId: opts.requestId,
      action: opts.action,
      resourceType: opts.resourceType,
      decision: 'deny',
      reason: opts.reason,
      after: null,
      ip: opts.ip,
      userAgent: opts.userAgent,
    }),
  );
}

export async function runToolInTx(tx: Tx, opts: ExecOpts, def: ToolDefinition): Promise<ToolOutcome> {
  const parsed = def.input.safeParse(opts.call.arguments);
  if (!parsed.success) {
    throw new ToolError('VALIDATION_FAILED', '工具参数不合法', {
      issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
  }
  const args = parsed.data as Record<string, unknown>;

  const existing = await tx.query<{ result_summary: any }>(
    `select result_summary from agent_tool_call where idempotency_key = $1 and status = 'ok' limit 1`,
    [opts.idempotencyKey],
  );
  if (existing[0]) {
    const saved = existing[0].result_summary as { outcome?: ToolOutcome };
    if (saved?.outcome) return saved.outcome;
  }

  const raw = await def.handler(
    { tx, auth: opts.auth, sessionId: opts.sessionId, requestId: opts.requestId },
    args,
  );
  let outcome = withMeta(raw, opts.requestId, opts.mode);

  const auditId = await writeAudit(tx, {
    auth: opts.auth,
    sessionId: opts.sessionId,
    requestId: opts.requestId,
    action: def.name,
    resourceType: def.resource,
    resourceId: outcome.resourceId ?? null,
    decision: 'allow',
    reason: `scope=${opts.auth.scope}`,
    before: outcome.before ?? null,
    after: outcome.after ?? null,
    ip: opts.ip,
    userAgent: opts.userAgent,
  });

  await tx.query(
    `insert into agent_tool_call (org_id, session_id, user_id, tool_name, args, status, result_summary, latency_ms, idempotency_key)
     values ($1,$2,$3,$4,$5,'ok',$6,$7,$8)
     on conflict (idempotency_key) where idempotency_key is not null do nothing`,
    [
      opts.auth.orgId,
      opts.sessionId,
      opts.auth.userId,
      def.name,
      JSON.stringify(args),
      JSON.stringify({ outcome }),
      0,
      opts.idempotencyKey,
    ],
  );

  outcome = {
    ...outcome,
    cards: outcome.cards.map((c) => ({
      ...c,
      meta: { ...(c.meta ?? { tables: outcome.tables, audited: true }), auditId },
    })),
  };
  return outcome;
}

async function recordFailure(opts: ExecOpts, def: ToolDefinition, err: unknown) {
  const permissionDenied =
    err instanceof ForbiddenError ||
    (err instanceof ToolError && (err.code === 'PERM_DENIED' || err.code === 'SCOPE_DENIED'));
  const message = err instanceof Error ? err.message : 'unknown error';
  try {
    if (permissionDenied) {
      await writeDenyAudit({
        auth: opts.auth,
        sessionId: opts.sessionId,
        requestId: opts.requestId,
        action: def.name,
        resourceType: def.resource,
        reason: message,
        ip: opts.ip,
        userAgent: opts.userAgent,
      });
    }
    await query(
      `insert into agent_tool_call (org_id, session_id, user_id, tool_name, args, status, error_code, result_summary, idempotency_key)
       values ($1,$2,$3,$4,$5,$6,$7,'{}'::jsonb,$8)
       on conflict (idempotency_key) where idempotency_key is not null do nothing`,
      [
        opts.auth.orgId,
        opts.sessionId,
        opts.auth.userId,
        def.name,
        JSON.stringify(opts.call.arguments),
        permissionDenied ? 'denied' : 'error',
        permissionDenied ? 'PERM_DENIED' : 'INTERNAL',
        `${opts.idempotencyKey}:err:${Date.now()}`,
      ],
    );
  } catch {
    // 审计失败不覆盖原始错误
  }
}

async function createPending(input: {
  auth: AuthContext;
  sessionId: string;
  toolName: string;
  args: Record<string, unknown>;
  summary: string;
  impact: string;
  idempotencyKey: string;
}): Promise<{ id: string; expiresAt: string }> {
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
  const rows = await query<{ id: string; expires_at: string }>(
    `insert into agent_pending_action (org_id, session_id, user_id, tool_name, args, summary, risk_level, status, idempotency_key, expires_at)
     values ($1,$2,$3,$4,$5,$6,'high','pending',$7,$8)
     on conflict (idempotency_key) do nothing
     returning id, expires_at`,
    [
      input.auth.orgId,
      input.sessionId,
      input.auth.userId,
      input.toolName,
      JSON.stringify(input.args),
      input.summary,
      input.idempotencyKey,
      expiresAt,
    ],
  );
  if (rows[0]) return { id: rows[0].id, expiresAt: rows[0].expires_at };
  const existing = await query<{ id: string; expires_at: string }>(
    `select id, expires_at from agent_pending_action where idempotency_key = $1 limit 1`,
    [input.idempotencyKey],
  );
  return { id: existing[0].id, expiresAt: existing[0].expires_at };
}

/** 工具入口：守卫 → 高风险转确认单 → 单事务执行业务写 + 审计 + 工具调用 */
export async function executeTool(opts: ExecOpts): Promise<ExecuteResult> {
  const def = getTool(opts.call.name);
  if (!def) throw new ToolError('VALIDATION_FAILED', `未知工具 ${opts.call.name}`);

  try {
    assertAllowed(opts.auth, def);
    const parsed = def.input.safeParse(opts.call.arguments);
    if (!parsed.success) {
      throw new ToolError('VALIDATION_FAILED', '工具参数不合法', {
        issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
    }
    const args = parsed.data as Record<string, unknown>;

    if (def.risk === 'high' && !opts.confirmed) {
      const prepared = def.prepare
        ? await def.prepare(args, opts.auth)
        : { summary: `执行 ${def.name}`, impact: '该操作会写入业务数据' };
      const pending = await createPending({
        auth: opts.auth,
        sessionId: opts.sessionId,
        toolName: def.name,
        args,
        summary: prepared.summary,
        impact: prepared.impact,
        idempotencyKey: opts.idempotencyKey,
      });
      const card = confirmCard({
        actionId: pending.id,
        summary: prepared.summary,
        impact: prepared.impact,
        expiresAt: pending.expiresAt,
        toolName: def.name,
      });
      card.meta = { tables: [], audited: false, requestId: opts.requestId, mode: opts.mode };
      const outcome: ToolOutcome = {
        text: `这是高风险操作，请确认：${prepared.summary}。确认单 10 分钟内有效。`,
        cards: [card],
        resourceType: def.resource,
        tables: [],
        after: { pendingActionId: pending.id },
      };
      return {
        kind: 'pending',
        outcome,
        actionId: pending.id,
        expiresAt: pending.expiresAt,
      };
    }

    const outcome = await withTx((tx) => runToolInTx(tx, opts, def));
    await emitToolEvent({
      orgId: opts.auth.orgId,
      toolName: def.name,
      tables: outcome.tables,
      resourceId: outcome.resourceId,
      after: outcome.after ?? null,
    });
    return { kind: 'done', outcome };
  } catch (err) {
    await recordFailure(opts, def, err);
    throw err;
  }
}

export function describeError(err: unknown): { code: string; message: string; retryable: boolean } {
  if (err instanceof AppError) return { code: err.code, message: err.message, retryable: err.status >= 500 };
  if (err instanceof ToolError) return { code: err.code, message: err.message, retryable: false };
  return { code: 'INTERNAL', message: '处理失败，请稍后重试', retryable: true };
}
