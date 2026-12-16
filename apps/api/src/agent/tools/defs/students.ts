import { z } from 'zod';
import { ToolError } from '../../../shared/errors';
import type { ToolDefinition } from '../types';
import { outcome, t } from '../types';
import { studentListCard, STATUS_LABEL } from '../../cards/builders';
import { getLead } from '../../../modules/leads/repository';
import {
  createStudentFromLead,
  findParentUserByPhone,
  findStudentByLead,
  listStudents,
} from '../../../modules/students/repository';
import { getTrial, listTrials } from '../../../modules/trials/repository';
import { classById } from '../helpers';
import { Params, scopeFragment } from '../../../shared/scope-sql';

const list: ToolDefinition = {
  name: 'student.list',
  description: '查询学员列表。用户说查学员、班级学员、学员名单时使用。家长只能看到自己孩子。',
  input: z.object({
    keyword: z.string().max(30).optional(),
    classGroupId: z.string().uuid().optional(),
    status: z.enum(['active', 'paused', 'left']).optional(),
    campusId: z.string().uuid().optional(),
  }),
  permission: 'student:read',
  resource: 'student',
  risk: 'read',
  allowedScopes: ['org', 'campus', 'own', 'class', 'self'],
  async handler(ctx, args) {
    const { items, total } = await listStudents(ctx.tx, ctx.auth, {
      ...args,
      status: args.status ?? (args.keyword ? undefined : 'active'),
    });
    if (!items.length) {
      if (args.campusId && ctx.auth.scope === 'campus' && !ctx.auth.campusIds.includes(args.campusId)) {
        return outcome(
          '这个校区不在你的管辖范围，你当前只能查看所辖校区的学员。',
          [],
          'student',
          [t('student', 0)],
          { after: { count: 0 } },
        );
      }
      return outcome('没有找到符合条件的学员。', [], 'student', [t('student', 0)], { after: { count: 0 } });
    }
    return outcome(
      `共找到 ${total} 名学员${items.length === 1 ? `，${items[0].name}当前${STATUS_LABEL[items[0].status] ?? items[0].status}` : ''}。`,
      [studentListCard(items, total)],
      'student',
      [t('student', items.length)],
      { after: { count: total } },
    );
  },
};

const convert: ToolDefinition = {
  name: 'student.convert',
  description: '把线索转化为正式学员（原子事务）。用户说报名了、转学员、转正时使用。高风险，需要确认。',
  input: z.object({
    leadId: z.string().uuid(),
    classGroupId: z.string().uuid().optional(),
    trialId: z.string().uuid().optional(),
  }),
  permission: 'student:create',
  resource: 'student',
  risk: 'high',
  allowedScopes: ['org', 'campus', 'own'],
  async prepare(args, auth) {
    const { plain } = await import('../../../db/client');
    const rows = await plain.query<{ student_name: string }>(`select student_name from lead where id = $1 and org_id = $2`, [
      args.leadId,
      auth.orgId,
    ]);
    return {
      summary: `把线索 ${rows[0]?.student_name ?? ''} 转为正式学员${args.classGroupId ? '并分班' : ''}`,
      impact: '将写入 student 表、更新 lead 状态为 converted，并同步试听状态；操作不可自动撤销',
    };
  },
  async handler(ctx, args) {
    const data = await getLead(ctx.tx, ctx.auth, args.leadId);
    if (!data) throw new ToolError('SCOPE_DENIED', '这条线索不在你的数据范围内');
    if (ctx.auth.scope === 'own' && data.lead.owner_user_id !== ctx.auth.userId) {
      throw new ToolError('PERM_DENIED', '只能转化本人负责的线索');
    }
    const existing = await findStudentByLead(ctx.tx, ctx.auth, args.leadId);
    if (existing) throw new ToolError('CONFLICT', `${data.lead.student_name}已经是在读学员，不能重复转化`);

    const klass = args.classGroupId ? await classById(ctx.tx, ctx.auth.orgId, args.classGroupId) : null;
    if (args.classGroupId && !klass) throw new ToolError('VALIDATION_FAILED', '班级不存在');
    const parent = await findParentUserByPhone(ctx.tx, ctx.auth.orgId, data.lead.parent_phone);

    let trialId = args.trialId ?? null;
    if (!trialId) {
      const trials = await listTrials(ctx.tx, ctx.auth, { leadId: args.leadId, limit: 1 });
      trialId = trials.items[0]?.id ?? null;
    } else {
      const tr = await getTrial(ctx.tx, ctx.auth, trialId);
      if (!tr) throw new ToolError('SCOPE_DENIED', '试听记录不在你的数据范围内');
    }

    const student = await createStudentFromLead(ctx.tx, ctx.auth, {
      leadId: data.lead.id,
      name: data.lead.student_name,
      campusId: data.lead.campus_id,
      parentName: data.lead.parent_name,
      parentPhone: data.lead.parent_phone,
      parentUserId: parent?.id ?? null,
      classGroupId: klass?.id ?? null,
      sourceTrialId: trialId,
      balance: klass ? Number(klass.price) : 0,
    });
    await ctx.tx.query(`update lead set status='converted', next_action='已报名，关注上课反馈' where id=$1`, [
      data.lead.id,
    ]);
    if (trialId) {
      await ctx.tx.query(
        `update trial set status='converted', result_note=coalesce(result_note, '报名转化') where id=$1 and org_id=$2`,
        [trialId, ctx.auth.orgId],
      );
    }
    if (klass) {
      await ctx.tx.query(`update class_group set enrolled_count = enrolled_count + 1 where id=$1`, [klass.id]);
    }
    return outcome(
      `已把${student.name}转为正式学员${klass ? `，分入${klass.name}` : ''}，首期金额 ¥${Number(student.balance).toLocaleString('zh-CN')}。`,
      [studentListCard([student], 1, '转化成功')],
      'student',
      [
        t('student', 1, 'write'),
        t('lead', 1, 'write'),
        t('trial', trialId ? 1 : 0, 'write'),
        t('class_group', klass ? 1 : 0, 'write'),
      ],
      {
        resourceId: student.id,
        after: { studentName: student.name, classGroup: klass?.name ?? null, leadId: data.lead.id },
        result: { studentId: student.id, leadId: data.lead.id },
      },
    );
  },
};

const assignClass: ToolDefinition = {
  name: 'student.assign_class',
  description: '把在读学员分班或调班，并同步班级人数。用户说分班、分到某班、调班时使用。',
  input: z.object({
    studentId: z.string().uuid(),
    classGroupId: z.string().uuid(),
  }),
  permission: 'student:update',
  resource: 'student',
  risk: 'low',
  allowedScopes: ['org', 'campus', 'own'],
  async handler(ctx, args) {
    const p = new Params();
    const scope = scopeFragment('student', 's', ctx.auth, p);
    const rows = await ctx.tx.query<{ id: string; name: string; class_group_id: string | null }>(
      `select s.id, s.name, s.class_group_id from student s where ${scope} and s.id=${p.add(args.studentId)} limit 1`,
      p.values,
    );
    const student = rows[0];
    if (!student) throw new ToolError('SCOPE_DENIED', '这个学员不在你的数据范围内');
    const klass = await classById(ctx.tx, ctx.auth.orgId, args.classGroupId);
    if (!klass) throw new ToolError('VALIDATION_FAILED', '班级不存在');
    if (student.class_group_id === args.classGroupId) {
      return outcome(`${student.name}已经在${klass.name}，无需调整。`, [], 'student', [t('student', 1)], {
        resourceId: student.id,
        after: { classGroupId: args.classGroupId },
      });
    }
    if (student.class_group_id) {
      await ctx.tx.query(
        `update class_group set enrolled_count = greatest(0, enrolled_count - 1) where id=$1 and org_id=$2`,
        [student.class_group_id, ctx.auth.orgId],
      );
    }
    await ctx.tx.query(`update class_group set enrolled_count = enrolled_count + 1 where id=$1 and org_id=$2`, [
      args.classGroupId,
      ctx.auth.orgId,
    ]);
    await ctx.tx.query(`update student set class_group_id=$1 where id=$2 and org_id=$3`, [
      args.classGroupId,
      student.id,
      ctx.auth.orgId,
    ]);
    const list = await listStudents(ctx.tx, ctx.auth, { keyword: student.name, limit: 5 });
    const fresh = list.items.find((s) => s.id === student.id) ?? list.items[0];
    return outcome(
      `已把${student.name}分入${klass.name}，班级人数已同步。`,
      fresh ? [studentListCard([fresh], 1, '分班成功')] : [],
      'student',
      [t('student', 1, 'write'), t('class_group', 1, 'write')],
      {
        resourceId: student.id,
        before: { classGroupId: student.class_group_id },
        after: { classGroupId: args.classGroupId, className: klass.name },
      },
    );
  },
};

export const studentTools: ToolDefinition[] = [list, convert, assignClass];
