import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import jwt from '@fastify/jwt';
import fastifyStatic from '@fastify/static';
import { randomUUID } from 'node:crypto';
import { ZodError } from 'zod';
import { env, LLM_ENABLED } from './config/env';
import { AppError } from './shared/errors';
import { initDb, query } from './db/client';
import { registerAuth } from './modules/auth/service';
import { registerAuthRoutes } from './modules/auth/routes';
import { registerAdminRoutes } from './modules/admin/routes';
import { registerSessionRoutes } from './modules/sessions/routes';
import { registerActionRoutes } from './modules/actions/routes';
import { registerViewRoutes } from './modules/views/routes';
import { registerDemoRoutes } from './modules/demo/routes';
import { registerInviteRoutes } from './modules/invite/routes';
import { registerDigestRoutes } from './modules/push/routes';
import { registerNotificationRoutes } from './modules/notifications/routes';
import { registerReportRoutes } from './modules/reports/routes';
import { registerParentRoutes } from './modules/parent/routes';
import { registerOpsRoutes } from './modules/ops/routes';
import { registerEcosystemRoutes } from './modules/ecosystem/routes';
import { registerParityOpsRoutes } from './modules/ops/parity';

const here = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIST = path.resolve(here, '../../web/dist');

export interface BuildOptions {
  dataDir?: string;
  logger?: boolean;
}

export async function buildApp(opts: BuildOptions = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger: opts.logger === false ? false : {
      level: env.LOG_LEVEL,
      redact: {
        paths: ['req.headers.authorization', '*.parentPhone', '*.parent_phone', '*.phone', '*.token'],
        censor: '***',
      },
    },
    genReqId: (req) => (req.headers['x-request-id'] as string) ?? `req_${randomUUID()}`,
    bodyLimit: 2 * 1024 * 1024,
  });

  await initDb(opts.dataDir);

  await app.register(cors, {
    origin: env.CORS_ORIGIN.split(',').map((s) => s.trim()),
    credentials: false,
  });
  await app.register(jwt, { secret: env.JWT_SECRET });

  app.addHook('onSend', async (req, reply) => {
    reply.header('X-Request-Id', String(req.id));
  });

  registerAuth(app);

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof ZodError) {
      reply.code(400).send({
        error: {
          code: 'VALIDATION_FAILED',
          message: '参数不合法',
          details: { issues: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) },
          requestId: String(req.id),
        },
      });
      return;
    }
    if (err instanceof AppError) {
      reply.code(err.status).send({
        error: { code: err.code, message: err.message, details: err.details, requestId: String(req.id) },
      });
      return;
    }
    req.log.error({ err }, 'unhandled error');
    reply.code(500).send({
      error: { code: 'INTERNAL', message: '服务处理失败，请稍后重试', requestId: String(req.id) },
    });
  });

  app.get('/healthz', async () => ({ status: 'ok', ts: new Date().toISOString() }));
  app.get('/readyz', async (_req, reply) => {
    try {
      await query('select 1 as ok');
      return {
        status: 'ok',
        db: 'ok',
        llm: { provider: LLM_ENABLED ? 'openai' : 'rule', enabled: LLM_ENABLED, model: env.LLM_MODEL },
        demoMode: env.DEMO_MODE,
      };
    } catch {
      return reply.code(503).send({ status: 'unavailable', db: 'error' });
    }
  });

  registerAuthRoutes(app);
  registerAdminRoutes(app);
  registerSessionRoutes(app);
  registerActionRoutes(app);
  registerViewRoutes(app);
  registerDemoRoutes(app);
  registerInviteRoutes(app);
  registerDigestRoutes(app);
  registerNotificationRoutes(app);
  registerReportRoutes(app);
  registerParentRoutes(app);
  registerOpsRoutes(app);
  registerEcosystemRoutes(app);
  registerParityOpsRoutes(app);

  const hasWeb = fs.existsSync(path.join(WEB_DIST, 'index.html'));
  if (hasWeb) {
    await app.register(fastifyStatic, { root: WEB_DIST, prefix: '/', wildcard: false });
  }

  app.setNotFoundHandler((req, reply) => {
    const url = req.raw.url ?? '/';
    if (url.startsWith('/api') || url.startsWith('/healthz') || url.startsWith('/readyz')) {
      reply.code(404).send({
        error: { code: 'NOT_FOUND', message: '接口不存在', requestId: String(req.id) },
      });
      return;
    }
    if (hasWeb && req.method === 'GET') {
      reply.type('text/html; charset=utf-8').send(fs.readFileSync(path.join(WEB_DIST, 'index.html')));
      return;
    }
    reply.code(404).type('text/plain').send('Web 前端尚未构建：请先执行 pnpm build，或使用 pnpm dev:web 访问 5173。');
  });

  return app;
}
