import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { z } from 'zod';

// 从仓库根目录加载 .env（apps/api 与根目录均兼容）
for (const p of [path.resolve(process.cwd(), '.env'), path.resolve(process.cwd(), '../../.env')]) {
  if (fs.existsSync(p)) {
    dotenv.config({ path: p });
    break;
  }
}

const schema = z.object({
  NODE_ENV: z.string().default('development'),
  PORT: z.coerce.number().default(8080),
  PUBLIC_BASE_URL: z.string().default('http://localhost:8080'),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),
  LOG_LEVEL: z.string().default('info'),
  PGLITE_DATA_DIR: z.string().default('.data/pglite'),
  JWT_SECRET: z.string().min(16).default('dev-only-change-me-please-32chars'),
  JWT_TTL_SECONDS: z.coerce.number().default(7200),
  DEMO_MODE: z
    .string()
    .default('true')
    .transform((v) => v === 'true' || v === '1'),
  DEMO_ORG_CODE: z.string().default('demo-edu'),
  LLM_PROVIDER: z.enum(['rule', 'openai']).default('rule'),
  LLM_BASE_URL: z.string().default('https://api.openai.com/v1'),
  LLM_API_KEY: z.string().default(''),
  LLM_MODEL: z.string().default('gpt-4o-mini'),
  LLM_TIMEOUT_MS: z.coerce.number().default(30000),
  LLM_MAX_STEPS: z.coerce.number().default(4),
  LLM_MAX_OUTPUT_TOKENS: z.coerce.number().default(800),
  DIGEST_ENABLED: z
    .string()
    .default('true')
    .transform((v) => v === 'true' || v === '1'),
  DIGEST_CRON: z.string().default('0 8 * * *'),
  DEFAULT_TIMEZONE: z.string().default('Asia/Shanghai'),
  RATE_LIMIT_PER_MIN: z.coerce.number().default(30),
  // 演示 API Key 仅在服务端使用，供平台面板做连通性自检，不下发到浏览器
  OPEN_DEMO_KEY: z.string().default('va_demo_growth_key_2026'),
});

export const env = schema.parse(process.env);

export const LLM_ENABLED = env.LLM_PROVIDER === 'openai' && env.LLM_API_KEY.trim().length > 0;
export const DB_DIR = path.isAbsolute(env.PGLITE_DATA_DIR)
  ? env.PGLITE_DATA_DIR
  : path.resolve(process.cwd(), env.PGLITE_DATA_DIR);
export const SCHEMA_PATH = path.resolve(process.cwd(), '../../db/schema.sql');
export const SEED_PATH = path.resolve(process.cwd(), '../../db/seed.sql');
