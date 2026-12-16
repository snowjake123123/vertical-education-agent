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
  if (!env.DIGEST_ENABLED) return;
  if (!cron.validate(env.DIGEST_CRON)) {
    console.warn('[digest] invalid cron expression:', env.DIGEST_CRON);
    return;
  }
  task = cron.schedule(
    env.DIGEST_CRON,
    () => {
      runDigestAll()
        .then((r) => console.log('[digest] run', r))
        .catch((e) => console.error('[digest] failed', e));
    },
    { timezone: env.DEFAULT_TIMEZONE },
  );
  console.log(`[digest] scheduler started: ${env.DIGEST_CRON} ${env.DEFAULT_TIMEZONE}`);
}

export function stopDigestScheduler() {
  task?.stop();
  task = null;
}
