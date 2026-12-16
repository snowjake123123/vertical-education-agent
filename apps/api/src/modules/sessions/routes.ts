import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { env } from '../../config/env';
import { AppError } from '../../shared/errors';
import { runAgentTurn } from '../../agent/runtime';
import {
  createAdhoc,
  ensureInbox,
  findAssistantAfter,
  getMessages,
  getOwnedSession,
  insertAssistantMessage,
  insertUserMessage,
  listSessions,
} from './service';

const hits = new Map<string, number[]>();
function checkRate(userId: string) {
  const now = Date.now();
  const arr = (hits.get(userId) ?? []).filter((t) => now - t < 60000);
  if (arr.length >= env.RATE_LIMIT_PER_MIN) {
    throw new AppError('RATE_LIMITED', '消息太频繁，请稍后再试', 429);
  }
  arr.push(now);
  hits.set(userId, arr);
}

const running = new Set<string>();

export function registerSessionRoutes(app: FastifyInstance) {
  app.get('/api/sessions', { preHandler: app.authenticate }, async (req) => {
    const items = await listSessions(req.auth);
    return { items, total: items.length };
  });

  app.post('/api/sessions', { preHandler: app.authenticate }, async (req) => {
    const body = z.object({ kind: z.literal('adhoc').default('adhoc'), title: z.string().max(50).optional() }).parse(req.body ?? {});
    const s = await createAdhoc(req.auth, body.title);
    return { id: s.id, kind: s.kind, title: s.title, lastMessageAt: s.last_message_at, unread: 0, taskId: null };
  });

  app.get('/api/sessions/:id/messages', { preHandler: app.authenticate }, async (req) => {
    const params = z.object({ id: z.string().uuid() }).parse(req.params);
    const qs = z.object({ cursor: z.string().optional(), limit: z.coerce.number().min(1).max(50).default(30) }).parse(req.query);
    const session = await getOwnedSession(req.auth, params.id);
    if (!session) throw new AppError('NOT_FOUND', '会话不存在', 404);
    return getMessages(session.id, qs.cursor, qs.limit);
  });

  app.post('/api/sessions/:id/messages', { preHandler: app.authenticate }, async (req, reply) => {
    const params = z.object({ id: z.string().uuid() }).parse(req.params);
    const body = z.object({ clientMsgId: z.string().min(8).max(100), text: z.string().min(1).max(1000) }).parse(req.body);
    checkRate(req.auth.userId);

    const session = await getOwnedSession(req.auth, params.id);
    if (!session) throw new AppError('NOT_FOUND', '会话不存在', 404);

    const userMsg = await insertUserMessage(session, body.text, body.clientMsgId);
    const replay = userMsg.duplicate ? await findAssistantAfter(session.id, userMsg.createdAt) : null;

    if (!replay && running.has(session.id)) {
      throw new AppError('RATE_LIMITED', '当前会话正在处理上一条消息', 429);
    }

    const runId = `run_${randomUUID()}`;
    reply.hijack();
    const raw = reply.raw;
    raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      'X-Request-Id': String(req.id),
    });
    const send = (event: string, data: unknown) => {
      raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    const startedAt = Date.now();
    send('run.started', { runId, sessionId: session.id, mode: 'rule', replay: Boolean(replay) });

    try {
      if (replay) {
        await streamText(send, replay.content);
        for (const card of replay.cards ?? []) send('card', card);
        send('run.finished', { messageId: replay.id, usage: { tokensIn: 0, tokensOut: 0 }, latencyMs: Date.now() - startedAt, mode: 'rule', replay: true });
        raw.end();
        return;
      }

      running.add(session.id);
      const result = await runAgentTurn({
        auth: req.auth,
        session,
        text: body.text,
        clientMsgId: body.clientMsgId,
        requestId: String(req.id),
        ip: req.ip,
        userAgent: req.headers['user-agent'] ?? null,
        onDelta: (delta) => send('message.delta', { text: delta }),
      });

      const messageId = await insertAssistantMessage({
        orgId: req.auth.orgId,
        sessionId: session.id,
        content: result.text,
        cards: result.cards,
        toolCalls: result.toolCalls,
        mode: result.mode,
        usage: result.usage,
      });

      if (!result.streamed) await streamText(send, result.text);
      for (const card of result.cards) send('card', card);
      send('run.finished', {
        messageId,
        usage: result.usage ?? { tokensIn: 0, tokensOut: 0 },
        latencyMs: Date.now() - startedAt,
        mode: result.mode,
      });
      raw.end();
    } catch (err) {
      const message = err instanceof Error ? err.message : '处理失败';
      const code = err instanceof AppError ? err.code : 'INTERNAL';
      send('error', { code, message, retryable: true });
      raw.end();
    } finally {
      running.delete(session.id);
    }
  });
}

async function streamText(send: (event: string, data: unknown) => void, text: string) {
  if (!text) return;
  const chunks: string[] = [];
  for (let i = 0; i < text.length; i += 18) chunks.push(text.slice(i, i + 18));
  for (const chunk of chunks) {
    send('message.delta', { text: chunk });
    await new Promise((r) => setTimeout(r, 18));
  }
}

export { ensureInbox };
