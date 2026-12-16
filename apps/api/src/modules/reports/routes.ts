import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ForbiddenError } from '../../shared/errors';
import type { AuthContext } from '../../shared/permissions';
import { query } from '../../db/client';
import { shanghaiParts, pad2 } from '../../shared/text';
import { businessSummary } from './repository';
import { campusById } from '../../agent/tools/helpers';

type Period = 'day' | 'week' | 'month';

function ymd(y: number, m: number, d: number): string {
  return `${y}-${pad2(m)}-${pad2(d)}`;
}

export function periodRange(period: Period, anchor?: string): { start: string; end: string; label: string } {
  let base = shanghaiParts();
  if (anchor && /^\d{4}-\d{2}-\d{2}$/.test(anchor)) {
    const [y, m, d] = anchor.split('-').map(Number);
    base = { ...base, y, m, d };
  }
  if (period === 'day') {
    const day = ymd(base.y, base.m, base.d);
    return { start: day, end: day, label: `${day} 日报` };
  }
  if (period === 'week') {
    const dt = new Date(Date.UTC(base.y, base.m - 1, base.d));
    const dow = (dt.getUTCDay() + 6) % 7;
    const startMs = dt.getTime() - dow * 86400000;
    const start = new Date(startMs);
    const end = new Date(startMs + 6 * 86400000);
    return {
      start: ymd(start.getUTCFullYear(), start.getUTCMonth() + 1, start.getUTCDate()),
      end: ymd(end.getUTCFullYear(), end.getUTCMonth() + 1, end.getUTCDate()),
      label: `本周（${ymd(start.getUTCFullYear(), start.getUTCMonth() + 1, start.getUTCDate())} 起）周报`,
    };
  }
  const first = new Date(Date.UTC(base.y, base.m - 1, 1));
  const last = new Date(Date.UTC(base.y, base.m, 0));
  return {
    start: ymd(first.getUTCFullYear(), first.getUTCMonth() + 1, first.getUTCDate()),
    end: ymd(last.getUTCFullYear(), last.getUTCMonth() + 1, last.getUTCDate()),
    label: `${base.y}年${base.m}月月报`,
  };
}

async function resolveCampus(auth: AuthContext, campusId?: string | null): Promise<string | null> {
  if (auth.scope !== 'campus') return campusId ?? null;
  if (campusId) {
    if (!auth.campusIds.includes(campusId)) {
      throw new ForbiddenError('SCOPE_DENIED', '你只能查看所辖校区的报表');
    }
    return campusId;
  }
  return auth.campusIds[0] ?? null;
}

function csvCell(v: unknown): string {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function toCsv(headers: string[], rows: unknown[][]): string {
  return '\ufeff' + [headers, ...rows].map((r) => r.map(csvCell).join(',')).join('\n');
}

export function registerReportRoutes(app: FastifyInstance) {
  app.get('/api/reports/summary', { preHandler: app.authenticate }, async (req) => {
    if (!req.auth.permissions.has('report:read')) {
      throw new ForbiddenError('PERM_DENIED', '缺少权限 report:read', { permission: 'report:read' });
    }
    const qs = z
      .object({
        period: z.enum(['day', 'week', 'month']).default('month'),
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        campusId: z.string().uuid().optional(),
      })
      .parse(req.query ?? {});
    const range = periodRange(qs.period, qs.date);
    const campusId = await resolveCampus(req.auth, qs.campusId);
    let scopeName = '全机构';
    if (campusId) {
      const c = await campusById({ query }, req.auth.orgId, campusId);
      scopeName = c?.name ?? '指定校区';
    }
    const metrics = await businessSummary({ query }, req.auth, {
      start: range.start,
      end: range.end,
      campusId,
      scopeName,
    });
    const snapshots = await query<any>(
      `select id, period_type, period_start, period_end, created_at from report_snapshot
       where org_id=$1 order by created_at desc limit 10`,
      [req.auth.orgId],
    );
    return {
      label: range.label,
      period: qs.period,
      scopeName,
      metrics,
      snapshots: snapshots.map((s) => ({
        id: s.id,
        periodType: s.period_type,
        periodStart: s.period_start,
        periodEnd: s.period_end,
        createdAt: s.created_at,
      })),
    };
  });

  app.get('/api/reports/export.csv', { preHandler: app.authenticate }, async (req, reply) => {
    if (!req.auth.permissions.has('report:read')) {
      throw new ForbiddenError('PERM_DENIED', '缺少权限 report:read', { permission: 'report:read' });
    }
    const qs = z
      .object({
        period: z.enum(['day', 'week', 'month']).default('month'),
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        campusId: z.string().uuid().optional(),
      })
      .parse(req.query ?? {});
    const range = periodRange(qs.period, qs.date);
    const campusId = await resolveCampus(req.auth, qs.campusId);
    let scopeName = '全机构';
    if (campusId) {
      const c = await campusById({ query }, req.auth.orgId, campusId);
      scopeName = c?.name ?? '指定校区';
    }
    const m = await businessSummary({ query }, req.auth, {
      start: range.start,
      end: range.end,
      campusId,
      scopeName,
    });
    const csv = toCsv(
      ['周期类型', '开始', '结束', '范围', '新增线索', '试听', '到访', '未到访', '签约', '首期金额', '到访率%', '转化率%'],
      [[qs.period, m.period.start, m.period.end, m.scopeName, m.leads, m.trials, m.attended, m.noShow, m.conversions, m.revenue, m.attendanceRate, m.conversionRate]],
    );
    reply
      .header('Content-Type', 'text/csv; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="report-${qs.period}-${m.period.start}.csv"`);
    return reply.send(csv);
  });

  app.get('/api/audit/export.csv', { preHandler: app.authenticate }, async (req, reply) => {
    if (!req.auth.permissions.has('audit:read')) {
      throw new ForbiddenError('PERM_DENIED', '缺少权限 audit:read', { permission: 'audit:read' });
    }
    const qs = z
      .object({
        decision: z.enum(['allow', 'deny']).optional(),
        action: z.string().max(50).optional(),
        dateFrom: z.string().optional(),
        dateTo: z.string().optional(),
      })
      .parse(req.query ?? {});
    const params: unknown[] = [req.auth.orgId];
    const where = [`a.org_id=$1`];
    if (req.auth.scope === 'campus') {
      params.push(`{${req.auth.campusIds.join(',')}}`);
      where.push(
        `a.actor_user_id in (select ur.user_id from user_role ur where ur.org_id=$1 and ur.campus_ids && $${params.length}::uuid[])`,
      );
    }
    if (qs.decision) {
      params.push(qs.decision);
      where.push(`a.decision=$${params.length}`);
    }
    if (qs.action) {
      params.push(`%${qs.action}%`);
      where.push(`a.action ilike $${params.length}`);
    }
    if (qs.dateFrom) {
      params.push(qs.dateFrom);
      where.push(`a.created_at >= $${params.length}`);
    }
    if (qs.dateTo) {
      params.push(qs.dateTo);
      where.push(`a.created_at <= $${params.length}`);
    }
    const rows = await query<any>(
      `select a.id, a.created_at, u.name as actor_name, a.actor_role, a.action, a.resource_type,
              a.resource_id, a.decision, a.reason, a.request_id
       from audit_log a left join app_user u on u.id=a.actor_user_id
       where ${where.join(' and ')} order by a.created_at desc limit 5000`,
      params,
    );
    const csv = toCsv(
      ['ID', '时间', '操作人', '角色', '动作', '资源类型', '资源ID', '结果', '原因', 'requestId'],
      rows.map((r) => [
        r.id,
        r.created_at,
        r.actor_name ?? '系统',
        r.actor_role ?? '',
        r.action,
        r.resource_type,
        r.resource_id ?? '',
        r.decision,
        r.reason ?? '',
        r.request_id ?? '',
      ]),
    );
    reply
      .header('Content-Type', 'text/csv; charset=utf-8')
      .header('Content-Disposition', 'attachment; filename="audit-log.csv"');
    return reply.send(csv);
  });
}
