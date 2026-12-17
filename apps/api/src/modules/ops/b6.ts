import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { query, withTx } from '../../db/client';
import { ConflictError, NotFoundError } from '../../shared/errors';
import { auditRest, recordChange, requirePermission } from './service';

const r2 = (n: number) => Number(n.toFixed(2));
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Shanghai' });

async function log(req: FastifyRequest, action: string, resourceType: string, resourceId: string | null, after: Record<string, unknown>) {
  await auditRest({
    auth: req.auth,
    requestId: String(req.id),
    action,
    resourceType,
    resourceId,
    after,
    ip: req.ip,
    userAgent: req.headers['user-agent'] ?? null,
  });
}

async function ensureWallet(
  tx: { query<T = any>(sql: string, params?: unknown[]): Promise<T[]> },
  orgId: string,
  studentId: string,
) {
  await tx.query(`insert into wallet (org_id, student_id) values ($1,$2) on conflict (student_id) do nothing`, [orgId, studentId]);
  return (await tx.query<any>(`select * from wallet where org_id=$1 and student_id=$2 for update`, [orgId, studentId]))[0];
}

export function registerB6Routes(app: FastifyInstance) {
  // ------------------------------------------------------------ 预存金 / 电子钱包
  app.get('/api/ops/wallets', { preHandler: app.authenticate }, async (req) => {
    requirePermission(req.auth, 'finance:read');
    const rows = await query<any>(
      `select s.id as student_id, s.name as student_name, c.name as campus_name,
              coalesce(w.balance,0)::numeric as balance,
              (select count(*)::int from wallet_txn t where t.student_id=s.id) as txn_count
       from student s left join wallet w on w.student_id=s.id left join campus c on c.id=s.campus_id
       where s.org_id=$1 and s.status='active' order by balance desc, s.name limit 100`,
      [req.auth.orgId],
    );
    return {
      items: rows.map((r) => ({ ...r, balance: Number(r.balance) })),
      boundary: '预存金记账在本地账本；微信/支付宝真实扣款通道未配置（sandbox）',
    };
  });

  app.get('/api/ops/wallets/:studentId', { preHandler: app.authenticate }, async (req) => {
    requirePermission(req.auth, 'finance:read');
    const { studentId } = z.object({ studentId: z.string().uuid() }).parse(req.params);
    const student = (await query<any>(`select id, name from student where org_id=$1 and id=$2`, [req.auth.orgId, studentId]))[0];
    if (!student) throw new NotFoundError('学员不存在');
    const wallet = (await query<any>(`select * from wallet where org_id=$1 and student_id=$2`, [req.auth.orgId, studentId]))[0];
    const txns = await query<any>(
      `select id, direction, type, amount, balance_after, bill_id, payment_id, note, created_at
       from wallet_txn where org_id=$1 and student_id=$2 order by created_at desc limit 50`,
      [req.auth.orgId, studentId],
    );
    return {
      studentId,
      studentName: student.name,
      balance: Number(wallet?.balance ?? 0),
      items: txns.map((t) => ({ ...t, amount: Number(t.amount), balance_after: Number(t.balance_after) })),
      boundary: '充值记账即收款流水；在线支付通道未配置，线下收款后由财务入账（sandbox）',
    };
  });

  app.post('/api/ops/wallets/:studentId/topup', { preHandler: app.authenticate }, async (req) => {
    requirePermission(req.auth, 'finance:create');
    const { studentId } = z.object({ studentId: z.string().uuid() }).parse(req.params);
    const body = z
      .object({ amount: z.number().positive().max(100000), method: z.enum(['cash', 'wechat', 'alipay', 'bank', 'other']).default('other'), note: z.string().max(100).optional() })
      .parse(req.body ?? {});
    const result = await withTx(async (tx) => {
      const student = (await tx.query<any>(`select id, name, class_group_id from student where org_id=$1 and id=$2`, [req.auth.orgId, studentId]))[0];
      if (!student) throw new NotFoundError('学员不存在');
      const wallet = await ensureWallet(tx, req.auth.orgId, studentId);
      const amount = r2(body.amount);
      const balance = r2(Number(wallet.balance) + amount);
      await tx.query(`update wallet set balance=$1, updated_at=now() where id=$2`, [balance, wallet.id]);
      const payment = (
        await tx.query<any>(
          `insert into payment (org_id, student_id, direction, amount, method, operator_id, note, class_group_id)
           values ($1,$2,'receipt',$3,$4,$5,'预存金充值',$6) returning id`,
          [req.auth.orgId, studentId, amount, body.method, req.auth.userId, student.class_group_id],
        )
      )[0];
      const txn = (
        await tx.query<any>(
          `insert into wallet_txn (org_id, wallet_id, student_id, direction, type, amount, balance_after, payment_id, note, created_by)
           values ($1,$2,$3,'credit','topup',$4,$5,$6,$7,$8) returning id`,
          [req.auth.orgId, wallet.id, studentId, amount, balance, payment.id, body.note ?? '预存金充值', req.auth.userId],
        )
      )[0];
      return { walletId: wallet.id, balance, txnId: txn.id, paymentId: payment.id, amount };
    });
    await recordChange({ auth: req.auth, entityType: 'wallet', entityId: result.walletId, action: 'topup', after: result });
    await log(req, 'ops.wallet.topup', 'wallet', result.walletId, result);
    return { ok: true, ...result };
  });

  app.post('/api/ops/wallets/:studentId/pay-bill', { preHandler: app.authenticate }, async (req) => {
    requirePermission(req.auth, 'finance:create');
    const { studentId } = z.object({ studentId: z.string().uuid() }).parse(req.params);
    const body = z.object({ billId: z.string().uuid(), amount: z.number().positive().optional() }).parse(req.body ?? {});
    const result = await withTx(async (tx) => {
      const wallet = await ensureWallet(tx, req.auth.orgId, studentId);
      const bill = (
        await tx.query<any>(
          `select * from finance_bill where org_id=$1 and id=$2 and student_id=$3 for update`,
          [req.auth.orgId, body.billId, studentId],
        )
      )[0];
      if (!bill) throw new NotFoundError('账单不存在或不属于该学员');
      if (!['unpaid', 'partial'].includes(bill.status)) throw new ConflictError('该账单已结清，不能重复抵扣');
      const outstanding = r2(Number(bill.amount_due) - Number(bill.amount_paid));
      if (outstanding <= 0) throw new ConflictError('该账单已结清');
      const balance = Number(wallet.balance);
      if (balance <= 0) throw new ConflictError('预存金余额不足，请先充值');
      const amount = r2(Math.min(outstanding, body.amount ?? outstanding, balance));
      if (amount <= 0) throw new ConflictError('可抵扣金额为 0');
      const nextPaid = r2(Number(bill.amount_paid) + amount);
      await tx.query(
        `update finance_bill set amount_paid=$1,
           status=case when $1::numeric >= amount_due then 'paid' when $1::numeric > 0 then 'partial' else 'unpaid' end,
           updated_at=now() where id=$2 and org_id=$3`,
        [nextPaid, bill.id, req.auth.orgId],
      );
      const nextBalance = r2(balance - amount);
      await tx.query(`update wallet set balance=$1, updated_at=now() where id=$2`, [nextBalance, wallet.id]);
      const txn = (
        await tx.query<any>(
          `insert into wallet_txn (org_id, wallet_id, student_id, direction, type, amount, balance_after, bill_id, note, created_by)
           values ($1,$2,$3,'debit','bill',$4,$5,$6,'预存金抵扣账单',$7) returning id`,
          [req.auth.orgId, wallet.id, studentId, amount, nextBalance, bill.id, req.auth.userId],
        )
      )[0];
      return { walletId: wallet.id, balance: nextBalance, paid: amount, billStatus: nextPaid >= Number(bill.amount_due) ? 'paid' : 'partial', txnId: txn.id };
    });
    await recordChange({ auth: req.auth, entityType: 'wallet', entityId: result.walletId, action: 'pay_bill', after: result });
    await log(req, 'ops.wallet.pay_bill', 'wallet', result.walletId, result);
    return { ok: true, ...result };
  });

  app.get('/api/parent/wallet', { preHandler: app.authenticate }, async (req) => {
    const qs = z.object({ studentId: z.string().uuid().optional() }).parse(req.query ?? {});
    const students = await query<any>(
      `select id, name from student where org_id=$1 and parent_user_id=$2 ${qs.studentId ? 'and id=$3' : ''} order by created_at`,
      qs.studentId ? [req.auth.orgId, req.auth.userId, qs.studentId] : [req.auth.orgId, req.auth.userId],
    );
    if (!students.length) throw new NotFoundError('没有可查看的孩子');
    const ids = students.map((s) => s.id);
    const wallets = await query<any>(
      `select student_id, balance from wallet where org_id=$1 and student_id = any($2::uuid[])`,
      [req.auth.orgId, `{${ids.join(',')}}`],
    );
    const txns = await query<any>(
      `select student_id, direction, type, amount, balance_after, note, created_at from wallet_txn
       where org_id=$1 and student_id = any($2::uuid[]) order by created_at desc limit 50`,
      [req.auth.orgId, `{${ids.join(',')}}`],
    );
    const map = new Map(students.map((s) => [s.id, { studentId: s.id, studentName: s.name, balance: 0 }]));
    for (const w of wallets) {
      const item = map.get(w.student_id);
      if (item) item.balance = Number(w.balance);
    }
    return {
      items: [...map.values()],
      transactions: txns.map((t) => ({ ...t, amount: Number(t.amount), balance_after: Number(t.balance_after), studentName: map.get(t.student_id)?.studentName })),
      boundary: '预存金由机构线下/线上收款后入账；家长端仅查看，不直接发起支付（支付通道未配置）',
    };
  });

  // ------------------------------------------------------------ 优惠券中心
  app.get('/api/ops/coupons', { preHandler: app.authenticate }, async (req) => {
    requirePermission(req.auth, 'finance:read');
    const rows = await query<any>(
      `select c.*,
              (select count(*)::int from coupon_issue i where i.coupon_id=c.id and i.status='unused') as unused,
              (select count(*)::int from coupon_issue i where i.coupon_id=c.id and i.status='used') as used_count
       from coupon c where c.org_id=$1 order by c.created_at desc`,
      [req.auth.orgId],
    );
    return {
      items: rows.map((c) => ({ ...c, value: Number(c.value), min_amount: Number(c.min_amount) })),
      boundary: '券为机构自建营销券，仅支持本地核销；微信卡券/支付立减需外部配置（unconfigured）',
    };
  });

  app.post('/api/ops/coupons', { preHandler: app.authenticate }, async (req) => {
    requirePermission(req.auth, 'finance:create');
    const body = z
      .object({
        name: z.string().min(2).max(40),
        code: z.string().min(2).max(20).optional(),
        kind: z.enum(['amount', 'percent']),
        value: z.number().positive(),
        minAmount: z.number().min(0).default(0),
        total: z.number().int().min(1).max(10000).default(100),
        validFrom: z.string().optional(),
        validTo: z.string().optional(),
      })
      .parse(req.body ?? {});
    if (body.kind === 'percent' && body.value > 100) throw new ConflictError('百分比折扣不能超过 100');
    const code = (body.code ?? `C${Date.now().toString(36).toUpperCase()}`).toUpperCase();
    const row = (
      await query<any>(
        `insert into coupon (org_id, code, name, kind, value, min_amount, total, valid_from, valid_to, created_by)
         values ($1,$2,$3,$4,$5,$6,$7,coalesce($8::date,current_date),coalesce($9::date,current_date+90),$10)
         on conflict (org_id, code) do nothing returning *`,
        [req.auth.orgId, code, body.name, body.kind, body.value, body.minAmount, body.total, body.validFrom ?? null, body.validTo ?? null, req.auth.userId],
      )
    )[0];
    if (!row) throw new ConflictError('优惠券编码已存在');
    await log(req, 'ops.coupon.create', 'coupon', row.id, { code, kind: body.kind, value: body.value });
    return { ok: true, ...row, value: Number(row.value), min_amount: Number(row.min_amount) };
  });

  app.post('/api/ops/coupons/:id/issue', { preHandler: app.authenticate }, async (req) => {
    requirePermission(req.auth, 'finance:create');
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const body = z.object({ studentIds: z.array(z.string().uuid()).min(1).max(200) }).parse(req.body ?? {});
    const coupon = (await query<any>(`select * from coupon where org_id=$1 and id=$2`, [req.auth.orgId, id]))[0];
    if (!coupon) throw new NotFoundError('优惠券不存在');
    if (coupon.status !== 'active') throw new ConflictError('优惠券已停用');
    const valid = await query<any>(
      `select id from student where org_id=$1 and id = any($2::uuid[])`,
      [req.auth.orgId, `{${body.studentIds.join(',')}}`],
    );
    const created = await withTx(async (tx) => {
      let n = 0;
      for (const studentId of valid.map((v) => v.id)) {
        const rows = await tx.query<any>(
          `insert into coupon_issue (org_id, coupon_id, student_id) values ($1,$2,$3)
           on conflict (coupon_id, student_id) do nothing returning id`,
          [req.auth.orgId, id, studentId],
        );
        if (rows.length) n += 1;
      }
      await tx.query(
        `update coupon set issued = (select count(*)::int from coupon_issue where coupon_id=$1) where id=$1 and org_id=$2`,
        [id, req.auth.orgId],
      );
      return n;
    });
    await log(req, 'ops.coupon.issue', 'coupon', id, { issued: created, requested: body.studentIds.length });
    return { ok: true, couponId: id, issued: created, skipped: body.studentIds.length - created };
  });

  app.post('/api/ops/coupon-issues/:id/redeem', { preHandler: app.authenticate }, async (req) => {
    requirePermission(req.auth, 'finance:create');
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const body = z.object({ billId: z.string().uuid() }).parse(req.body ?? {});
    const result = await withTx(async (tx) => {
      const issue = (
        await tx.query<any>(
          `select i.*, c.kind, c.value, c.min_amount, c.status as coupon_status,
                  to_char(c.valid_from,'YYYY-MM-DD') as valid_from, to_char(c.valid_to,'YYYY-MM-DD') as valid_to, c.name
           from coupon_issue i join coupon c on c.id=i.coupon_id
           where i.org_id=$1 and i.id=$2 for update`,
          [req.auth.orgId, id],
        )
      )[0];
      if (!issue) throw new NotFoundError('优惠券不存在');
      if (issue.status !== 'unused') throw new ConflictError('该券已使用或已失效');
      if (issue.coupon_status !== 'active') throw new ConflictError('优惠券已停用');
      const now = today();
      if (String(issue.valid_from).slice(0, 10) > now) throw new ConflictError('优惠券尚未生效');
      if (String(issue.valid_to).slice(0, 10) < now) throw new ConflictError('优惠券已过期');
      const bill = (
        await tx.query<any>(`select * from finance_bill where org_id=$1 and id=$2 and student_id=$3 for update`, [
          req.auth.orgId,
          body.billId,
          issue.student_id,
        ])
      )[0];
      if (!bill) throw new NotFoundError('账单不存在或不属于该学员');
      if (!['unpaid', 'partial'].includes(bill.status)) throw new ConflictError('该账单已结清，不能核销优惠券');
      const outstanding = r2(Number(bill.amount_due) - Number(bill.amount_paid));
      if (outstanding < Number(issue.min_amount)) throw new ConflictError(`未达到使用门槛 ¥${Number(issue.min_amount)}`);
      const discount = issue.kind === 'amount'
        ? r2(Math.min(Number(issue.value), outstanding))
        : r2(Math.min(outstanding, (outstanding * Number(issue.value)) / 100));
      if (discount <= 0) throw new ConflictError('抵扣金额为 0');
      const nextDue = r2(Number(bill.amount_due) - discount);
      await tx.query(
        `update finance_bill set amount_due=$1,
           status=case when amount_paid >= $1::numeric then 'paid' when amount_paid > 0 then 'partial' else 'unpaid' end,
           updated_at=now() where id=$2 and org_id=$3`,
        [nextDue, bill.id, req.auth.orgId],
      );
      await tx.query(`update coupon_issue set status='used', bill_id=$1, used_at=now() where id=$2`, [bill.id, id]);
      await tx.query(`update coupon set used=(select count(*)::int from coupon_issue where coupon_id=coupon.id and status='used') where id=$1`, [issue.coupon_id]);
      return { couponName: issue.name, discount, billId: bill.id, remainingDue: nextDue, studentId: issue.student_id };
    });
    await log(req, 'ops.coupon.redeem', 'coupon_issue', id, result);
    return { ok: true, ...result };
  });

  app.get('/api/parent/coupons', { preHandler: app.authenticate }, async (req) => {
    const rows = await query<any>(
      `select i.id, i.status, c.name, c.kind, c.value, c.min_amount, c.valid_from, c.valid_to, s.name as student_name
       from coupon_issue i join coupon c on c.id=i.coupon_id join student s on s.id=i.student_id
       where i.org_id=$1 and s.parent_user_id=$2 order by i.created_at desc`,
      [req.auth.orgId, req.auth.userId],
    );
    return {
      items: rows.map((r) => ({ ...r, value: Number(r.value), min_amount: Number(r.min_amount) })),
      boundary: '优惠券在机构端核销；家长端仅查看，在线核销需外部支付/卡券能力',
    };
  });

  // ------------------------------------------------------------ 退费按剩余课时试算
  app.get('/api/ops/refunds/quote', { preHandler: app.authenticate }, async (req) => {
    requirePermission(req.auth, 'finance:read');
    const qs = z.object({ studentId: z.string().uuid(), billId: z.string().uuid().optional() }).parse(req.query ?? {});
    const student = (await query<any>(`select id, name from student where org_id=$1 and id=$2`, [req.auth.orgId, qs.studentId]))[0];
    if (!student) throw new NotFoundError('学员不存在');
    const bill = qs.billId
      ? (await query<any>(`select * from finance_bill where org_id=$1 and id=$2 and student_id=$3`, [req.auth.orgId, qs.billId, qs.studentId]))[0]
      : null;
    const courses = await query<any>(
      `select sc.id, co.name as course_name, co.price, sc.total_lessons, sc.used_lessons, sc.remaining_lessons,
              sc.expires_at, sc.status
       from student_course sc join course co on co.id=sc.course_id
       where sc.org_id=$1 and sc.student_id=$2 and sc.status='active'
       order by sc.expires_at asc nulls last`,
      [req.auth.orgId, qs.studentId],
    );
    const totalLessons = courses.reduce((n, c) => n + Number(c.total_lessons), 0);
    const billPaid = bill ? Number(bill.amount_paid) : 0;
    const lines = courses.map((c) => {
      const unit = bill && totalLessons > 0
        ? billPaid / totalLessons
        : Number(c.total_lessons) > 0
          ? Number(c.price) / Number(c.total_lessons)
          : 0;
      const expired = c.expires_at ? new Date(c.expires_at).getTime() < Date.now() : false;
      const estimated = expired ? 0 : r2(Number(c.remaining_lessons) * unit);
      return {
        studentCourseId: c.id,
        courseName: c.course_name,
        totalLessons: Number(c.total_lessons),
        usedLessons: Number(c.used_lessons),
        remainingLessons: Number(c.remaining_lessons),
        unitPrice: r2(unit),
        expiresAt: c.expires_at,
        expired,
        estimated,
      };
    });
    let estimatedTotal = r2(lines.reduce((n, l) => n + l.estimated, 0));
    if (bill) estimatedTotal = r2(Math.min(estimatedTotal, billPaid));
    return {
      studentId: qs.studentId,
      studentName: student.name,
      billId: bill?.id ?? null,
      billPaid,
      totalLessons,
      lines,
      estimatedTotal,
      basis: bill
        ? '按账单实收金额 ÷ 总课时得到单价，再乘剩余有效课时（过期课时不计）'
        : '按课程标价 ÷ 总课时得到单价，再乘剩余有效课时（过期课时不计）',
      boundary: '试算仅作参考，实际退费仍需两级审批并按资金流水冲账',
    };
  });

  // ------------------------------------------------------------ 课时有效期
  app.get('/api/ops/lessons/validity', { preHandler: app.authenticate }, async (req) => {
    requirePermission(req.auth, 'student:read');
    const qs = z.object({ studentId: z.string().uuid().optional(), days: z.coerce.number().int().min(1).max(365).default(30) }).parse(req.query ?? {});
    const rows = await query<any>(
      `select sc.id, s.id as student_id, s.name as student_name, co.name as course_name,
              sc.total_lessons, sc.remaining_lessons, sc.expires_at, sc.status,
              (sc.expires_at - current_date) as days_left
       from student_course sc join student s on s.id=sc.student_id join course co on co.id=sc.course_id
       where sc.org_id=$1 and sc.status='active'
         and ($2::uuid is null or s.id=$2)
         and sc.expires_at is not null and sc.expires_at <= current_date + $3::int
       order by sc.expires_at asc`,
      [req.auth.orgId, qs.studentId ?? null, qs.days],
    );
    return {
      items: rows.map((r) => ({ ...r, expired: Number(r.days_left) < 0, remaining_lessons: Number(r.remaining_lessons) })),
      boundary: '过期课时在签到/补课/退费试算中自动拦截，需机构办理延期或续费',
    };
  });

  app.post('/api/ops/lessons/expire-sweep', { preHandler: app.authenticate }, async (req) => {
    requirePermission(req.auth, 'student:update');
    const body = z.object({ dryRun: z.boolean().default(false) }).parse(req.body ?? {});
    const rows = await query<any>(
      `select sc.id, sc.student_id, sc.remaining_lessons, co.name as course_name, s.parent_user_id, s.name as student_name
       from student_course sc join student s on s.id=sc.student_id join course co on co.id=sc.course_id
       where sc.org_id=$1 and sc.status='active' and sc.expires_at is not null and sc.expires_at < current_date`,
      [req.auth.orgId],
    );
    if (body.dryRun) return { dryRun: true, count: rows.length, items: rows };
    const result = await withTx(async (tx) => {
      let notified = 0;
      for (const row of rows) {
        await tx.query(`update student_course set status='expired', updated_at=now() where id=$1 and org_id=$2`, [row.id, req.auth.orgId]);
        if (row.parent_user_id) {
          const ins = await tx.query<any>(
            `insert into notification (org_id, user_id, kind, title, body, payload, channel, dedupe_key)
             values ($1,$2,'finance_reminder','课时已过期',$3,$4,'in_app',$5)
             on conflict (user_id, dedupe_key) do nothing returning id`,
            [
              req.auth.orgId,
              row.parent_user_id,
              `${row.student_name}的${row.course_name}课时已过期，剩余 ${row.remaining_lessons} 课时`,
              JSON.stringify({ studentCourseId: row.id }),
              `lesson-expired:${row.id}`,
            ],
          );
          if (ins.length) notified += 1;
        }
      }
      return { expired: rows.length, notified };
    });
    await log(req, 'ops.lesson.expire_sweep', 'student_course', null, result);
    return { ok: true, ...result };
  });

  // ------------------------------------------------------------ 短信通道
  app.get('/api/ops/sms/status', { preHandler: app.authenticate }, async (req) => {
    requirePermission(req.auth, 'finance:read');
    const configured = Boolean(process.env.SMS_PROVIDER && process.env.SMS_API_KEY);
    const rows = await query<any>(`select status, count(*)::int as c from sms_log where org_id=$1 group by status`, [req.auth.orgId]);
    return {
      provider: process.env.SMS_PROVIDER ?? 'unconfigured',
      configured: false,
      envConfigured: configured,
      counts: rows,
      boundary: '短信服务商未配置，所有短信仅登记为 simulated，不会真实下发；配置后仍需接入网关回调',
    };
  });

  app.post('/api/ops/sms/send', { preHandler: app.authenticate }, async (req) => {
    return smsSend(req);
  });

  // ------------------------------------------------------------ 课前 / 欠费提醒
  app.get('/api/ops/reminders/preview', { preHandler: app.authenticate }, async (req) => {
    requirePermission(req.auth, 'finance:create');
    const qs = z.object({ kind: z.enum(['class', 'arrears']).default('class'), hours: z.coerce.number().int().min(1).max(72).default(24) }).parse(req.query ?? {});
    const items = await collectReminders(req.auth.orgId, qs.kind, qs.hours);
    return { kind: qs.kind, items, count: items.length };
  });

  app.post('/api/ops/reminders/run', { preHandler: app.authenticate }, async (req) => {
    requirePermission(req.auth, 'finance:create');
    const body = z.object({ kind: z.enum(['class', 'arrears']).default('class'), hours: z.number().int().min(1).max(72).default(24) }).parse(req.body ?? {});
    const items = await collectReminders(req.auth.orgId, body.kind, body.hours);
    const result = await withTx(async (tx) => {
      let sent = 0;
      let skipped = 0;
      const detail: Array<Record<string, unknown>> = [];
      for (const it of items) {
        if (!it.parentUserId) {
          skipped += 1;
          detail.push({ ...it, status: 'skipped', reason: '家长账号未绑定' });
          continue;
        }
        const ins = await tx.query<any>(
          `insert into notification (org_id, user_id, kind, title, body, payload, channel, dedupe_key)
           values ($1,$2,$3,$4,$5,$6,'in_app',$7) on conflict (user_id, dedupe_key) do nothing returning id`,
          [
            req.auth.orgId,
            it.parentUserId,
            body.kind === 'class' ? 'trial_reminder' : 'finance_reminder',
            body.kind === 'class' ? '上课提醒' : '欠费提醒',
            it.message,
            JSON.stringify({ kind: body.kind, refId: it.refId, studentId: it.studentId }),
            it.dedupeKey,
          ],
        );
        if (ins.length) {
          sent += 1;
          detail.push({ ...it, status: 'sent' });
        } else {
          skipped += 1;
          detail.push({ ...it, status: 'skipped', reason: '已提醒过' });
        }
        await tx.query(
          `insert into sms_log (org_id, phone, template, content, status) values ($1,$2,$3,$4,'simulated')`,
          [req.auth.orgId, it.phone ?? '', body.kind === 'class' ? 'class_reminder' : 'arrears_reminder', it.message],
        );
        await tx.query(
          `insert into wechat_notify_log (org_id, user_id, template, payload, status)
           values ($1,$2,$3,$4,'simulated')`,
          [req.auth.orgId, it.parentUserId, body.kind === 'class' ? 'class_reminder' : 'arrears_reminder', JSON.stringify({ studentId: it.studentId })],
        );
      }
      const run = (
        await tx.query<any>(
          `insert into reminder_run (org_id, kind, sent, skipped, failed, detail, created_by)
           values ($1,$2,$3,$4,0,$5,$6) returning id`,
          [req.auth.orgId, body.kind, sent, skipped, JSON.stringify(detail), req.auth.userId],
        )
      )[0];
      return { runId: run.id, kind: body.kind, sent, skipped, failed: 0, detail };
    });
    await log(req, 'ops.reminder.run', 'reminder_run', result.runId, { kind: body.kind, sent: result.sent, skipped: result.skipped });
    return {
      ok: true,
      ...result,
      boundary: '站内通知真实写入；短信/企微通道未配置，均登记为 simulated 不实际下发',
    };
  });

  app.get('/api/ops/reminders/runs', { preHandler: app.authenticate }, async (req) => {
    requirePermission(req.auth, 'finance:create');
    const rows = await query<any>(`select * from reminder_run where org_id=$1 order by created_at desc limit 20`, [req.auth.orgId]);
    return { items: rows };
  });
}

async function smsSend(req: FastifyRequest) {
  requirePermission(req.auth, 'finance:create');
  const body = z
    .object({ phone: z.string().min(5).max(20), template: z.string().min(2).max(40), content: z.string().min(2).max(200) })
    .parse(req.body ?? {});
  const row = (
    await query<any>(
      `insert into sms_log (org_id, phone, template, content, provider, status, error)
       values ($1,$2,$3,$4,$5,'simulated','短信服务商未配置，未真实下发') returning *`,
      [req.auth.orgId, body.phone, body.template, body.content, process.env.SMS_PROVIDER ?? 'unconfigured'],
    )
  )[0];
  await log(req, 'ops.sms.send_simulated', 'sms_log', row.id, { phone: body.phone.slice(-4), template: body.template });
  return {
    ok: true,
    id: row.id,
    status: 'simulated',
    provider: row.provider,
    boundary: '短信服务商未配置（sandbox）：仅登记日志，未真实下发',
  };
}

async function collectReminders(orgId: string, kind: 'class' | 'arrears', hours: number) {
  if (kind === 'class') {
    const rows = await query<any>(
      `select cs.id as schedule_id, cs.start_at, cg.name as class_name, co.name as course_name,
              s.id as student_id, s.name as student_name, s.parent_phone as phone, s.parent_user_id
       from class_schedule cs
       join class_group cg on cg.id=cs.class_group_id
       join course co on co.id=cs.course_id
       join student s on s.class_group_id=cs.class_group_id and s.status='active'
       where cs.org_id=$1 and cs.status='scheduled'
         and cs.start_at >= now() and cs.start_at <= now() + interval '1 hour' * $2
       order by cs.start_at asc limit 200`,
      [orgId, hours],
    );
    return rows.map((r) => ({
      refId: r.schedule_id,
      studentId: r.student_id,
      studentName: r.student_name,
      parentUserId: r.parent_user_id,
      phone: r.phone,
      message: `${r.student_name}的${r.course_name}课将于 ${new Date(r.start_at).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })} 开始（${r.class_name}），请提前 10 分钟到校。`,
      dedupeKey: `class-remind:${r.schedule_id}:${r.student_id}:${today()}`,
      startAt: r.start_at,
    }));
  }
  const rows = await query<any>(
    `select b.id as bill_id, b.title, b.amount_due, b.amount_paid,
            s.id as student_id, s.name as student_name, s.parent_phone as phone, s.parent_user_id
     from finance_bill b join student s on s.id=b.student_id
     where b.org_id=$1 and b.status in ('unpaid','partial') and s.status='active'
     order by b.due_date asc nulls last limit 200`,
    [orgId],
  );
  return rows.map((r) => ({
    refId: r.bill_id,
    studentId: r.student_id,
    studentName: r.student_name,
    parentUserId: r.parent_user_id,
    phone: r.phone,
    message: `${r.student_name}的「${r.title}」还有 ¥${r2(Number(r.amount_due) - Number(r.amount_paid))} 未结清，请及时缴费。`,
    dedupeKey: `arrears-remind:${r.bill_id}:${today()}`,
  }));
}
