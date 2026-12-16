import type { AuthContext } from '../../shared/permissions';
import { query } from '../../db/client';

export interface SessionRow {
  id: string;
  org_id: string;
  user_id: string;
  task_id: string | null;
  kind: string;
  title: string | null;
  status: string;
  context: Record<string, unknown>;
  last_message_at: string;
}

export async function ensureInbox(auth: AuthContext): Promise<SessionRow> {
  const existing = await query<SessionRow>(
    `select * from agent_session where user_id=$1 and kind='inbox' and status <> 'archived' limit 1`,
    [auth.userId],
  );
  if (existing[0]) return existing[0];
  const rows = await query<SessionRow>(
    `insert into agent_session (org_id, user_id, kind, title) values ($1,$2,'inbox','今日待办') returning *`,
    [auth.orgId, auth.userId],
  );
  return rows[0];
}

export async function listSessions(auth: AuthContext) {
  await ensureInbox(auth);
  const rows = await query<SessionRow>(
    `select * from agent_session where user_id=$1 and org_id=$2 and status <> 'archived'
     order by case kind when 'inbox' then 0 else 1 end, last_message_at desc limit 50`,
    [auth.userId, auth.orgId],
  );
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    title: r.title ?? (r.kind === 'inbox' ? '今日待办' : '对话'),
    taskId: r.task_id,
    lastMessageAt: r.last_message_at,
    unread: 0,
  }));
}

export async function createAdhoc(auth: AuthContext, title = '临时查询'): Promise<SessionRow> {
  const rows = await query<SessionRow>(
    `insert into agent_session (org_id, user_id, kind, title) values ($1,$2,'adhoc',$3) returning *`,
    [auth.orgId, auth.userId, title],
  );
  return rows[0];
}

export async function getOwnedSession(auth: AuthContext, id: string): Promise<SessionRow | null> {
  const rows = await query<SessionRow>(
    `select * from agent_session where id=$1 and user_id=$2 and org_id=$3 limit 1`,
    [id, auth.userId, auth.orgId],
  );
  return rows[0] ?? null;
}

export async function getMessages(sessionId: string, cursor?: string, limit = 30) {
  const params: unknown[] = [sessionId];
  let where = `session_id=$1`;
  if (cursor) {
    params.push(cursor);
    where += ` and created_at < $${params.length}`;
  }
  params.push(Math.min(limit, 50) + 1);
  const rows = await query<any>(
    `select id, role, content, cards, tool_calls, created_at, client_msg_id
     from agent_message where ${where} order by created_at desc limit $${params.length}`,
    params,
  );
  const hasMore = rows.length > Math.min(limit, 50);
  const page = hasMore ? rows.slice(0, Math.min(limit, 50)) : rows;
  return {
    items: page.reverse().map((r) => ({
      id: r.id,
      role: r.role,
      content: r.content,
      cards: r.cards ?? [],
      toolCalls: r.tool_calls ?? [],
      createdAt: r.created_at,
      clientMsgId: r.client_msg_id,
    })),
    nextCursor: hasMore ? page[0]?.created_at : null,
  };
}

export async function insertUserMessage(
  session: SessionRow,
  text: string,
  clientMsgId: string,
): Promise<{ id: string | null; duplicate: boolean; createdAt?: string }> {
  const rows = await query<{ id: string; created_at: string }>(
    `insert into agent_message (org_id, session_id, role, content, client_msg_id)
     values ($1,$2,'user',$3,$4)
     on conflict (session_id, client_msg_id) where client_msg_id is not null do nothing
     returning id, created_at`,
    [session.org_id, session.id, text, clientMsgId],
  );
  if (rows[0]) {
    await query(`update agent_session set last_message_at=now(), status='open',
      title = coalesce(title, $2) where id=$1`, [session.id, text.slice(0, 20)]);
    return { id: rows[0].id, duplicate: false, createdAt: rows[0].created_at };
  }
  const existing = await query<{ id: string; created_at: string }>(
    `select id, created_at from agent_message where session_id=$1 and client_msg_id=$2 limit 1`,
    [session.id, clientMsgId],
  );
  return { id: existing[0]?.id ?? null, duplicate: true, createdAt: existing[0]?.created_at };
}

export async function findAssistantAfter(sessionId: string, createdAt?: string) {
  const rows = await query<any>(
    `select id, content, cards, tool_calls, created_at from agent_message
     where session_id=$1 and role='assistant' and created_at >= $2
     order by created_at asc limit 1`,
    [sessionId, createdAt ?? new Date(0).toISOString()],
  );
  return rows[0] ?? null;
}

export async function insertAssistantMessage(input: {
  orgId: string;
  sessionId: string;
  content: string;
  cards: unknown[];
  toolCalls: unknown[];
  mode?: string;
  usage?: { tokensIn: number; tokensOut: number };
}): Promise<string> {
  const rows = await query<{ id: string }>(
    `insert into agent_message (org_id, session_id, role, content, cards, tool_calls, tokens_in, tokens_out)
     values ($1,$2,'assistant',$3,$4,$5,$6,$7) returning id`,
    [
      input.orgId,
      input.sessionId,
      input.content,
      JSON.stringify(input.cards),
      JSON.stringify(input.toolCalls),
      input.usage?.tokensIn ?? null,
      input.usage?.tokensOut ?? null,
    ],
  );
  await query(`update agent_session set last_message_at=now() where id=$1`, [input.sessionId]);
  return rows[0].id;
}
