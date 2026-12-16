import { z } from 'zod';
import { ToolError } from '../../../shared/errors';
import type { ToolDefinition } from '../types';
import { outcome, t } from '../types';
import { commentListCard } from '../../cards/builders';
import { Params, scopeFragment } from '../../../shared/scope-sql';
import { insertNotification } from '../../../modules/tasks/repository';
import { notifyWebhook } from '../../../modules/push/webhook';

const SELECT = `
  select c.id, c.kind, c.score, c.content, c.visible_to_parent, c.created_at,
         s.id as student_id, s.name as student_name, s.parent_user_id,
         te.name as teacher_name
  from student_comment c
  join student s on s.id = c.student_id
  left join app_user te on te.id = c.teacher_id`;

const list: ToolDefinition = {
  name: 'comment.list',
  description: '查看学员点评与试听反馈。老师看任教班级，家长只看自己孩子。用户说点评、学习反馈时使用。',
  input: z.object({
    studentId: z.string().uuid().optional(),
    studentName: z.string().max(30).optional(),
    limit: z.number().int().min(1).max(50).optional(),
  }),
  permission: 'comment:read',
  resource: 'comment',
  risk: 'read',
  allowedScopes: ['org', 'campus', 'own', 'class', 'self'],
  async handler(ctx, args) {
    const p = new Params();
    const where = [scopeFragment('student', 's', ctx.auth, p)];
    if (ctx.auth.scope === 'self') where.push(`c.visible_to_parent = true`);
    if (args.studentId) where.push(`c.student_id = ${p.add(args.studentId)}`);
    if (args.studentName) where.push(`s.name ilike ${p.add(`%${args.studentName}%`)}`);
    const limit = args.limit ?? 20;
    const rows = await ctx.tx.query<any>(
      `${SELECT} where ${where.join(' and ')} order by c.created_at desc limit ${p.add(limit)}`,
      p.values,
    );
    if (!rows.length) {
      return outcome('暂时没有可查看的点评记录。', [], 'comment', [t('student_comment', 0)], { after: { count: 0 } });
    }
    return outcome(
      `共 ${rows.length} 条点评，最近一条来自${rows[0].teacher_name ?? '老师'}：${rows[0].content.slice(0, 40)}。`,
      [commentListCard(rows, rows.length)],
      'comment',
      [t('student_comment', rows.length)],
      { after: { count: rows.length } },
    );
  },
};

const create: ToolDefinition = {
  name: 'comment.create',
  description: '老师为学员填写点评/试听反馈，可对家长可见。用户说写点评、填写反馈时使用。',
  input: z.object({
    studentId: z.string().uuid().optional(),
    studentName: z.string().max(30).optional(),
    content: z.string().min(2).max(500),
    kind: z.enum(['trial', 'class', 'monthly', 'general']).optional(),
    score: z.number().int().min(1).max(5).optional(),
    visibleToParent: z.boolean().optional(),
    trialId: z.string().uuid().optional(),
  }),
  permission: 'comment:create',
  resource: 'comment',
  risk: 'low',
  allowedScopes: ['org', 'campus', 'class'],
  async handler(ctx, args) {
    const p = new Params();
    const where = [scopeFragment('student', 's', ctx.auth, p)];
    if (args.studentId) where.push(`s.id = ${p.add(args.studentId)}`);
    if (args.studentName) where.push(`s.name ilike ${p.add(`%${args.studentName}%`)}`);
    if (!args.studentId && !args.studentName) {
      throw new ToolError('VALIDATION_FAILED', '请指定要点评的学员');
    }
    const students = await ctx.tx.query<any>(
      `select s.id, s.name, s.parent_user_id from student s where ${where.join(' and ')} order by s.name limit 5`,
      p.values,
    );
    if (!students.length) throw new ToolError('SCOPE_DENIED', '这个学员不在你的任教/管理范围内');
    if (students.length > 1 && !args.studentId) {
      throw new ToolError('VALIDATION_FAILED', `匹配到多名学员（${students.map((s) => s.name).join('、')}），请指定姓名`);
    }
    const student = students[0];
    const visible = args.visibleToParent ?? true;
    const rows = await ctx.tx.query<any>(
      `insert into student_comment (org_id, student_id, trial_id, teacher_id, kind, score, content, visible_to_parent)
       values ($1,$2,$3,$4,$5,$6,$7,$8)
       returning id, kind, score, content, visible_to_parent, created_at`,
      [
        ctx.auth.orgId,
        student.id,
        args.trialId ?? null,
        ctx.auth.userId,
        args.kind ?? 'class',
        args.score ?? null,
        args.content,
        visible,
      ],
    );
    if (visible && student.parent_user_id) {
      await insertNotification(ctx.tx, {
        orgId: ctx.auth.orgId,
        userId: student.parent_user_id,
        kind: 'system',
        title: '老师新点评',
        body: `${student.name}：${args.content.slice(0, 80)}`,
        payload: { studentId: student.id, commentId: rows[0].id },
        dedupeKey: `comment:${rows[0].id}:parent`,
      });
      notifyWebhook(ctx.auth.orgId, `【老师点评】${student.name}：${args.content.slice(0, 80)}`);
    }
    const full = await ctx.tx.query<any>(`${SELECT} where c.id=$1`, [rows[0].id]);
    return outcome(
      `已为${student.name}写入点评${args.score ? `（${args.score} 分）` : ''}${visible ? '，家长端可见' : '，仅内部可见'}。`,
      [commentListCard(full, 1, '点评已保存')],
      'comment',
      [t('student_comment', 1, 'write'), t('notification', visible && student.parent_user_id ? 1 : 0, 'write')],
      {
        resourceId: rows[0].id,
        after: { studentName: student.name, score: args.score ?? null, visibleToParent: visible },
      },
    );
  },
};

export const commentTools: ToolDefinition[] = [list, create];
