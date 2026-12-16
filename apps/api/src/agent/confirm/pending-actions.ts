import { AppError, NotFoundError } from '../../shared/errors';
import type { AuthContext } from '../../shared/permissions';
import { withTx } from '../../db/client';
import type { ToolOutcome } from '../tools/types';
import { assertAllowed } from '../tools/guards';
import { getTool } from '../tools/registry';
import { runToolInTx } from '../tools/executor';

interface PendingRow {
  id: string;
  org_id: string;
  session_id: string;
  user_id: string;
  tool_name: string;
  args: Record<string, unknown>;
  summary: string;
  status: string;
  idempotency_key: string;
  expires_at: string;
  result: Record<string, unknown> | null;
}

export interface ConfirmResult {
  status: 'confirmed' | 'cancelled';
  actionId: string;
  result: Record<string, unknown>;
  messageId?: string;
  replay?: boolean;
  outcome?: ToolOutcome;
}

/** 确认：行锁 + 状态校验 + 单事务执行（业务写 + 审计 + 工具调用 + 消息） */
export async function confirmPendingAction(input: {
  auth: AuthContext;
  actionId: string;
  requestId: string;
  ip?: string | null;
  userAgent?: string | null;
}): Promise<ConfirmResult> {
  return withTx(async (tx) => {
    const row = await tx.one<PendingRow>(
      `select * from agent_pending_action where id = $1 and user_id = $2 for update`,
      [input.actionId, input.auth.userId],
    );
    if (!row) throw new NotFoundError('确认单不存在或不属于当前用户');

    if (row.status === 'confirmed' || row.status === 'cancelled') {
      return {
        status: row.status as 'confirmed' | 'cancelled',
        actionId: row.id,
        result: (row.result as Record<string, unknown>) ?? {},
        replay: true,
      };
    }
    if (row.status !== 'pending' || new Date(row.expires_at).getTime() < Date.now()) {
      throw new AppError('ACTION_EXPIRED', '这次确认已过期，请重新发起', 409);
    }

    const def = getTool(row.tool_name);
    if (!def) throw new AppError('INTERNAL', '确认单关联的工具不存在', 500);
    assertAllowed(input.auth, def);

    const outcome = await runToolInTx(
      tx,
      {
        call: { name: row.tool_name, arguments: row.args },
        auth: input.auth,
        sessionId: row.session_id,
        requestId: input.requestId,
        clientMsgId: 'confirm',
        idempotencyKey: `${row.idempotency_key}:confirm`,
        ip: input.ip,
        userAgent: input.userAgent,
        mode: 'confirm',
        confirmed: true,
      },
      def,
    );

    const msg = await tx.query<{ id: string }>(
      `insert into agent_message (org_id, session_id, role, content, cards)
       values ($1,$2,'assistant',$3,$4) returning id`,
      [input.auth.orgId, row.session_id, outcome.text, JSON.stringify(outcome.cards)],
    );
    const result = { ...(outcome.result ?? {}), actionId: row.id };
    await tx.query(
      `update agent_pending_action set status='confirmed', resolved_at=now(), result=$1 where id=$2`,
      [JSON.stringify(result), row.id],
    );
    await tx.query(`update agent_session set last_message_at=now() where id=$1`, [row.session_id]);
    await tx.query(
      `update agent_session set context = jsonb_set(context, '{pendingActionId}', 'null'::jsonb) where id=$1`,
      [row.session_id],
    );

    return { status: 'confirmed', actionId: row.id, result, messageId: msg[0].id, outcome };
  });
}

export async function cancelPendingAction(input: { auth: AuthContext; actionId: string }): Promise<ConfirmResult> {
  return withTx(async (tx) => {
    const row = await tx.one<PendingRow>(
      `select * from agent_pending_action where id = $1 and user_id = $2 for update`,
      [input.actionId, input.auth.userId],
    );
    if (!row) throw new NotFoundError('确认单不存在或不属于当前用户');
    if (row.status === 'confirmed') {
      return {
        status: 'confirmed',
        actionId: row.id,
        result: (row.result as Record<string, unknown>) ?? {},
        replay: true,
      };
    }
    if (row.status === 'pending') {
      await tx.query(`update agent_pending_action set status='cancelled', resolved_at=now() where id=$1`, [row.id]);
    }
    await tx.query(
      `update agent_session set context = jsonb_set(context, '{pendingActionId}', 'null'::jsonb) where id=$1`,
      [row.session_id],
    );
    return { status: 'cancelled', actionId: row.id, result: {} };
  });
}

export async function listPendingForSession(sessionId: string, userId: string) {
  const { query } = await import('../../db/client');
  return query<PendingRow>(
    `select * from agent_pending_action where session_id=$1 and user_id=$2 and status='pending' order by created_at desc limit 1`,
    [sessionId, userId],
  );
}
