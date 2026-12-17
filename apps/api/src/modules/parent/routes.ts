import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { query } from '../../db/client';
import { ConflictError, ForbiddenError, NotFoundError } from '../../shared/errors';
import { parentOverview } from './repository';

async function ownContract(userId: string, orgId: string, contractId: string) {
  const rows = await query<any>(
    `select c.*, s.name as student_name from student_contract c join student s on s.id=c.student_id
     where c.org_id=$1 and c.id=$2 and s.parent_user_id=$3 limit 1`,
    [orgId, contractId, userId],
  );
  if (!rows[0]) throw new ForbiddenError('SCOPE_DENIED', '只能查看/签署本人孩子的合同');
  return rows[0];
}

export function registerParentRoutes(app: FastifyInstance) {
  app.get('/api/parent/overview', { preHandler: app.authenticate }, async (req) => {
    const data = await parentOverview(req.auth);
    return { ...data, generatedAt: new Date().toISOString() };
  });

  app.get('/api/parent/contracts', { preHandler: app.authenticate }, async (req) => {
    const rows = await query<any>(
      `select c.id, c.title, c.total_amount, c.total_lessons, c.start_date, c.end_date,
              c.status, c.signed_at, c.signed_by, c.terms, s.name as student_name, s.id as student_id
       from student_contract c join student s on s.id=c.student_id
       where c.org_id=$1 and s.parent_user_id=$2 order by c.created_at desc`,
      [req.auth.orgId, req.auth.userId],
    );
    return {
      items: rows.map((c) => ({
        id: c.id,
        studentId: c.student_id,
        studentName: c.student_name,
        title: c.title,
        totalAmount: Number(c.total_amount),
        totalLessons: Number(c.total_lessons),
        startDate: c.start_date,
        endDate: c.end_date,
        status: c.status,
        signedAt: c.signed_at,
        signedBy: c.signed_by,
        terms: c.terms,
      })),
      boundary: '线上签署为落库留痕；第三方 CA 电子签章属于外部依赖',
    };
  });

  app.post('/api/parent/contracts/:id/sign', { preHandler: app.authenticate }, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const c = await ownContract(req.auth.userId, req.auth.orgId, id);
    if (!['draft', 'signed'].includes(c.status)) throw new ConflictError(`合同当前状态（${c.status}）不能签署`);
    if (c.status === 'signed') {
      return { ok: true, id, status: 'signed', signedAt: c.signed_at, signedBy: c.signed_by, replayed: true };
    }
    const signedAt = new Date().toISOString();
    const signedBy = `${req.auth.name}（家长线上签署）`;
    await query(`update student_contract set status='signed', signed_at=$1, signed_by=$2 where id=$3 and org_id=$4`, [
      signedAt,
      signedBy,
      id,
      req.auth.orgId,
    ]);
    return { ok: true, id, status: 'signed', signedAt, signedBy };
  });

  app.get('/api/parent/contracts/:id', { preHandler: app.authenticate }, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const c = await ownContract(req.auth.userId, req.auth.orgId, id);
    if (!c) throw new NotFoundError('合同不存在');
    return {
      id: c.id,
      studentName: c.student_name,
      title: c.title,
      totalAmount: Number(c.total_amount),
      totalLessons: Number(c.total_lessons),
      startDate: c.start_date,
      endDate: c.end_date,
      status: c.status,
      signedAt: c.signed_at,
      signedBy: c.signed_by,
      terms: c.terms,
      downloadable: true,
    };
  });
}
