import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '../shared/permissions';
import { closeDb, initDb, query } from '../db/client';
import { resetDemo } from '../db/init';
import { ensureInbox, getOwnedSession, type SessionRow } from '../modules/sessions/service';
import { runAgentTurn } from './runtime';
import { resolveLlmConfig } from './llm/config';

let seq = 0;

async function authFor(roleKey: string, name?: string): Promise<AuthContext> {
  const rows = await query<any>(
    `select u.id, u.name, u.org_id, r.code as role_key, r.name as role_name, ur.scope, ur.campus_ids
     from app_user u join user_role ur on ur.user_id=u.id join app_role r on r.id=ur.role_id
     where r.code=$1 ${name ? 'and u.name=$2' : ''} order by u.id limit 1`,
    name ? [roleKey, name] : [roleKey],
  );
  const row = rows[0];
  const perms = await query<{ code: string }>(
    `select p.code from role_permission rp join permission p on p.id=rp.permission_id
     join app_role r on r.id=rp.role_id where r.code=$1`,
    [roleKey],
  );
  return {
    userId: row.id,
    name: row.name,
    orgId: row.org_id,
    roleKey: row.role_key,
    roleName: row.role_name,
    scope: row.scope,
    campusIds: row.campus_ids ?? [],
    permissions: new Set(perms.map((p) => p.code)),
  };
}

async function turn(auth: AuthContext, sessionId: string, text: string) {
  const session = (await getOwnedSession(auth, sessionId)) as SessionRow;
  seq += 1;
  return runAgentTurn({
    auth,
    session,
    text,
    clientMsgId: `llm_${Date.now()}_${seq}`,
    requestId: `llm_req_${seq}`,
  });
}

async function setTenantLlm(patch: Record<string, unknown>) {
  const rows = await query<any>(`select settings from org where code='demo-edu'`);
  const settings = rows[0].settings ?? {};
  settings.llm = { ...(settings.llm ?? {}), ...patch };
  await query(`update org set settings=$1 where code='demo-edu'`, [JSON.stringify(settings)]);
}

function sseResponse(chunks: unknown[]) {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
      }
      controller.enqueue(encoder.encode('data: [DONE]\n\n'));
      controller.close();
    },
  });
  return { ok: true, body };
}

beforeAll(async () => {
  await initDb('memory://');
  await resetDemo();
}, 120000);

afterAll(async () => {
  vi.unstubAllGlobals();
  await closeDb();
});

describe('真实大模型 Agent（OpenAI 兼容 + function calling，mock 网络）', () => {
  it('租户配置读取：provider/key 决定是否启用', async () => {
    const auth = await authFor('consultant', '张三');
    await setTenantLlm({ provider: 'openai', apiKey: '', model: 'mock-model' });
    let cfg = await resolveLlmConfig(auth);
    expect(cfg.enabled).toBe(false);
    await setTenantLlm({ provider: 'openai', apiKey: 'test-key', model: 'mock-model', persona: '测试人设' });
    cfg = await resolveLlmConfig(auth);
    expect(cfg.enabled).toBe(true);
    expect(cfg.model).toBe('mock-model');
    expect(cfg.persona).toBe('测试人设');
  });

  it('模型返回 tool_calls 时执行工具并二次总结，卡片来自真实数据', async () => {
    await setTenantLlm({ provider: 'openai', apiKey: 'test-key', model: 'mock-model', persona: '测试人设' });
    const fetchMock = vi.fn(async () => {
      if (fetchMock.mock.calls.length === 1) {
        return sseResponse([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_1',
                      type: 'function',
                      function: { name: 'lead.search', arguments: '{"owner":' },
                    },
                  ],
                },
              },
            ],
          },
          {
            choices: [
              { delta: { tool_calls: [{ index: 0, function: { arguments: '"mine"}' } }] } },
            ],
          },
          { choices: [{ delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 30, completion_tokens: 8 } },
        ]);
      }
      return sseResponse([
        { choices: [{ delta: { content: '已按你的数据范围' } }] },
        { choices: [{ delta: { content: '完成查询。' } }], usage: { prompt_tokens: 40, completion_tokens: 12 } },
      ]);
    });
    vi.stubGlobal('fetch', fetchMock);

    const auth = await authFor('consultant', '张三');
    const session = await ensureInbox(auth);
    const deltas: string[] = [];
    const sessionRow = (await getOwnedSession(auth, session.id)) as SessionRow;
    const r = await runAgentTurn({
      auth,
      session: sessionRow,
      text: '帮我看看我的线索',
      clientMsgId: `llm_stream_${Date.now()}`,
      requestId: 'llm_stream_req',
      onDelta: (d) => deltas.push(d),
    });
    expect(r.mode).toBe('llm');
    expect(r.text).toContain('已按你的数据范围完成查询');
    expect(r.streamed).toBe(true);
    expect(deltas.join('')).toContain('已按你的数据范围完成查询');
    expect(r.cards.some((c) => c.cardType === 'lead_list')).toBe(true);
    expect(r.usage?.tokensIn).toBeGreaterThan(0);
    expect(fetchMock.mock.calls.length).toBe(2);

    const body = JSON.parse(String((fetchMock.mock.calls[0] as any)[1].body));
    expect(body.model).toBe('mock-model');
    expect(body.stream).toBe(true);
    expect(body.tools.some((t: any) => t.function.name === 'lead.search')).toBe(true);
    expect(body.messages[0].content).toContain('测试人设');
  });

  it('模型调用失败时自动降级规则模式并标注', async () => {
    await setTenantLlm({ provider: 'openai', apiKey: 'test-key', model: 'mock-model' });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('network down');
      }),
    );
    const auth = await authFor('consultant', '张三');
    const session = await ensureInbox(auth);
    const r = await turn(auth, session.id, '查一下我的高意向线索');
    expect(r.mode).toBe('rule_fallback');
    expect(r.text).toContain('简化模式');
    expect(r.cards.some((c) => c.cardType === 'lead_list')).toBe(true);
  });

  it('未配置 Key 时直接走规则模式，不发起网络请求', async () => {
    await setTenantLlm({ provider: 'openai', apiKey: '' });
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const auth = await authFor('consultant', '张三');
    const session = await ensureInbox(auth);
    const r = await turn(auth, session.id, '我今天有什么任务');
    expect(r.mode).toBe('rule');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
