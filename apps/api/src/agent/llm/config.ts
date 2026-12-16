import { env, LLM_ENABLED } from '../../config/env';
import { query } from '../../db/client';
import type { AuthContext } from '../../shared/permissions';

export interface LlmConfig {
  provider: 'rule' | 'openai';
  baseUrl: string;
  model: string;
  apiKey: string;
  temperature: number;
  maxTokens: number;
  timeoutMs: number;
  maxSteps: number;
  persona: string;
  scripts: string;
  enabled: boolean;
  source: 'tenant' | 'env' | 'rule';
}

/** 租户级模型配置优先，环境变量兜底；无 Key 时明确降级规则模式 */
export async function resolveLlmConfig(auth?: AuthContext | null): Promise<LlmConfig> {
  let settings: any = {};
  if (auth) {
    try {
      const rows = await query<{ settings: any }>(`select settings from org where id=$1`, [auth.orgId]);
      settings = rows[0]?.settings ?? {};
    } catch {
      settings = {};
    }
  }
  const llm = settings.llm ?? {};
  const provider = (llm.provider ?? env.LLM_PROVIDER) as 'rule' | 'openai';
  const tenantKey = typeof llm.apiKey === 'string' ? llm.apiKey.trim() : '';
  const apiKey = tenantKey || env.LLM_API_KEY.trim();
  const enabled = provider === 'openai' && apiKey.length > 0;
  return {
    provider,
    baseUrl: String(llm.baseUrl || env.LLM_BASE_URL).replace(/\/$/, ''),
    model: String(llm.model || env.LLM_MODEL),
    apiKey,
    temperature: typeof llm.temperature === 'number' ? llm.temperature : 0.2,
    maxTokens: typeof llm.maxTokens === 'number' ? llm.maxTokens : env.LLM_MAX_OUTPUT_TOKENS,
    timeoutMs: env.LLM_TIMEOUT_MS,
    maxSteps: env.LLM_MAX_STEPS,
    persona: String(llm.persona || '你是教育机构的招生与教学业务助理，语气专业、简洁、务实。'),
    scripts: String(llm.scripts || ''),
    enabled,
    source: tenantKey ? 'tenant' : enabled && LLM_ENABLED ? 'env' : 'rule',
  };
}
