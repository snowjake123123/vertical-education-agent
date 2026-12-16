import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AppError } from '../../shared/errors';
import { resetDemo } from '../../db/init';
import { tableCounts } from '../../db/client';
import { env } from '../../config/env';

export function registerDemoRoutes(app: FastifyInstance) {
  app.get('/api/demo/state', { preHandler: app.authenticate }, async () => {
    if (!env.DEMO_MODE) throw new AppError('NOT_FOUND', '演示接口未开启', 404);
    return { ok: true, counts: await tableCounts() };
  });

  app.post('/api/demo/reset', { preHandler: app.authenticate }, async (req) => {
    if (!env.DEMO_MODE) throw new AppError('NOT_FOUND', '演示接口未开启', 404);
    const body = z.object({ confirm: z.literal(true) }).parse(req.body ?? {});
    void body;
    await resetDemo();
    return { ok: true, counts: await tableCounts() };
  });
}
