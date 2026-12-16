import { z } from 'zod';
import type { ToolDefinition } from '../types';
import { outcome, t } from '../types';
import { reportCard } from '../../cards/builders';
import { businessSummary, saveSnapshot } from '../../../modules/reports/repository';
import { campusById } from '../helpers';
import { ForbiddenError } from '../../../shared/errors';

const summary: ToolDefinition = {
  name: 'report.business_summary',
  description:
    '生成招生经营报表。用户要报表、招生情况、签约/试听/签到统计时使用。只返回聚合指标，不返回学员个人信息。',
  input: z.object({
    period: z.object({ start: z.string(), end: z.string() }),
    campusId: z.string().uuid().optional(),
    metrics: z.array(z.enum(['leads', 'trials', 'attendance', 'conversions', 'revenue'])).optional(),
  }),
  permission: 'report:read',
  resource: 'report',
  risk: 'read',
  allowedScopes: ['org', 'campus'],
  async handler(ctx, args) {
    let campusId = args.campusId ?? null;
    if (ctx.auth.scope === 'campus') {
      if (campusId && !ctx.auth.campusIds.includes(campusId)) {
        throw new ForbiddenError('SCOPE_DENIED', '你当前只管辖自己的校区，无法查看该校区报表');
      }
      if (!campusId && ctx.auth.campusIds.length === 1) campusId = ctx.auth.campusIds[0];
      if (!campusId) campusId = null;
    }
    let scopeName = '全机构';
    if (campusId) {
      const c = await campusById(ctx.tx, ctx.auth.orgId, campusId);
      scopeName = c?.name ?? '指定校区';
    } else if (ctx.auth.scope === 'campus') {
      const names: string[] = [];
      for (const id of ctx.auth.campusIds) {
        const c = await campusById(ctx.tx, ctx.auth.orgId, id);
        if (c) names.push(c.name);
      }
      scopeName = names.join(' + ');
    }
    const metrics = await businessSummary(ctx.tx, ctx.auth, {
      start: args.period.start,
      end: args.period.end,
      campusId,
      scopeName,
    });
    const snapshotId = await saveSnapshot(ctx.tx, ctx.auth, {
      start: args.period.start,
      end: args.period.end,
      campusId,
      metrics,
      sessionId: ctx.sessionId,
    });
    const revenue = metrics.revenue.toLocaleString('zh-CN');
    return outcome(
      `${metrics.period.start} 至 ${metrics.period.end}，${scopeName}：新增线索 ${metrics.leads}，试听 ${metrics.trials}，到访率 ${metrics.attendanceRate}%，签约 ${metrics.conversions} 人，首期金额 ¥${revenue}。`,
      [reportCard(metrics, snapshotId)],
      'report',
      [t('report_snapshot', 1, 'cache_write'), t('lead', metrics.leads), t('trial', metrics.trials), t('student', metrics.conversions)],
      {
        resourceId: snapshotId,
        after: { ...metrics },
        result: { snapshotId },
      },
    );
  },
};

export const reportTools: ToolDefinition[] = [summary];
