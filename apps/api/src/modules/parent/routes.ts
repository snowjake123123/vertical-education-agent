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
    const qs = z.object({ studentId: z.string().uuid().optional() }).parse(req.query ?? {});
    let studentId = qs.studentId ?? null;
    if (studentId) {
      const own = await query<any>(`select id from student where org_id=$1 and id=$2 and parent_user_id=$3`, [
        req.auth.orgId,
        studentId,
        req.auth.userId,
      ]);
      if (!own[0]) throw new ForbiddenError('SCOPE_DENIED', '只能查看本人孩子的数据');
    } else {
      // 未显式指定时沿用家长最近一次切换的孩子
      const pref = await query<any>(`select active_student_id from app_user where id=$1`, [req.auth.userId]);
      const active = pref[0]?.active_student_id ?? null;
      if (active) {
        const own = await query<any>(`select id from student where org_id=$1 and id=$2 and parent_user_id=$3`, [
          req.auth.orgId,
          active,
          req.auth.userId,
        ]);
        if (own[0]) studentId = active;
      }
    }
    const data = await parentOverview(req.auth, studentId);
    return { ...data, activeStudentId: studentId, generatedAt: new Date().toISOString() };
  });

  // 多孩绑定与切换
  app.get('/api/parent/children', { preHandler: app.authenticate }, async (req) => {
    const rows = await query<any>(
      `select s.id, s.name, s.status, s.parent_phone, s.class_group_id,
              cg.name as class_name, co.name as course_name, ca.name as campus_name
       from student s
       left join class_group cg on cg.id=s.class_group_id
       left join course co on co.id=cg.course_id
       left join campus ca on ca.id=s.campus_id
       where s.org_id=$1 and s.parent_user_id=$2 order by s.created_at`,
      [req.auth.orgId, req.auth.userId],
    );
    const pref = await query<any>(`select active_student_id from app_user where id=$1`, [req.auth.userId]);
    const stored = pref[0]?.active_student_id ?? null;
    const activeStudentId = stored && rows.some((r) => r.id === stored) ? stored : (rows[0]?.id ?? null);
    return {
      items: rows,
      activeStudentId,
      boundary: '绑定使用家长手机号 + 学员姓名校验；短信验证码/实名通道未配置（sandbox），绑定失败需机构人工核验',
    };
  });

  app.post('/api/parent/children/bind', { preHandler: app.authenticate }, async (req) => {
    const body = z
      .object({ phone: z.string().regex(/^1[3-9]\d{9}$/), name: z.string().min(1).max(30) })
      .parse(req.body ?? {});
    const rows = await query<any>(
      `select id, name, parent_user_id from student where org_id=$1 and parent_phone=$2 and name=$3 order by created_at limit 1`,
      [req.auth.orgId, body.phone, body.name],
    );
    const student = rows[0];
    if (!student) throw new NotFoundError('未找到匹配的在读学员，请核对手机号与学员姓名或联系机构');
    if (student.parent_user_id && student.parent_user_id !== req.auth.userId) {
      throw new ConflictError('该学员已被其他家长账号绑定，请联系机构处理');
    }
    if (student.parent_user_id === req.auth.userId) {
      return { ok: true, studentId: student.id, studentName: student.name, replayed: true };
    }
    await query(`update student set parent_user_id=$1, updated_at=now() where id=$2 and org_id=$3`, [
      req.auth.userId,
      student.id,
      req.auth.orgId,
    ]);
    await query(`update app_user set active_student_id=$1 where id=$2`, [student.id, req.auth.userId]);
    return { ok: true, studentId: student.id, studentName: student.name, replayed: false };
  });

  app.post('/api/parent/active-child', { preHandler: app.authenticate }, async (req) => {
    const { studentId } = z.object({ studentId: z.string().uuid() }).parse(req.body ?? {});
    const rows = await query<any>(`select id, name from student where org_id=$1 and id=$2 and parent_user_id=$3`, [
      req.auth.orgId,
      studentId,
      req.auth.userId,
    ]);
    if (!rows[0]) throw new ForbiddenError('SCOPE_DENIED', '只能切换到本人孩子');
    await query(`update app_user set active_student_id=$1 where id=$2`, [studentId, req.auth.userId]);
    return { ok: true, activeStudentId: studentId, studentName: rows[0].name };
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
