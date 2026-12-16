import type { FastifyInstance } from 'fastify';
import cron, { type ScheduledTask } from 'node-cron';
import { env } from '../../config/env';
import { runDigestAll, runDigestForUser } from './digest';

let task: ScheduledTask | null = null;

export function registerDigestRoutes(app: FastifyInstance) {
  app.post('/api/digest/run', { preHandler: app.authenticate }, async (req) => {
    return runDigestForUser(req.auth);
  });

  app.post('/api/digest/run-all', { preHandler: app.authenticate }, async (req) => {
    if (!req.auth.permissions.has('report:read')) {
      throw new (await import('../../shared/errors')).ForbiddenError('PERM_DENIED', '只有管理员/校长可以触发全员推送');
    }
    return runDigestAll();
  });
}

export function startDigestScheduler() {
  rescheduleDigest(env.DIGEST_CRON);
}

/** 运行时可调整订阅时间：停掉旧任务并按新 cron 重建（M9-05） */
export function rescheduleDigest(expr: string): boolean {
  if (!env.DIGEST_ENABLED) return false;
  if (!cron.validate(expr)) {
    console.warn('[digest] invalid cron expression:', expr);
    return false;
  }
  task?.stop();
  task = null;
  task = cron.schedule(
    expr,
    () => {
      runDigestAll()
        .then((r) => console.log('[digest] run', r))
        .catch((e) => console.error('[digest] failed', e));
    },
    { timezone: env.DEFAULT_TIMEZONE },
  );
  console.log(`[digest] scheduler started: ${expr} ${env.DEFAULT_TIMEZONE}`);
  return true;
}

export function stopDigestScheduler() {
  task?.stop();
  task = null;
}
