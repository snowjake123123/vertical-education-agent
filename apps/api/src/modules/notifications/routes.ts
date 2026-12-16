import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { NotFoundError } from '../../shared/errors';
import { query } from '../../db/client';

function mapRow(r: any) {
  return {
    id: r.id,
    kind: r.kind,
    title: r.title,
    body: r.body,
    payload: r.payload ?? {},
    channel: r.channel,
    status: r.status,
    readAt: r.read_at,
    createdAt: r.created_at,
  };
}

export function registerNotificationRoutes(app: FastifyInstance) {
  app.get('/api/notifications', { preHandler: app.authenticate }, async (req) => {
    const qs = z
      .object({
        status: z.enum(['pending', 'sent', 'failed', 'read']).optional(),
        limit: z.coerce.number().min(1).max(100).default(30),
      })
      .parse(req.query ?? {});
    const params: unknown[] = [req.auth.orgId, req.auth.userId];
    let where = `org_id=$1 and user_id=$2`;
    if (qs.status) {
      params.push(qs.status);
      where += ` and status=$${params.length}`;
    }
    params.push(qs.limit);
    const rows = await query<any>(
      `select * from notification where ${where} order by created_at desc limit $${params.length}`,
      params,
    );
    const unread = await query<{ c: number }>(
      `select count(*)::int as c from notification where org_id=$1 and user_id=$2 and status <> 'read'`,
      [req.auth.orgId, req.auth.userId],
    );
    return { items: rows.map(mapRow), unread: unread[0]?.c ?? 0 };
  });

  app.post('/api/notifications/:id/read', { preHandler: app.authenticate }, async (req) => {
    const params = z.object({ id: z.string().uuid() }).parse(req.params);
    const rows = await query<{ id: string }>(
      `update notification set status='read', read_at=now()
       where id=$1 and user_id=$2 and org_id=$3 returning id`,
      [params.id, req.auth.userId, req.auth.orgId],
    );
    if (!rows.length) throw new NotFoundError('通知不存在');
    return { ok: true };
  });

  app.post('/api/notifications/read-all', { preHandler: app.authenticate }, async (req) => {
    await query(
      `update notification set status='read', read_at=now()
       where org_id=$1 and user_id=$2 and status <> 'read'`,
      [req.auth.orgId, req.auth.userId],
    );
    return { ok: true };
  });
}
