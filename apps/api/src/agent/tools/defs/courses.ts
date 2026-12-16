import { z } from 'zod';
import { ToolError } from '../../../shared/errors';
import type { ToolDefinition } from '../types';
import { outcome, t } from '../types';
import { courseListCard } from '../../cards/builders';

const list: ToolDefinition = {
  name: 'course.list',
  description: '查询机构课程列表。用户问有哪些课程、课程安排、课程价格时使用。',
  input: z.object({
    status: z.enum(['active', 'archived']).optional(),
    keyword: z.string().max(30).optional(),
  }),
  permission: 'course:read',
  resource: 'course',
  risk: 'read',
  allowedScopes: ['org', 'campus', 'own', 'class', 'self'],
  async handler(ctx, args) {
    const params: unknown[] = [ctx.auth.orgId];
    let where = `org_id=$1`;
    if (args.status) {
      params.push(args.status);
      where += ` and status=$${params.length}`;
    } else {
      where += ` and status='active'`;
    }
    if (args.keyword) {
      params.push(`%${args.keyword}%`);
      where += ` and name ilike $${params.length}`;
    }
    const rows = await ctx.tx.query<any>(
      `select id, name, category, price, duration_min, status from course where ${where} order by name limit 50`,
      params,
    );
    if (!rows.length) {
      return outcome('当前没有符合条件的课程。', [], 'course', [t('course', 0)], { after: { count: 0 } });
    }
    return outcome(
      `共 ${rows.length} 门课程：${rows.map((r) => `${r.name}（¥${Number(r.price)}）`).join('、')}。`,
      [courseListCard(rows, rows.length)],
      'course',
      [t('course', rows.length)],
      { after: { count: rows.length } },
    );
  },
};

const create: ToolDefinition = {
  name: 'course.create',
  description: '新建课程。用户说新建课程、新增课程、加一门课时使用。',
  input: z.object({
    name: z.string().min(2).max(40),
    category: z.string().max(20).optional(),
    price: z.number().min(0).max(1000000),
    durationMin: z.number().int().min(15).max(240).optional(),
  }),
  permission: 'course:create',
  resource: 'course',
  risk: 'low',
  allowedScopes: ['org', 'campus'],
  async handler(ctx, args) {
    const exists = await ctx.tx.query<{ id: string }>(
      `select id from course where org_id=$1 and name=$2 limit 1`,
      [ctx.auth.orgId, args.name],
    );
    if (exists.length) throw new ToolError('CONFLICT', `课程「${args.name}」已存在`);
    const rows = await ctx.tx.query<any>(
      `insert into course (org_id, name, category, price, duration_min)
       values ($1,$2,$3,$4,$5)
       returning id, name, category, price, duration_min, status`,
      [ctx.auth.orgId, args.name, args.category ?? null, args.price, args.durationMin ?? 60],
    );
    return outcome(
      `已新建课程「${rows[0].name}」，价格 ¥${Number(rows[0].price)}，时长 ${rows[0].duration_min} 分钟。`,
      [courseListCard(rows, 1, '课程已创建')],
      'course',
      [t('course', 1, 'write')],
      { resourceId: rows[0].id, after: { name: rows[0].name, price: Number(rows[0].price) } },
    );
  },
};

export const courseTools: ToolDefinition[] = [list, create];
