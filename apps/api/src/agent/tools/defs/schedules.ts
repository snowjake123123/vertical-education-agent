import { z } from 'zod';
import { ToolError } from '../../../shared/errors';
import type { ToolDefinition } from '../types';
import { outcome, t } from '../types';
import { scheduleListCard } from '../../cards/builders';
import { classById } from '../helpers';
import { formatDateTime } from '../../../shared/text';

const SELECT = `
  select s.id, s.start_at, s.end_at, s.room, s.status, s.note,
         cg.name as class_name, co.name as course_name, te.name as teacher_name, ca.name as campus_name
  from class_schedule s
  join class_group cg on cg.id = s.class_group_id
  join course co on co.id = s.course_id
  left join app_user te on te.id = s.teacher_id
  left join campus ca on ca.id = s.campus_id`;

const list: ToolDefinition = {
  name: 'schedule.list',
  description: '查询班级排课与课表。用户说课表、排课、今天的课、明天的课时使用。',
  input: z.object({
    dateFrom: z.string().datetime({ offset: true }).optional(),
    dateTo: z.string().datetime({ offset: true }).optional(),
    classGroupId: z.string().uuid().optional(),
    teacherId: z.string().uuid().optional(),
    mineOnly: z.boolean().optional(),
  }),
  permission: 'schedule:read',
  resource: 'schedule',
  risk: 'read',
  allowedScopes: ['org', 'campus', 'own', 'class'],
  async handler(ctx, args) {
    const params: unknown[] = [ctx.auth.orgId];
    const where = [`s.org_id=$1`];
    if (ctx.auth.scope === 'campus') {
      params.push(`{${ctx.auth.campusIds.join(',')}}`);
      where.push(`s.campus_id = any($${params.length}::uuid[])`);
    }
    if (ctx.auth.scope === 'class') {
      params.push(ctx.auth.userId);
      where.push(`s.teacher_id = $${params.length}`);
    }
    if (ctx.auth.scope === 'own') {
      params.push(ctx.auth.userId);
      where.push(`(s.teacher_id = $${params.length} or s.created_by = $${params.length})`);
    }
    if (args.mineOnly || ctx.auth.roleKey === 'teacher') {
      params.push(ctx.auth.userId);
      where.push(`s.teacher_id = $${params.length}`);
    }
    if (args.classGroupId) {
      params.push(args.classGroupId);
      where.push(`s.class_group_id = $${params.length}`);
    }
    if (args.teacherId) {
      params.push(args.teacherId);
      where.push(`s.teacher_id = $${params.length}`);
    }
    if (args.dateFrom) {
      params.push(args.dateFrom);
      where.push(`s.start_at >= $${params.length}`);
    }
    if (args.dateTo) {
      params.push(args.dateTo);
      where.push(`s.start_at <= $${params.length}`);
    }
    if (!args.dateFrom) where.push(`s.start_at >= now() - interval '1 day'`);
    const rows = await ctx.tx.query<any>(`${SELECT} where ${where.join(' and ')} order by s.start_at asc limit 50`, params);
    if (!rows.length) {
      return outcome('当前没有符合条件的排课。', [], 'schedule', [t('class_schedule', 0)], { after: { count: 0 } });
    }
    return outcome(
      `共 ${rows.length} 节课，最近一节：${rows[0].class_name} ${formatDateTime(rows[0].start_at)}。`,
      [scheduleListCard(rows, rows.length)],
      'schedule',
      [t('class_schedule', rows.length)],
      { after: { count: rows.length } },
    );
  },
};

const create: ToolDefinition = {
  name: 'schedule.create',
  description: '为班级新增一节课（排课）。用户说排课、安排一节课、加节课时使用。',
  input: z.object({
    classGroupId: z.string().uuid(),
    startAt: z.string().datetime({ offset: true }),
    endAt: z.string().datetime({ offset: true }).optional(),
    room: z.string().max(30).optional(),
    note: z.string().max(200).optional(),
    teacherId: z.string().uuid().optional(),
  }),
  permission: 'schedule:create',
  resource: 'schedule',
  risk: 'low',
  allowedScopes: ['org', 'campus'],
  async handler(ctx, args) {
    const klass = await classById(ctx.tx, ctx.auth.orgId, args.classGroupId);
    if (!klass) throw new ToolError('VALIDATION_FAILED', '班级不存在');
    const start = new Date(args.startAt);
    const end = args.endAt
      ? new Date(args.endAt)
      : new Date(start.getTime() + (klass.duration_min ?? 60) * 60000);
    if (Number.isNaN(start.getTime()) || end.getTime() <= start.getTime()) {
      throw new ToolError('VALIDATION_FAILED', '结束时间必须晚于开始时间');
    }
    const teacherId = args.teacherId ?? klass.teacher_id;
    if (teacherId) {
      const clash = await ctx.tx.query<{ id: string }>(
        `select id from class_schedule
         where org_id=$1 and teacher_id=$2 and status='scheduled'
           and start_at < $4 and end_at > $3 limit 1`,
        [ctx.auth.orgId, teacherId, start.toISOString(), end.toISOString()],
      );
      if (clash.length) throw new ToolError('CONFLICT', '该老师在此时段已有排课');
    }
    const rows = await ctx.tx.query<any>(
      `insert into class_schedule (org_id, campus_id, class_group_id, course_id, teacher_id,
         start_at, end_at, room, status, note, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,'scheduled',$9,$10)
       returning id`,
      [
        ctx.auth.orgId,
        klass.campus_id,
        klass.id,
        klass.course_id,
        teacherId,
        start.toISOString(),
        end.toISOString(),
        args.room ?? null,
        args.note ?? null,
        ctx.auth.userId,
      ],
    );
    const full = await ctx.tx.query<any>(`${SELECT} where s.id=$1`, [rows[0].id]);
    return outcome(
      `已为${klass.name}排课：${formatDateTime(start.toISOString())}${args.room ? `，教室 ${args.room}` : ''}。`,
      [scheduleListCard(full, 1, '排课成功')],
      'schedule',
      [t('class_schedule', 1, 'write')],
      {
        resourceId: rows[0].id,
        after: { className: klass.name, startAt: start.toISOString(), endAt: end.toISOString(), room: args.room ?? null },
      },
    );
  },
};

export const scheduleTools: ToolDefinition[] = [list, create];
