import { z } from 'zod';
import { ToolError } from '../../../shared/errors';
import type { ToolDefinition } from '../types';
import { outcome, t } from '../types';
import { contractCreatedCard, contractListCard, type ContractCardRow } from '../../cards/builders';
import { roundMoney, scopedStudent } from '../helpers';
import { todayDate } from '../../../shared/text';
import { query } from '../../../db/client';
import { Params, scopeFragment } from '../../../shared/scope-sql';

interface Compliance {
  maxPrepayMonths: number;
  maxPrepayLessons: number;
  remindDaysBefore: number;
}

export async function loadCompliance(tx: { query: Function }, orgId: string): Promise<Compliance> {  const rows = (await tx.query(`select settings->'compliance' as compliance from org where id = $1`, [orgId])) as any[];
  const raw = (rows[0]?.compliance ?? {}) as Partial<Compliance>;
  return {
    maxPrepayMonths: Number(raw.maxPrepayMonths ?? 3),
    maxPrepayLessons: Number(raw.maxPrepayLessons ?? 60),
    remindDaysBefore: Number(raw.remindDaysBefore ?? 30),
  };
}

function addMonths(dateStr: string, months: number): string {
  const d = new Date(`${dateStr}T00:00:00+08:00`);
  d.setUTCMonth(d.getUTCMonth() + months);
  return d.toISOString().slice(0, 10);
}

async function queryCompliance(orgId: string): Promise<Compliance> {
  return loadCompliance({ query }, orgId);
}

function contractWhere(auth: any, p: Params): string {
  if (auth.scope === 'self') return `s.parent_user_id = ${p.add(auth.userId)}`;
  return scopeFragment('student', 's', auth, p);
}

const CONTRACT_SELECT = `
  select c.id, s.name as student_name, c.title, c.total_amount, c.total_lessons,
         to_char(c.start_date,'YYYY-MM-DD') as start_date, to_char(c.end_date,'YYYY-MM-DD') as end_date,
         c.status, c.signed_at, c.signed_by
  from student_contract c join student s on s.id = c.student_id`;

const create: ToolDefinition = {
  name: 'contract.create',
  description: '为学员创建并签署培训合同，写入前校验预收费期限（不超过机构配置月数）与总课时上限。用户说签合同、签约、新建合同时使用。',
  input: z.object({
    studentId: z.string().uuid(),
    title: z.string().max(80).optional(),
    templateId: z.string().uuid().optional(),
    totalAmount: z.number().min(0),
    totalLessons: z.number().int().min(0),
    startDate: z.string().optional(),
    endDate: z.string().optional(),
    terms: z.string().max(500).optional(),
    sign: z.boolean().optional(),
  }),
  permission: 'contract:create',
  resource: 'contract',
  risk: 'high',
  allowedScopes: ['org', 'campus', 'own'],
  async prepare(args, auth) {
    const compliance = await queryCompliance(auth.orgId);
    const startDate = args.startDate ?? todayDate();
    const endDate = args.endDate ?? addMonths(startDate, compliance.maxPrepayMonths);
    const limit = addMonths(startDate, compliance.maxPrepayMonths);
    if (endDate > limit) {
      throw new ToolError('VALIDATION_FAILED', `预收费期限不能超过 ${compliance.maxPrepayMonths} 个月（${startDate} ~ ${limit}）`);
    }
    if (args.totalLessons > compliance.maxPrepayLessons) {
      throw new ToolError('VALIDATION_FAILED', `预收费课时不能超过 ${compliance.maxPrepayLessons} 课时（当前 ${args.totalLessons}）`);
    }
    return {
      summary: `创建${args.sign === false ? '草稿' : '并签署'}合同 ¥${roundMoney(args.totalAmount)} / ${args.totalLessons} 课时`,
      impact: '将写入合同与签署记录，并校验预收费期限与课时上限；确认前不会落库。',
    };
  },
  async handler(ctx, args) {
    const student = await scopedStudent(ctx.tx, ctx.auth, args.studentId);
    if (!student) throw new ToolError('SCOPE_DENIED', '这个学员不在你的数据范围内');

    const compliance = await loadCompliance(ctx.tx, ctx.auth.orgId);
    const startDate = args.startDate ?? todayDate();
    const endDate = args.endDate ?? addMonths(startDate, compliance.maxPrepayMonths);
    if (endDate < startDate) throw new ToolError('VALIDATION_FAILED', '合同结束日期不能早于开始日期');
    const limit = addMonths(startDate, compliance.maxPrepayMonths);
    if (endDate > limit) {
      throw new ToolError(
        'VALIDATION_FAILED',
        `预收费期限不能超过 ${compliance.maxPrepayMonths} 个月（${startDate} ~ ${limit}）`,
      );
    }
    if (args.totalLessons > compliance.maxPrepayLessons) {
      throw new ToolError(
        'VALIDATION_FAILED',
        `预收费课时不能超过 ${compliance.maxPrepayLessons} 课时（当前 ${args.totalLessons}）`,
      );
    }

    let templateId = args.templateId ?? null;
    let title = args.title;
    let terms = args.terms;
    if (templateId) {
      const tpl = await ctx.tx.query<{ id: string; name: string; content: string }>(
        `select id, name, content from contract_template where org_id = $1 and id = $2 and is_active = true`,
        [ctx.auth.orgId, templateId],
      );
      if (!tpl[0]) throw new ToolError('VALIDATION_FAILED', '合同模板不存在');
      title = title ?? `${student.name} · ${tpl[0].name}`;
      terms = terms ?? tpl[0].content;
    } else {
      const tpl = await ctx.tx.query<{ id: string; name: string; content: string }>(
        `select id, name, content from contract_template where org_id = $1 and is_active = true
         order by created_at desc limit 1`,
        [ctx.auth.orgId],
      );
      templateId = tpl[0]?.id ?? null;
      title = title ?? `${student.name} · 课程培训服务合同`;
      terms = terms ?? tpl[0]?.content ?? null;
    }

    const signed = args.sign !== false;
    const rows = await ctx.tx.query<{ id: string }>(
      `insert into student_contract (org_id, student_id, template_id, title, total_amount, total_lessons,
         start_date, end_date, status, signed_at, signed_by, terms, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) returning id`,
      [
        ctx.auth.orgId,
        student.id,
        templateId,
        title,
        roundMoney(args.totalAmount),
        args.totalLessons,
        startDate,
        endDate,
        signed ? 'signed' : 'draft',
        signed ? new Date().toISOString() : null,
        signed ? (student.parent_name ?? ctx.auth.name) : null,
        terms,
        ctx.auth.userId,
      ],
    );
    const full = await ctx.tx.query<ContractCardRow>(`${CONTRACT_SELECT} where c.id = $1`, [rows[0].id]);
    const note = `期限 ${startDate} ~ ${endDate}，共 ${args.totalLessons} 课时，符合预收费合规要求`;
    return outcome(
      `已为${student.name}${signed ? '签署' : '创建'}合同「${title}」：${args.totalLessons} 课时 / ¥${roundMoney(args.totalAmount)}，${note}。`,
      [contractCreatedCard(full[0], note)],
      'contract',
      [t('student_contract', 1, 'write'), t('contract_template', templateId ? 1 : 0)],
      {
        resourceId: rows[0].id,
        after: {
          studentId: student.id,
          title,
          totalAmount: roundMoney(args.totalAmount),
          totalLessons: args.totalLessons,
          startDate,
          endDate,
          signed,
        },
        result: { contractId: rows[0].id },
      },
    );
  },
};

const sign: ToolDefinition = {
  name: 'contract.sign',
  description: '把草稿合同标记为已签署并记录签署人。用户说签署合同、合同签字、确认合同时使用。',
  input: z.object({
    contractId: z.string().uuid(),
    signedBy: z.string().max(40).optional(),
  }),
  permission: 'contract:create',
  resource: 'contract',
  risk: 'high',
  allowedScopes: ['org', 'campus', 'own'],
  async prepare() {
    return { summary: '把合同标记为已签署并记录签署人', impact: '将更新合同状态与签署记录；确认前不会落库。' };
  },
  async handler(ctx, args) {
    const p = new Params();
    const where = [contractWhere(ctx.auth, p), `c.id = ${p.add(args.contractId)}`];
    const rows = await ctx.tx.query<ContractCardRow & { signed_at: string | null }>(
      `${CONTRACT_SELECT} where ${where.join(' and ')} limit 1`,
      p.values,
    );
    const contract = rows[0];
    if (!contract) throw new ToolError('SCOPE_DENIED', '这份合同不在你的数据范围内');
    if (contract.status === 'signed') {
      return outcome(`合同「${contract.title}」已签署，无需重复操作。`, [contractListCard([contract], '合同信息')], 'contract', [
        t('student_contract', 1),
      ], { resourceId: contract.id });
    }
    const by = args.signedBy ?? ctx.auth.name;
    await ctx.tx.query(
      `update student_contract set status = 'signed', signed_at = now(), signed_by = $2 where id = $1 and org_id = $3`,
      [contract.id, by, ctx.auth.orgId],
    );
    const full = await ctx.tx.query<ContractCardRow>(`${CONTRACT_SELECT} where c.id = $1`, [contract.id]);
    const note = `签署人：${by}`;
    return outcome(`合同「${contract.title}」已由${by}签署。`, [contractCreatedCard(full[0], note)], 'contract', [
      t('student_contract', 1, 'write'),
    ], {
      resourceId: contract.id,
      before: { status: contract.status },
      after: { status: 'signed', signedBy: by },
    });
  },
};

const list: ToolDefinition = {
  name: 'contract.list',
  description: '查询学员合同、签署记录与到期提醒。用户说合同列表、查合同、合同到期、到期提醒时使用。',
  input: z.object({
    studentId: z.string().uuid().optional(),
    status: z.enum(['draft', 'signed', 'expired', 'terminated']).optional(),
    expiringDays: z.number().int().min(1).max(365).optional(),
  }),
  permission: 'contract:read',
  resource: 'contract',
  risk: 'read',
  allowedScopes: ['org', 'campus', 'own', 'class', 'self'],
  async handler(ctx, args) {
    const p = new Params();
    const where = [contractWhere(ctx.auth, p)];
    if (args.studentId) where.push(`c.student_id = ${p.add(args.studentId)}`);
    if (args.status) where.push(`c.status = ${p.add(args.status)}`);
    if (args.expiringDays) {
      where.push(
        `c.status = 'signed' and c.end_date between current_date and current_date + ${Number(args.expiringDays)}`,
      );
    }
    const rows = await ctx.tx.query<ContractCardRow>(
      `${CONTRACT_SELECT} where ${where.join(' and ')} order by c.end_date asc limit 100`,
      p.values,
    );
    if (!rows.length) {
      return outcome('没有符合条件的合同。', [], 'contract', [t('student_contract', 0)], { after: { count: 0 } });
    }
    return outcome(`共 ${rows.length} 份合同。`, [contractListCard(rows)], 'contract', [t('student_contract', rows.length)], {
      after: { count: rows.length },
    });
  },
};

export const contractTools: ToolDefinition[] = [create, sign, list];
