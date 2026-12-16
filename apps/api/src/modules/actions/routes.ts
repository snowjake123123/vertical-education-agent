import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AppError } from '../../shared/errors';
import { cancelPendingAction, confirmPendingAction } from '../../agent/confirm/pending-actions';

export function registerActionRoutes(app: FastifyInstance) {
  app.post('/api/actions/:id/confirm', { preHandler: app.authenticate }, async (req) => {
    const params = z.object({ id: z.string().uuid() }).parse(req.params);
    const res = await confirmPendingAction({
      auth: req.auth,
      actionId: params.id,
      requestId: String(req.id),
      ip: req.ip,
      userAgent: req.headers['user-agent'] ?? null,
    });
    return {
      status: res.status,
      actionId: res.actionId,
      result: res.result,
      messageId: res.messageId,
      replay: res.replay ?? false,
    };
  });

  app.post('/api/actions/:id/cancel', { preHandler: app.authenticate }, async (req) => {
    const params = z.object({ id: z.string().uuid() }).parse(req.params);
    const res = await cancelPendingAction({ auth: req.auth, actionId: params.id });
    if (res.status === 'confirmed') {
      throw new AppError('ACTION_EXPIRED', '该确认单已经执行，无法取消', 409);
    }
    return { status: res.status, actionId: res.actionId };
  });
}
