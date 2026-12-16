import { z } from 'zod';
import type { ToolDefinition } from '../types';
import { outcome, t } from '../types';
import {
  taskCompletedCard,
  taskCreatedCard,
  taskListCard,
  STATUS_LABEL,
} from '../../cards/builders';
import {
  completeTask,
  createTask,
  ensureTaskSession,
  getTask,
  insertNotification,
  insertTaskEvent,
  listTasks,
} from '../../../modules/tasks/repository';
import { getMember } from '../../../modules/members/repository';
import { ToolError } from '../../../shared/errors';
import { formatDateTime } from '../../../shared/text';
import { pickCampusId } from '../helpers';
import { notifyWebhook } from '../../../modules/push/webhook';

const create: ToolDefinition = {
  name: 'task.create',
  description: '创建并分派任务。用户说安排任务、让某人做某事、派给某人时使用。高风险，需要确认。',
  input: z.object({
    title: z.string().min(2).max(80),
    assigneeUserId: z.string().uuid(),
    description: z.string().max(500).optional(),
    dueAt: z.string().datetime({ offset: true }).optional(),
    priority: z.enum(['high', 'medium', 'low']).optional(),
    type: z.enum(['followup', 'trial_invite', 'report', 'ops', 'other']).optional(),
  }),
  permission: 'task:create',
  resource: 'task',
  risk: 'high',
  allowedScopes: ['org', 'campus'],
  async prepare(args) {
    const { plain } = await import('../../../db/client');
    const rows = await plain.query<{ name: string; role_name: string }>(
      `select u.name, r.name as role_name from app_user u
       join user_role ur on ur.user_id=u.id join app_role r on r.id=ur.role_id
       where u.id=$1 limit 1`,
      [args.assigneeUserId],
    );
    const target = rows[0];
    return {
      summary: `创建任务「${args.title}」，分派给 ${target?.name ?? '指定成员'}${target ? `（${target.role_name}）` : ''}${args.dueAt ? `，截止 ${formatDateTime(args.dueAt)}` : ''}`,
      impact: '将写入 task / task_event / agent_session / notification 各 1 条，并生成责任人任务会话',
    };
  },
  async handler(ctx, args) {
    const member = await getMember(ctx.tx, ctx.auth.orgId, args.assigneeUserId);
    if (!member) throw new ToolError('VALIDATION_FAILED', '责任人不存在或已停用');
    if (args.assigneeUserId !== ctx.auth.userId && !ctx.auth.permissions.has('task:assign')) {
      throw new ToolError('PERM_DENIED', '当前角色不能把任务分派给他人');
    }
    const campusId = await pickCampusId(ctx.tx, ctx.auth);
    const task = await createTask(ctx.tx, ctx.auth, { ...args, campusId });
    await insertTaskEvent(ctx.tx, ctx.auth.orgId, task.id, ctx.auth.userId, 'created', {
      via: 'agent',
      assignee: member.name,
    });
    const sessionId = await ensureTaskSession(ctx.tx, ctx.auth.orgId, args.assigneeUserId, task.id, task.title);
    const card = taskCreatedCard(task, sessionId);
    await ctx.tx.query(
      `insert into agent_message (org_id, session_id, role, content, cards) values ($1,$2,'assistant',$3,$4)`,
      [
        ctx.auth.orgId,
        sessionId,
        `你收到一个新任务：${task.title}${task.due_at ? `，截止 ${formatDateTime(task.due_at)}` : ''}。`,
        JSON.stringify([card]),
      ],
    );
    await insertNotification(ctx.tx, {
      orgId: ctx.auth.orgId,
      userId: task.assignee_user_id,
      kind: 'task_assigned',
      title: '新任务',
      body: task.title,
      payload: { taskId: task.id, sessionId },
      dedupeKey: `task:${task.id}:assigned`,
    });
    notifyWebhook(
      ctx.auth.orgId,
      `【新任务】${member.name}：${task.title}${task.due_at ? `，截止 ${formatDateTime(task.due_at)}` : ''}`,
    );
    return outcome(
      `已创建任务「${task.title}」并分派给${member.name}${task.due_at ? `，截止 ${formatDateTime(task.due_at)}` : ''}，已生成任务会话并发送通知。`,
      [card],
      'task',
      [
        t('task', 1, 'write'),
        t('task_event', 1, 'write'),
        t('agent_session', 1, 'write'),
        t('agent_message', 1, 'write'),
        t('notification', 1, 'write'),
      ],
      {
        resourceId: task.id,
        after: { title: task.title, assignee: member.name, dueAt: task.due_at, sessionId },
        result: { taskId: task.id, sessionId, title: task.title },
      },
    );
  },
};

const list: ToolDefinition = {
  name: 'task.list',
  description: '查询任务与待办。用户说我的任务、今天任务、待办时使用。',
  input: z.object({
    status: z.enum(['pending', 'in_progress', 'done', 'cancelled']).optional(),
    scope: z.enum(['mine', 'created', 'all']).optional(),
    overdue: z.boolean().optional(),
    openOnly: z.boolean().optional(),
  }),
  permission: 'task:read',
  resource: 'task',
  risk: 'read',
  allowedScopes: ['org', 'campus', 'own', 'class'],
  async handler(ctx, args) {
    const defaultScope = ctx.auth.scope === 'own' || ctx.auth.scope === 'class' ? 'mine' : 'all';
    let rows = await listTasks(ctx.tx, ctx.auth, {
      status: args.status,
      scope: args.scope ?? defaultScope,
      overdue: args.overdue,
    });
    if (args.openOnly ?? (!args.status && args.scope !== 'created')) {
      rows = rows.filter((r) => r.status === 'pending' || r.status === 'in_progress');
    }
    if (!rows.length) {
      return outcome('当前没有待处理的任务。', [], 'task', [t('task', 0)], { after: { count: 0 } });
    }
    const overdue = rows.filter((r) => r.overdue).length;
    return outcome(
      `共 ${rows.length} 条任务${overdue ? `，其中 ${overdue} 条已逾期` : ''}。最近一条：${rows[0].title}（${STATUS_LABEL[rows[0].status] ?? rows[0].status}）。`,
      [taskListCard(rows)],
      'task',
      [t('task', rows.length)],
      { after: { count: rows.length, overdue } },
    );
  },
};

const complete: ToolDefinition = {
  name: 'task.complete',
  description: '完成本人负责的任务并回写结果。用户说任务做完了、完成了时使用。',
  input: z.object({
    taskId: z.string().uuid(),
    resultNote: z.string().max(300).optional(),
  }),
  permission: 'task:update',
  resource: 'task',
  risk: 'low',
  allowedScopes: ['org', 'campus', 'own', 'class'],
  async handler(ctx, args) {
    const before = await getTask(ctx.tx, ctx.auth, args.taskId);
    if (!before) throw new ToolError('SCOPE_DENIED', '这个任务不在你的数据范围内');
    if (before.assignee_user_id !== ctx.auth.userId) {
      throw new ToolError('PERM_DENIED', '只有任务责任人可以完成任务');
    }
    const task = await completeTask(ctx.tx, ctx.auth, args.taskId, args.resultNote ?? '已完成');
    if (!task) throw new ToolError('PERM_DENIED', '只有任务责任人可以完成任务');
    return outcome(
      `任务「${task.title}」已完成${task.result_note ? `，记录：${task.result_note}` : ''}。`,
      [taskCompletedCard(task)],
      'task',
      [t('task', 1, 'write'), t('task_event', 1, 'write')],
      {
        resourceId: task.id,
        before: { status: before.status },
        after: { status: task.status, resultNote: task.result_note },
      },
    );
  },
};

export const taskTools: ToolDefinition[] = [create, list, complete];
