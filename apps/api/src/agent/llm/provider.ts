import type { LlmConfig } from './config';

export interface LlmToolCall {
  id: string;
  name: string;
  argumentsRaw: string;
}

export interface LlmMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  tool_call_id?: string;
  tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>;
}

export interface LlmResult {
  text: string;
  toolCalls: LlmToolCall[];
  usage: { tokensIn: number; tokensOut: number };
  assistantMessage: LlmMessage;
}

export class LlmError extends Error {
  constructor(message: string) {
    super(message);
  }
}

interface CompleteInput {
  system: string;
  messages: LlmMessage[];
  tools: Array<{ type: 'function'; function: { name: string; description: string; parameters: Record<string, unknown> } }>;
}

async function once(input: CompleteInput, cfg: LlmConfig): Promise<LlmResult> {
  const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${cfg.apiKey}`,
    },
    body: JSON.stringify({
      model: cfg.model,
      temperature: cfg.temperature,
      max_tokens: cfg.maxTokens,
      messages: [{ role: 'system', content: input.system }, ...input.messages],
      tools: input.tools,
      tool_choice: 'auto',
    }),
    signal: AbortSignal.timeout(cfg.timeoutMs),
  });
  if (!res.ok) {
    throw new LlmError(`LLM HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }
  const data = (await res.json()) as any;
  const msg = data.choices?.[0]?.message;
  if (!msg) throw new LlmError('LLM 返回格式异常');
  const toolCalls: LlmToolCall[] = (msg.tool_calls ?? []).map((c: any) => ({
    id: c.id,
    name: c.function?.name,
    argumentsRaw: c.function?.arguments ?? '{}',
  }));
  const assistantMessage: LlmMessage = {
    role: 'assistant',
    content: msg.content ?? '',
    tool_calls: msg.tool_calls,
  };
  return {
    text: msg.content ?? '',
    toolCalls,
    usage: {
      tokensIn: data.usage?.prompt_tokens ?? 0,
      tokensOut: data.usage?.completion_tokens ?? 0,
    },
    assistantMessage,
  };
}

/** OpenAI 兼容接口，失败重试一次；仍失败抛错由调用方降级规则模式 */
export async function completeWithLlm(input: CompleteInput, cfg: LlmConfig): Promise<LlmResult> {
  try {
    return await once(input, cfg);
  } catch (err) {
    try {
      return await once(input, cfg);
    } catch (err2) {
      throw err2 instanceof Error ? err2 : err;
    }
  }
}

/**
 * 真流式：请求 upstream stream=true，边解析 SSE 边回调文本增量。
 * 若上游不支持流式或网络失败，退回非流式 completeWithLlm。
 */
export async function completeWithLlmStream(
  input: CompleteInput,
  cfg: LlmConfig,
  onDelta: (text: string) => void,
): Promise<LlmResult> {
  let sent = false;
  try {
    const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cfg.apiKey}`,
      },
      body: JSON.stringify({
        model: cfg.model,
        temperature: cfg.temperature,
        max_tokens: cfg.maxTokens,
        messages: [{ role: 'system', content: input.system }, ...input.messages],
        tools: input.tools,
        tool_choice: 'auto',
        stream: true,
        stream_options: { include_usage: true },
      }),
      signal: AbortSignal.timeout(cfg.timeoutMs),
    });
    if (!res.ok || !res.body) {
      throw new LlmError(`LLM stream HTTP ${res.status}`);
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let content = '';
    let tokensIn = 0;
    let tokensOut = 0;
    const calls = new Map<number, { id: string; name: string; args: string }>();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        let json: any;
        try {
          json = JSON.parse(payload);
        } catch {
          continue;
        }
        const delta = json.choices?.[0]?.delta;
        if (delta?.content) {
          content += delta.content;
          sent = true;
          onDelta(delta.content);
        }
        for (const tc of delta?.tool_calls ?? []) {
          const idx = tc.index ?? 0;
          const cur = calls.get(idx) ?? { id: '', name: '', args: '' };
          if (tc.id) cur.id = tc.id;
          if (tc.function?.name) cur.name += tc.function.name;
          if (tc.function?.arguments) cur.args += tc.function.arguments;
          calls.set(idx, cur);
        }
        if (json.usage) {
          tokensIn = json.usage.prompt_tokens ?? tokensIn;
          tokensOut = json.usage.completion_tokens ?? tokensOut;
        }
      }
    }
    const toolCalls: LlmToolCall[] = [...calls.entries()]
      .sort((a, b) => a[0] - b[0])
      .filter(([, v]) => v.name)
      .map(([idx, v]) => ({ id: v.id || `call_${idx}`, name: v.name, argumentsRaw: v.args || '{}' }));
    if (!content && !toolCalls.length) throw new LlmError('LLM 流式返回为空');
    return {
      text: content,
      toolCalls,
      usage: { tokensIn, tokensOut },
      assistantMessage: {
        role: 'assistant',
        content,
        tool_calls: toolCalls.length
          ? toolCalls.map((c) => ({
              id: c.id,
              type: 'function' as const,
              function: { name: c.name, arguments: c.argumentsRaw },
            }))
          : undefined,
      },
    };
  } catch (err) {
    if (sent) throw err instanceof Error ? err : new LlmError('LLM 流式中断');
    return completeWithLlm(input, cfg);
  }
}
