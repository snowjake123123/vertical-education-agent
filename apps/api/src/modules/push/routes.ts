import type { FastifyInstance } from 'fastify';
import cron, { type ScheduledTask } from 'node-cron';
import { z } from 'zod';
import { env } from '../../config/env';
import { query } from '../../db/client';
import { runDigestAll, runDigestForUser, retryDigestRun } from './digest';
import { ForbiddenError, NotFoundError } from '../../shared/errors';

let task: ScheduledTask | null = null;

export function registerDigestRoutes(app: FastifyInstance) {
  app.post('/api/digest/run', { preHandler: app.authenticate }, async (req) => {
    return runDigestForUser(req.auth);
  });

  app.post('/api/digest/run-all', { preHandler: app.authenticate }, async (req) => {
    if (!req.auth.permissions.has('report:read')) {
      throw new ForbiddenError('PERM_DENIED', '只有管理员/校长可以触发全员推送');
    }
    return runDigestAll('manual');
  });

  // 定时简报真实执行记录：列表 + 失败重跑 + 订阅开关
  app.get('/api/digest/runs', { preHandler: app.authenticate }, async (req) => {
    if (!req.auth.permissions.has('report:read')) {
      throw new ForbiddenError('PERM_DENIED', '只有管理员/校长可以查看简报执行记录');
    }
    const rows = await query<any>(
      `select id, trigger, status, users, sent, skipped, failed, started_at, finished_at, detail
       from digest_run order by started_at desc limit 20`,
    );
    return {
      items: rows,
      scheduler: { enabled: env.DIGEST_ENABLED, cron: env.DIGEST_CRON, timezone: env.DEFAULT_TIMEZONE },
      boundary: '企微/短信通道未配置时仅写 in_app 通知，外部下发标注 simulated',
    };
  });

  app.post('/api/digest/runs/:id/retry', { preHandler: app.authenticate }, async (req) => {
    if (!req.auth.permissions.has('report:read')) {
      throw new ForbiddenError('PERM_DENIED', '只有管理员/校长可以重跑简报');
    }
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const res = await retryDigestRun(id);
    if (!res) throw new NotFoundError('简报运行记录不存在');
    return res;
  });

  app.get('/api/digest/subscription', { preHandler: app.authenticate }, async (req) => {
    const rows = await query<any>(`select enabled, channel, updated_at from digest_subscription where user_id=$1`, [req.auth.userId]);
    const sub = rows[0] ?? { enabled: true, channel: 'in_app', updated_at: null };
    return {
      ...sub,
      channelBoundary: sub.channel === 'wecom' ? '企微未配置，实际仅写入站内通知（simulated）' : null,
      scheduler: { enabled: env.DIGEST_ENABLED, cron: env.DIGEST_CRON, timezone: env.DEFAULT_TIMEZONE },
    };
  });

  app.put('/api/digest/subscription', { preHandler: app.authenticate }, async (req) => {
    const body = z.object({ enabled: z.boolean(), channel: z.enum(['in_app', 'wecom']).default('in_app') }).parse(req.body ?? {});
    await query(
      `insert into digest_subscription (user_id, org_id, enabled, channel, updated_at)
       values ($1,$2,$3,$4,now())
       on conflict (user_id) do update set enabled=$3, channel=$4, updated_at=now()`,
      [req.auth.userId, req.auth.orgId, body.enabled, body.channel],
    );
    return {
      ok: true,
      ...body,
      channelBoundary: body.channel === 'wecom' ? '企微未配置，实际仅写入站内通知（simulated）' : null,
    };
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
      runDigestAll('schedule')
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
