import { z } from 'zod';
import { ToolError } from '../../../shared/errors';
import { query } from '../../../db/client';
import type { ToolDefinition } from '../types';
import { outcome, t } from '../types';
import { financeBillCard, financePaymentCard, financeReconcileCard, type ReconcileData } from '../../cards/builders';
import { roundMoney, scopedStudent } from '../helpers';
import { Params, scopeFragment } from '../../../shared/scope-sql';

function studentWhere(auth: any, p: Params): string {
  if (auth.scope === 'self') return `s.parent_user_id = ${p.add(auth.userId)}`;
  return scopeFragment('student', 's', auth, p);
}

const billCreate: ToolDefinition = {
  name: 'finance.bill.create',
  description: '为学员创建应收账单（记账式收费，不接在线支付）。用户说应收、账单、收费项目、学费账单时使用。',
  input: z.object({
    studentId: z.string().uuid(),
    title: z.string().max(60),
    amountDue: z.number().min(0),
    dueDate: z.string().optional(),
    periodStart: z.string().optional(),
    periodEnd: z.string().optional(),
    contractId: z.string().uuid().optional(),
  }),
  permission: 'finance:create',
  resource: 'finance',
  risk: 'high',
  allowedScopes: ['org', 'campus', 'own'],
  async prepare(args) {
    return { summary: `创建应收账单「${args.title}」¥${roundMoney(args.amountDue)}`, impact: '将写入一条应收账单，确认前不会落库。' };
  },
  async handler(ctx, args) {
    const student = await scopedStudent(ctx.tx, ctx.auth, args.studentId);
    if (!student) throw new ToolError('SCOPE_DENIED', '这个学员不在你的数据范围内');
    if (args.contractId) {
      const c = await ctx.tx.query<{ id: string }>(
        `select id from student_contract where org_id = $1 and id = $2 and student_id = $3`,
        [ctx.auth.orgId, args.contractId, student.id],
      );
      if (!c[0]) throw new ToolError('VALIDATION_FAILED', '合同不存在或不属于该学员');
    }
    const rows = await ctx.tx.query<any>(
      `insert into finance_bill (org_id, student_id, contract_id, title, amount_due, amount_paid,
         status, due_date, period_start, period_end, created_by)
       values ($1,$2,$3,$4,$5,0,'unpaid',$6,$7,$8,$9)
       returning id, student_id, title, amount_due, amount_paid, status, due_date`,
      [
        ctx.auth.orgId,
        student.id,
        args.contractId ?? null,
        args.title,
        roundMoney(args.amountDue),
        args.dueDate ?? null,
        args.periodStart ?? null,
        args.periodEnd ?? null,
        ctx.auth.userId,
      ],
    );
    const bill = rows[0];
    const full = await ctx.tx.query<any>(
      `select b.id, s.name as student_name, b.title, b.amount_due, b.amount_paid, b.status,
              to_char(b.due_date,'YYYY-MM-DD') as due_date
       from finance_bill b join student s on s.id = b.student_id where b.id = $1`,
      [bill.id],
    );
    return outcome(
      `已为${student.name}创建应收账单「${args.title}」，金额 ¥${roundMoney(args.amountDue)}。`,
      [financeBillCard(full, '账单已创建')],
      'finance',
      [t('finance_bill', 1, 'write')],
      {
        resourceId: bill.id,
        after: { studentId: student.id, title: args.title, amountDue: roundMoney(args.amountDue) },
        result: { billId: bill.id },
      },
    );
  },
};

const paymentReceive: ToolDefinition = {
  name: 'finance.payment.receive',
  description: '登记收款或退费流水，并自动更新账单已收金额与状态。用户说收款、收学费、交费、缴费、退费、退款时使用。',
  input: z.object({
    studentId: z.string().uuid(),
    amount: z.number().positive(),
    billId: z.string().uuid().optional(),
    direction: z.enum(['receipt', 'refund']).optional(),
    method: z.enum(['cash', 'wechat', 'alipay', 'bank', 'other']).optional(),
    paidAt: z.string().datetime({ offset: true }).optional(),
    note: z.string().max(200).optional(),
  }),
  permission: 'finance:create',
  resource: 'finance',
  risk: 'high',
  allowedScopes: ['org', 'campus'],
  async prepare(args, auth) {
    if (args.direction === 'refund') {
      const rows = await query<any>(
        args.billId
          ? `select amount_paid from finance_bill where org_id=$1 and id=$2 and student_id=$3`
          : `select amount_paid from finance_bill where org_id=$1 and student_id=$2 and status in ('unpaid','partial','paid')
             order by due_date asc nulls last, created_at asc limit 1`,
        args.billId ? [auth.orgId, args.billId, args.studentId] : [auth.orgId, args.studentId],
      );
      if (rows[0] && Number(rows[0].amount_paid) < Number(args.amount)) {
        throw new ToolError('VALIDATION_FAILED', `该账单已收 ¥${rows[0].amount_paid}，退费金额不能超过已收金额`);
      }
    }
    return {
      summary: `${args.direction === 'refund' ? '登记退费' : '登记收款'} ¥${roundMoney(args.amount)}`,
      impact: '将写入收款/退费流水并更新账单已收金额与状态，确认前不会落库。',
    };
  },
  async handler(ctx, args) {
    const student = await scopedStudent(ctx.tx, ctx.auth, args.studentId);
    if (!student) throw new ToolError('SCOPE_DENIED', '这个学员不在你的数据范围内');
    const direction = args.direction ?? 'receipt';
    const amount = roundMoney(args.amount);

    let bill: any = null;
    if (args.billId) {
      const rows = await ctx.tx.query<any>(
        `select id, title, amount_due, amount_paid, status from finance_bill
         where org_id = $1 and id = $2 and student_id = $3 limit 1`,
        [ctx.auth.orgId, args.billId, student.id],
      );
      bill = rows[0];
      if (!bill) throw new ToolError('VALIDATION_FAILED', '账单不存在或不属于该学员');
    } else {
      const rows = await ctx.tx.query<any>(
        `select id, title, amount_due, amount_paid, status from finance_bill
         where org_id = $1 and student_id = $2 and status in ('unpaid','partial')
         order by due_date asc nulls last, created_at asc limit 1`,
        [ctx.auth.orgId, student.id],
      );
      bill = rows[0] ?? null;
    }

    if (direction === 'refund' && bill) {
      if (Number(bill.amount_paid) < amount) {
        throw new ToolError('VALIDATION_FAILED', `该账单已收 ¥${bill.amount_paid}，退费金额不能超过已收金额`);
      }
    }

    const paid = await ctx.tx.query<{ id: string }>(
      `insert into payment (org_id, student_id, bill_id, direction, amount, method, paid_at, operator_id, note)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
      [
        ctx.auth.orgId,
        student.id,
        bill?.id ?? null,
        direction,
        amount,
        args.method ?? 'other',
        args.paidAt ?? new Date().toISOString(),
        ctx.auth.userId,
        args.note ?? null,
      ],
    );

    if (bill) {
      const nextPaid = roundMoney(direction === 'refund' ? Number(bill.amount_paid) - amount : Number(bill.amount_paid) + amount);
      const status =
        direction === 'refund' && nextPaid <= 0
          ? 'refunded'
          : nextPaid <= 0
            ? 'unpaid'
            : nextPaid + 0.001 >= Number(bill.amount_due)
              ? 'paid'
              : 'partial';
      await ctx.tx.query(`update finance_bill set amount_paid = $2, status = $3 where id = $1`, [
        bill.id,
        nextPaid,
        status,
      ]);
    }

    const rows = await ctx.tx.query<any>(
      `select p.id, s.name as student_name, p.direction, p.amount, p.method, p.paid_at, p.note,
              b.title as bill_title
       from payment p join student s on s.id = p.student_id
       left join finance_bill b on b.id = p.bill_id
       where p.id = $1`,
      [paid[0].id],
    );
    const billRows = bill
      ? await ctx.tx.query<any>(
          `select b.id, s.name as student_name, b.title, b.amount_due, b.amount_paid, b.status,
                  to_char(b.due_date,'YYYY-MM-DD') as due_date
           from finance_bill b join student s on s.id = b.student_id where b.id = $1`,
          [bill.id],
        )
      : [];
    return outcome(
      `已登记${student.name}${direction === 'refund' ? '退费' : '收款'} ¥${amount}，` +
        (bill ? `账单「${bill.title}」已收 ¥${roundMoney(direction === 'refund' ? Number(bill.amount_paid) - amount : Number(bill.amount_paid) + amount)}。` : '未关联账单。'),
      [financePaymentCard(rows, direction === 'refund' ? '退费已登记' : '收款已登记'), ...(billRows.length ? [financeBillCard(billRows, '账单状态')] : [])],
      'finance',
      [t('payment', 1, 'write'), t('finance_bill', bill ? 1 : 0, 'write')],
      {
        resourceId: paid[0].id,
        after: { studentId: student.id, amount, direction, method: args.method ?? 'other', billId: bill?.id ?? null },
        result: { paymentId: paid[0].id, billId: bill?.id ?? null },
      },
    );
  },
};

const reconcile: ToolDefinition = {
  name: 'finance.reconcile',
  description: '按学员/班级/时间段做财务对账：应收、实收、欠费、退费与收款流水。用户说对账、欠费、财务汇总、收入多少时使用。',
  input: z.object({
    studentId: z.string().uuid().optional(),
    classGroupId: z.string().uuid().optional(),
    dateFrom: z.string().optional(),
    dateTo: z.string().optional(),
  }),
  permission: 'finance:read',
  resource: 'finance',
  risk: 'read',
  allowedScopes: ['org', 'campus', 'own', 'class', 'self'],
  async handler(ctx, args) {
    const p = new Params();
    const where = [studentWhere(ctx.auth, p)];
    if (args.studentId) where.push(`b.student_id = ${p.add(args.studentId)}`);
    if (args.classGroupId) where.push(`s.class_group_id = ${p.add(args.classGroupId)}`);
    if (args.dateFrom) where.push(`b.created_at >= ${p.add(`${args.dateFrom} 00:00:00+08`)}`);
    if (args.dateTo) where.push(`b.created_at <= ${p.add(`${args.dateTo} 23:59:59+08`)}`);

    const bills = await ctx.tx.query<any>(
      `select b.id, s.name as student_name, b.title, b.amount_due, b.amount_paid, b.status,
              to_char(b.due_date,'YYYY-MM-DD') as due_date
       from finance_bill b join student s on s.id = b.student_id
       where ${where.join(' and ')} order by b.due_date asc nulls last limit 200`,
      p.values,
    );

    const pq = new Params();
    const pwhere = [studentWhere(ctx.auth, pq)];
    if (args.studentId) pwhere.push(`p.student_id = ${pq.add(args.studentId)}`);
    if (args.classGroupId) pwhere.push(`s.class_group_id = ${pq.add(args.classGroupId)}`);
    if (args.dateFrom) pwhere.push(`p.paid_at >= ${pq.add(`${args.dateFrom} 00:00:00+08`)}`);
    if (args.dateTo) pwhere.push(`p.paid_at <= ${pq.add(`${args.dateTo} 23:59:59+08`)}`);
    const payments = await ctx.tx.query<any>(
      `select p.id, s.name as student_name, p.direction, p.amount, p.method, p.paid_at, p.note,
              b.title as bill_title
       from payment p join student s on s.id = p.student_id
       left join finance_bill b on b.id = p.bill_id
       where ${pwhere.join(' and ')} order by p.paid_at desc limit 200`,
      pq.values,
    );

    const due = bills.reduce((n, b) => n + Number(b.amount_due), 0);
    const paid = bills.reduce((n, b) => n + Number(b.amount_paid), 0);
    const outstanding = bills.reduce((n, b) => n + Math.max(0, Number(b.amount_due) - Number(b.amount_paid)), 0);
    const refund = payments.filter((x) => x.direction === 'refund').reduce((n, x) => n + Number(x.amount), 0);
    const data: ReconcileData = {
      due: roundMoney(due),
      paid: roundMoney(paid),
      outstanding: roundMoney(outstanding),
      refund: roundMoney(refund),
      bills,
      payments,
      period: { start: args.dateFrom ?? null, end: args.dateTo ?? null },
    };
    const scopeName = args.studentId
      ? `学员 ${bills[0]?.student_name ?? ''}`
      : args.classGroupId
        ? '班级口径'
        : ctx.auth.scope === 'self'
          ? '本人子女'
          : '全机构';
    return outcome(
      `${scopeName}：应收 ¥${data.due}，实收 ¥${data.paid}，欠费 ¥${data.outstanding}，退费 ¥${data.refund}。`,
      [financeReconcileCard(data, scopeName)],
      'finance',
      [t('finance_bill', bills.length), t('payment', payments.length)],
      { after: { count: bills.length, due: data.due, paid: data.paid, outstanding: data.outstanding } },
    );
  },
};

export const financeTools: ToolDefinition[] = [billCreate, paymentReceive, reconcile];
