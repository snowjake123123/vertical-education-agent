import crypto from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import cron from 'node-cron';
import { query, withTx } from '../../db/client';
import type { AuthContext } from '../../shared/permissions';
import { AppError, ConflictError, ForbiddenError, NotFoundError } from '../../shared/errors';
import { Params, scopeFragment } from '../../shared/scope-sql';
import { auditRest, landingUrl, PUBLIC_BASE_URL, qrSvg, requirePermission } from './service';
import { runDigestAll, computeReportMetrics } from '../push/digest';
import { rescheduleDigest } from '../push/routes';
import { env } from '../../config/env';

function guard(auth: AuthContext, code: string) {
  requirePermission(auth, code);
}

async function log(req: FastifyRequest, action: string, resourceType: string, resourceId?: string | null, after?: Record<string, unknown> | null) {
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

async function scopedStudent(auth: AuthContext, studentId: string) {
  const p = new Params();
  const rows = await query<any>(
    `select s.* from student s where ${scopeFragment('student', 's', auth, p)} and s.id = ${p.add(studentId)} limit 1`,
    p.values,
  );
  if (!rows[0]) throw new ForbiddenError('SCOPE_DENIED', '学员不在你的数据范围内');
  return rows[0];
}

function esc(input: unknown): string {
  return String(input ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function svgPage(title: string, body: string, width = 420, height = 640) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
<stop offset="0%" stop-color="#1d4ed8"/><stop offset="100%" stop-color="#0ea5e9"/></linearGradient></defs>
<rect width="100%" height="100%" fill="url(#g)"/>
<rect x="20" y="20" width="${width - 40}" height="${height - 40}" rx="20" fill="#ffffff" opacity="0.96"/>
<text x="40" y="64" font-size="22" font-weight="700" fill="#0f172a">${esc(title)}</text>
${body}
<text x="40" y="${height - 36}" font-size="11" fill="#94a3b8">启明教育 · 教育业务 Agent 生成</text>
</svg>`;
}

/** 招生活动模板库：模板 + 可落地动作步骤（M1-01） */
const TEMPLATE_LIBRARY = [
  {
    key: 'trial_class',
    name: '0 元试听课',
    headline: '0 元试听，先体验再决定',
    bullets: ['小班教学', '课后学情反馈', '到店礼品'],
    days: 14,
    channels: ['朋友圈', '企微群', '门店海报'],
    kpi: '到店率 / 试听转化率',
    steps: [
      { title: '生成活动落地页与二维码', owner: '运营', dueOffsetDays: 0 },
      { title: '顾问朋友圈 + 企微群分发', owner: '顾问', dueOffsetDays: 1 },
      { title: '到店试听并记录反馈', owner: '老师', dueOffsetDays: 3 },
      { title: '试听后 48 小时内回访转化', owner: '顾问', dueOffsetDays: 5 },
    ],
  },
  {
    key: 'group_buy',
    name: '3 人拼团',
    headline: '3 人成团，立减 1000 元',
    bullets: ['团长额外赠课', '7 天内成团', '支持转赠'],
    days: 10,
    channels: ['朋友圈', '老生家长群'],
    kpi: '成团数 / 带来线索数',
    steps: [
      { title: '配置拼团价与名额', owner: '运营', dueOffsetDays: 0 },
      { title: '老生家长群发起拼团', owner: '顾问', dueOffsetDays: 1 },
      { title: '跟进未成团订单', owner: '顾问', dueOffsetDays: 4 },
      { title: '成团后统一排课', owner: '教务', dueOffsetDays: 7 },
    ],
  },
  {
    key: 'limited_discount',
    name: '限时折扣',
    headline: '限时 8 折，仅剩 3 天',
    bullets: ['限额 30 名', '老生续费同享', '不满意可退'],
    days: 7,
    channels: ['短信', '朋友圈', '公众号'],
    kpi: '线索量 / 成交额',
    steps: [
      { title: '设置折扣与截止时间', owner: '运营', dueOffsetDays: 0 },
      { title: '短信 + 朋友圈触达', owner: '顾问', dueOffsetDays: 0 },
      { title: '到期前 24 小时二次提醒', owner: '顾问', dueOffsetDays: 5 },
      { title: '活动复盘并归档', owner: '运营', dueOffsetDays: 7 },
    ],
  },
  {
    key: 'referral',
    name: '老带新',
    headline: '老带新，双方各得 200 元课时',
    bullets: ['推荐即得', '报名后结算', '可叠加'],
    days: 30,
    channels: ['成长海报', '家长群', '企微'],
    kpi: '推荐人数 / 报名转化',
    steps: [
      { title: '为在读学员生成推荐海报', owner: '老师', dueOffsetDays: 0 },
      { title: '家长分享到朋友圈/群', owner: '家长', dueOffsetDays: 1 },
      { title: '新客报名后归因推荐人', owner: '顾问', dueOffsetDays: 7 },
      { title: '结算推荐奖励', owner: '财务', dueOffsetDays: 30 },
    ],
  },
] as const;

const TEMPLATE_MAP = Object.fromEntries(TEMPLATE_LIBRARY.map((t) => [t.key, t]));

/** 微信支付 v2（Native）签名与 XML 工具；未配置商户号时只走 sandbox */
function md5Sign(params: Record<string, string | number>, key: string): string {
  const str =
    Object.keys(params)
      .filter((k) => params[k] !== undefined && params[k] !== null && String(params[k]) !== '')
      .sort()
      .map((k) => `${k}=${params[k]}`)
      .join('&') + `&key=${key}`;
  return crypto.createHash('md5').update(str, 'utf8').digest('hex').toUpperCase();
}

function xmlField(xml: string, tag: string): string {
  const m = xml.match(new RegExp(`<${tag}>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?</${tag}>`));
  return m?.[1]?.trim() ?? '';
}

function xmlEscape(v: string): string {
  return v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

async function settleIntent(intentId: string, note: string) {
  const rows = await query<any>(`select * from payment_intent where id=$1`, [intentId]);
  const it = rows[0];
  if (!it) throw new NotFoundError('支付单不存在');
  if (it.status === 'paid') return { alreadyPaid: true, intent: it };
  await withTx(async (tx) => {
    const pay = await tx.query<{ id: string }>(
      `insert into payment (org_id, student_id, bill_id, direction, amount, method, note)
       values ($1,$2,$3,'receipt',$4,'wechat',$5) returning id`,
      [it.org_id, it.student_id, it.bill_id, it.amount, note],
    );
    if (it.bill_id) {
      const bill = await tx.query<any>(`select amount_due, amount_paid from finance_bill where id=$1`, [it.bill_id]);
      if (bill[0]) {
        const paid = Number(bill[0].amount_paid) + Number(it.amount);
        const due = Number(bill[0].amount_due);
        await tx.query(`update finance_bill set amount_paid=$1, status=$2, updated_at=now() where id=$3`, [
          paid,
          paid >= due ? 'paid' : 'partial',
          it.bill_id,
        ]);
      }
    }
    if (it.order_id) {
      const order = await tx.query<any>(`select final_amount, paid_amount from enrollment_order where id=$1`, [it.order_id]);
      if (order[0]) {
        const paid = Number(order[0].paid_amount) + Number(it.amount);
        await tx.query(`update enrollment_order set paid_amount=$1, status=$2 where id=$3`, [
          paid,
          paid >= Number(order[0].final_amount) ? 'paid' : 'partial',
          it.order_id,
        ]);
      }
    }
    await tx.query(`update payment_intent set status='paid', paid_at=now() where id=$1`, [intentId]);
    await tx.query(
      `insert into ops_change_log (org_id, entity_type, entity_id, action, after, created_by)
       values ($1,'payment_intent',$2,'paid',$3,$4)`,
      [it.org_id, intentId, JSON.stringify({ paymentId: pay[0].id, amount: Number(it.amount), note }), it.created_by ?? null],
    );
  });
  return { alreadyPaid: false, intent: it };
}

export function registerParityOpsRoutes(app: FastifyInstance) {
  // XML 回调需要原始字符串
  app.addContentTypeParser(['text/xml', 'application/xml'], { parseAs: 'string' }, (_req, body, done) => done(null, body));

  // ============================================================ M1-01 招生模板库
  app.get('/api/ops/campaign-templates', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'lead:read');
    return {
      items: TEMPLATE_LIBRARY.map((t) => ({
        ...t,
        steps: t.steps.map((s, i) => ({ ...s, order: i + 1 })),
      })),
      boundary: '模板只生成活动方案与动作清单；落地页、二维码、报名建线索均由系统真实生成。',
    };
  });

  app.post('/api/ops/campaigns/from-template', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'lead:create');
    const body = z
      .object({
        templateKey: z.enum(['trial_class', 'group_buy', 'limited_discount', 'referral']),
        name: z.string().min(2).max(40).optional(),
        courseId: z.string().uuid().optional(),
        price: z.coerce.number().min(0).default(0),
        originalPrice: z.coerce.number().min(0).optional(),
        quota: z.coerce.number().int().min(1).max(500).default(30),
        campusId: z.string().uuid().optional(),
        assigneeUserId: z.string().uuid().optional(),
      })
      .parse(req.body ?? {});
    const tpl = TEMPLATE_MAP[body.templateKey];
    const name = body.name || `${tpl.name}活动`;
    const slug = `camp-${crypto.randomBytes(4).toString('hex')}`;
    const campaign = await query<{ id: string; slug: string }>(
      `insert into campaign (org_id, campus_id, name, slug, template_key, campaign_type, course_id,
         price, original_price, quota, starts_at, ends_at, status, settings, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,current_date,current_date+($11::int),'active',$12,$13)
       returning id, slug`,
      [
        req.auth.orgId,
        body.campusId ?? req.auth.campusIds[0] ?? null,
        name,
        slug,
        body.templateKey,
        body.templateKey === 'group_buy' ? 'group_buy' : body.templateKey === 'limited_discount' ? 'limited' : 'template',
        body.courseId ?? null,
        body.price,
        body.originalPrice ?? null,
        body.quota,
        tpl.days,
        JSON.stringify({ headline: tpl.headline, bullets: tpl.bullets, templateName: tpl.name }),
        req.auth.userId,
      ],
    );
    const assignee = body.assigneeUserId ?? req.auth.userId;
    const tasks: any[] = [];
    for (const step of tpl.steps) {
      const dueAt = new Date(Date.now() + step.dueOffsetDays * 86400000).toISOString();
      const task = await query<any>(
        `insert into task (org_id, campus_id, title, description, type, priority, status, assignee_user_id, creator_user_id, due_at)
         values ($1,$2,$3,$4,'ops','medium','pending',$5,$6,$7) returning id, title, due_at`,
        [
          req.auth.orgId,
          body.campusId ?? req.auth.campusIds[0] ?? null,
          `${name} · ${step.title}`,
          `由模板「${tpl.name}」生成，负责人：${step.owner}`,
          assignee,
          req.auth.userId,
          dueAt,
        ],
      );
      tasks.push({ ...task[0], owner: step.owner });
    }
    await log(req, 'ops.campaign.from_template', 'campaign', campaign[0].id, { templateKey: body.templateKey, tasks: tasks.length });
    return {
      campaign: {
        id: campaign[0].id,
        name,
        slug: campaign[0].slug,
        landingUrl: landingUrl(campaign[0].slug),
        qrUrl: `${PUBLIC_BASE_URL}/api/public/campaigns/${campaign[0].slug}/qr.svg`,
        posterUrl: `${PUBLIC_BASE_URL}/api/ops/campaigns/${campaign[0].id}/poster.svg`,
      },
      plan: { headline: tpl.headline, bullets: tpl.bullets, days: tpl.days, channels: tpl.channels, kpi: tpl.kpi },
      tasks,
    };
  });

  // 活动海报（带追踪参数），用于朋友圈/群分享（M1-07）
  app.get('/api/ops/campaigns/:id/poster.svg', { preHandler: app.authenticate }, async (req, reply) => {
    guard(req.auth, 'lead:read');
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const rows = await query<any>(`select * from campaign where org_id=$1 and id=$2`, [req.auth.orgId, id]);
    const ca = rows[0];
    if (!ca) throw new NotFoundError('活动不存在');
    const url = landingUrl(ca.slug, `poster-${ca.id.slice(0, 6)}`);
    const qr = await qrSvg(url, 190);
    const inner = qr.replace(/^<\?xml[^>]*>/, '').replace(/<svg[^>]*>/, '').replace(/<\/svg>$/, '');
    const settings = ca.settings ?? {};
    const bullets = Array.isArray(settings.bullets) ? settings.bullets.slice(0, 3) : [];
    const body = `
<text x="40" y="104" font-size="13" fill="#475569">${esc(settings.headline ?? '限时招生活动')}</text>
${bullets.map((b: string, i: number) => `<text x="40" y="${136 + i * 24}" font-size="12" fill="#334155">· ${esc(b)}</text>`).join('')}
<g transform="translate(40,230)">${inner}</g>
<text x="250" y="290" font-size="14" font-weight="600" fill="#0f172a">${esc(ca.name)}</text>
<text x="250" y="316" font-size="12" fill="#0f172a">${Number(ca.price) > 0 ? `¥${Number(ca.price)}` : '免费试听'}${ca.original_price ? `　原价 ¥${Number(ca.original_price)}` : ''}</text>
<text x="250" y="342" font-size="11" fill="#64748b">扫码报名 · 名额 ${ca.quota}</text>
<text x="250" y="366" font-size="10" fill="#94a3b8">追踪码 poster-${esc(ca.id.slice(0, 6))}</text>`;
    return reply.type('image/svg+xml').send(svgPage('把好课分享给朋友', body, 440, 460));
  });

  // ============================================================ M3 UI 支撑
  app.get('/api/ops/students-lite', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'student:read');
    const qs = z
      .object({ keyword: z.string().max(40).optional(), status: z.enum(['active', 'paused', 'left', 'all']).default('active'), limit: z.coerce.number().min(1).max(200).default(100) })
      .parse(req.query ?? {});
    const p = new Params();
    const scope = scopeFragment('student', 's', req.auth, p);
    const statusSql = qs.status === 'all' ? '' : `and s.status = ${p.add(qs.status)}`;
    const kw = qs.keyword ? p.add(`%${qs.keyword}%`) : null;
    const rows = await query<any>(
      `select s.id, s.name, s.status, s.parent_phone, s.class_group_id, cg.name as class_name,
              co.name as course_name, c.name as campus_name
       from student s
       left join class_group cg on cg.id=s.class_group_id
       left join course co on co.id=cg.course_id
       left join campus c on c.id=s.campus_id
       where ${scope} ${statusSql} ${kw ? `and (s.name ilike ${kw} or s.parent_phone ilike ${kw})` : ''}
       order by s.name limit ${p.add(qs.limit)}`,
      p.values,
    );
    return { items: rows };
  });

  app.get('/api/ops/classes-lite', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'course:read');
    const rows = await query<any>(
      `select cg.id, cg.name, cg.capacity, cg.enrolled_count, cg.teacher_id,
              co.name as course_name, c.name as campus_name, u.name as teacher_name
       from class_group cg
       left join course co on co.id=cg.course_id
       left join campus c on c.id=cg.campus_id
       left join app_user u on u.id=cg.teacher_id
       where cg.org_id=$1 and cg.status='active' order by cg.name`,
      [req.auth.orgId],
    );
    return { items: rows };
  });

  app.get('/api/ops/students/:id/status-log', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'student:read');
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    await scopedStudent(req.auth, id);
    const rows = await query<any>(
      `select l.*, u.name as operator_name from student_status_log l
       left join app_user u on u.id=l.created_by where l.org_id=$1 and l.student_id=$2
       order by l.created_at desc limit 50`,
      [req.auth.orgId, id],
    );
    return { items: rows };
  });

  // ============================================================ M5-03 教案引用
  app.post('/api/ops/lesson-plans/:id/cite', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'course:read');
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const rows = await query<any>(
      `select lp.*, co.name as course_name, u.name as author_name from lesson_plan lp
       left join course co on co.id=lp.course_id left join app_user u on u.id=lp.created_by
       where lp.org_id=$1 and lp.id=$2`,
      [req.auth.orgId, id],
    );
    if (!rows[0]) throw new NotFoundError('教案不存在');
    await query(
      `insert into ops_change_log (org_id, entity_type, entity_id, action, after, created_by)
       values ($1,'lesson_plan',$2,'cite',$3,$4)`,
      [req.auth.orgId, id, JSON.stringify({ title: rows[0].title, courseId: rows[0].course_id }), req.auth.userId],
    );
    await log(req, 'academic.lesson_plan.cite', 'course', id, { title: rows[0].title });
    return { ok: true, plan: rows[0], message: `已引用《${rows[0].title}》，可在此基础上调整后另存` };
  });

  // ============================================================ M7-07 收据/发票申请
  app.post('/api/ops/receipts/request', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'finance:create');
    const body = z
      .object({ paymentId: z.string().uuid(), rtype: z.enum(['receipt', 'invoice']).default('receipt'), remark: z.string().max(200).optional() })
      .parse(req.body ?? {});
    const pay = await query<any>(`select * from payment where org_id=$1 and id=$2`, [req.auth.orgId, body.paymentId]);
    if (!pay[0]) throw new NotFoundError('收款流水不存在');
    const exists = await query<any>(
      `select * from receipt where org_id=$1 and payment_id=$2 and rtype=$3 and status in ('requested','issued') limit 1`,
      [req.auth.orgId, body.paymentId, body.rtype],
    );
    if (exists[0]) return { ...exists[0], duplicate: true };
    const no = `${body.rtype === 'invoice' ? 'INV' : 'RC'}${new Date().toISOString().slice(0, 10).replace(/-/g, '')}${String(Date.now()).slice(-5)}`;
    const rows = await query<any>(
      `insert into receipt (org_id, payment_id, student_id, no, rtype, amount, status)
       values ($1,$2,$3,$4,$5,$6,'requested') returning *`,
      [req.auth.orgId, body.paymentId, pay[0].student_id, no, body.rtype, pay[0].amount],
    );
    await log(req, 'finance.receipt.request', 'finance', rows[0].id, { paymentId: body.paymentId, rtype: body.rtype, remark: body.remark ?? null });
    return { ...rows[0], boundary: body.rtype === 'invoice' ? '发票申请已登记，真实开票需对接税务/服务商；此处只保证申请入口与状态流转。' : null };
  });

  app.post('/api/ops/receipts/:id/issue', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'finance:create');
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const rows = await query<any>(`select * from receipt where org_id=$1 and id=$2`, [req.auth.orgId, id]);
    if (!rows[0]) throw new NotFoundError('收据/发票不存在');
    if (rows[0].status === 'void') throw new ConflictError('已作废，不能开具');
    await query(`update receipt set status='issued' where id=$1`, [id]);
    await log(req, 'finance.receipt.issue', 'finance', id, { rtype: rows[0].rtype, no: rows[0].no });
    return { ok: true, id, status: 'issued', no: rows[0].no, rtype: rows[0].rtype };
  });

  // 家长自助申请收据
  app.get('/api/parent/receipts', { preHandler: app.authenticate }, async (req) => {
    const rows = await query<any>(
      `select r.*, s.name as student_name from receipt r join student s on s.id=r.student_id
       where r.org_id=$1 and s.parent_user_id=$2 order by r.created_at desc limit 50`,
      [req.auth.orgId, req.auth.userId],
    );
    return { items: rows };
  });

  app.post('/api/parent/receipts/request', { preHandler: app.authenticate }, async (req) => {
    const body = z.object({ paymentId: z.string().uuid(), rtype: z.enum(['receipt', 'invoice']).default('receipt') }).parse(req.body ?? {});
    const rows = await query<any>(
      `select p.* from payment p join student s on s.id=p.student_id
       where p.org_id=$1 and p.id=$2 and s.parent_user_id=$3`,
      [req.auth.orgId, body.paymentId, req.auth.userId],
    );
    if (!rows[0]) throw new ForbiddenError('SCOPE_DENIED', '只能为本人子女的收款申请收据');
    const exists = await query<any>(
      `select * from receipt where org_id=$1 and payment_id=$2 and rtype=$3 and status in ('requested','issued') limit 1`,
      [req.auth.orgId, body.paymentId, body.rtype],
    );
    if (exists[0]) return { ...exists[0], duplicate: true };
    const no = `${body.rtype === 'invoice' ? 'INV' : 'RC'}${new Date().toISOString().slice(0, 10).replace(/-/g, '')}${String(Date.now()).slice(-5)}`;
    const created = await query<any>(
      `insert into receipt (org_id, payment_id, student_id, no, rtype, amount, status)
       values ($1,$2,$3,$4,$5,$6,'requested') returning *`,
      [req.auth.orgId, body.paymentId, rows[0].student_id, no, body.rtype, rows[0].amount],
    );
    return created[0];
  });

  // ============================================================ M9-05 / M12-09 定时订阅与执行记录
  app.get('/api/ops/report-templates', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'report:read');
    const rows = await query<any>(
      `select * from report_template where org_id=$1 order by created_at desc limit 20`,
      [req.auth.orgId],
    );
    return { items: rows };
  });

  app.post('/api/ops/report-templates', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'report:read');
    const body = z
      .object({
        name: z.string().min(2).max(40),
        metrics: z.array(z.enum(['leads', 'trials', 'conversions', 'revenue', 'attendance'])).min(1).max(5),
        recipients: z.array(z.string().uuid()).max(20).default([]),
      })
      .parse(req.body ?? {});
    const rows = await query<any>(
      `insert into report_template (org_id, name, metrics, recipients, period, created_by)
       values ($1,$2,$3,$4,'week',$5) returning *`,
      [req.auth.orgId, body.name, JSON.stringify(body.metrics), JSON.stringify(body.recipients), req.auth.userId],
    );
    await log(req, 'ops.report_template.create', 'org', req.auth.orgId, { templateId: rows[0].id, metrics: body.metrics });
    return rows[0];
  });

  app.get('/api/ops/report-templates/:id/preview', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'report:read');
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const rows = await query<any>(`select * from report_template where org_id=$1 and id=$2`, [req.auth.orgId, id]);
    if (!rows[0]) throw new NotFoundError('报表模板不存在');
    const metrics = await computeReportMetrics(req.auth.orgId, rows[0].metrics ?? []);
    return { template: rows[0], period: 'week', metrics };
  });

  app.get('/api/ops/digest/subscription', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'report:read');
    const org = await query<any>(`select settings from org where id=$1`, [req.auth.orgId]);
    const settings = org[0]?.settings ?? {};
    const expr = String(settings.digestCron ?? env.DIGEST_CRON);
    return {
      cron: expr,
      timezone: env.DEFAULT_TIMEZONE,
      enabled: env.DIGEST_ENABLED && settings.digestEnabled !== false,
      defaultCron: env.DIGEST_CRON,
      templateId: settings.digestTemplateId ?? null,
      nextRun: nextRunOf(expr),
      boundary: '定时任务由服务端 node-cron 执行；执行记录见 /api/ops/digest/runs。',
    };
  });

  app.put('/api/ops/digest/subscription', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'org:manage');
    const body = z
      .object({ cron: z.string().min(5).max(60), enabled: z.boolean().default(true), templateId: z.string().uuid().nullable().optional() })
      .parse(req.body ?? {});
    if (!cron.validate(body.cron)) throw new AppError('VALIDATION_FAILED', 'cron 表达式不合法', 400);
    const org = await query<any>(`select settings from org where id=$1`, [req.auth.orgId]);
    const settings = {
      ...(org[0]?.settings ?? {}),
      digestCron: body.cron,
      digestEnabled: body.enabled,
      digestTemplateId: body.templateId === undefined ? org[0]?.settings?.digestTemplateId ?? null : body.templateId,
    };
    await query(`update org set settings=$1, updated_at=now() where id=$2`, [JSON.stringify(settings), req.auth.orgId]);
    rescheduleDigest(body.cron);
    await log(req, 'ops.digest.subscription', 'org', req.auth.orgId, { cron: body.cron, enabled: body.enabled, templateId: settings.digestTemplateId });
    return { ok: true, cron: body.cron, enabled: body.enabled, timezone: env.DEFAULT_TIMEZONE, templateId: settings.digestTemplateId, nextRun: nextRunOf(body.cron) };
  });

  app.get('/api/ops/digest/runs', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'report:read');
    const rows = await query<any>(
      `select l.id, l.action, l.after, l.created_at, u.name as operator_name
       from ops_change_log l left join app_user u on u.id=l.created_by
       where l.org_id=$1 and l.entity_type='digest' order by l.created_at desc limit 20`,
      [req.auth.orgId],
    );
    return {
      items: rows,
      scheduler: { cron: env.DIGEST_CRON, timezone: env.DEFAULT_TIMEZONE, enabled: env.DIGEST_ENABLED },
    };
  });

  app.post('/api/ops/digest/run-now', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'report:read');
    const result = await runDigestAll();
    await query(
      `insert into ops_change_log (org_id, entity_type, entity_id, action, after, created_by)
       values ($1,'digest',$1,'run_all',$2,$3)`,
      [req.auth.orgId, JSON.stringify(result), req.auth.userId],
    );
    await log(req, 'ops.digest.run_now', 'org', req.auth.orgId, result);
    return { ok: true, ...result };
  });

  // ============================================================ M12-10 AI 相册
  app.get('/api/ops/students/:id/album', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'student:read');
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const student = await scopedStudent(req.auth, id);
    const albums = await query<any>(
      `select * from student_album where org_id=$1 and student_id=$2 order by created_at desc limit 1`,
      [req.auth.orgId, id],
    );
    if (!albums[0]) return { student: { id, name: student.name }, album: null, items: [] };
    const items = await query<any>(
      `select id, url, caption, sort_no from student_album_item where album_id=$1 order by sort_no, created_at`,
      [albums[0].id],
    );
    return {
      student: { id, name: student.name },
      album: { ...albums[0], publicUrl: `${PUBLIC_BASE_URL}/album/${albums[0].token}` },
      items,
    };
  });

  app.post('/api/ops/students/:id/album', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'student:update');
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const body = z
      .object({
        title: z.string().min(2).max(40).default('成长影集'),
        photos: z
          .array(z.object({ url: z.string().url().max(600), caption: z.string().max(60).optional() }))
          .min(1)
          .max(30),
      })
      .parse(req.body ?? {});
    const student = await scopedStudent(req.auth, id);
    const token = crypto.randomBytes(12).toString('hex');
    const album = await query<any>(
      `insert into student_album (org_id, student_id, title, token, created_by) values ($1,$2,$3,$4,$5) returning *`,
      [req.auth.orgId, id, body.title, token, req.auth.userId],
    );
    let sort = 0;
    for (const photo of body.photos) {
      await query(
        `insert into student_album_item (org_id, album_id, url, caption, sort_no) values ($1,$2,$3,$4,$5)`,
        [req.auth.orgId, album[0].id, photo.url, photo.caption ?? null, sort++],
      );
    }
    await log(req, 'student.album.create', 'student', id, { albumId: album[0].id, photos: body.photos.length });
    return {
      album: { ...album[0], publicUrl: `${PUBLIC_BASE_URL}/album/${token}` },
      student: { id, name: student.name },
      count: body.photos.length,
      shareable: true,
    };
  });

  app.post('/api/ops/students/:id/album/:albumId/items', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'student:update');
    const { id, albumId } = z.object({ id: z.string().uuid(), albumId: z.string().uuid() }).parse(req.params);
    const body = z.object({ url: z.string().url().max(600), caption: z.string().max(60).optional() }).parse(req.body ?? {});
    await scopedStudent(req.auth, id);
    const album = await query<any>(`select * from student_album where org_id=$1 and id=$2 and student_id=$3`, [req.auth.orgId, albumId, id]);
    if (!album[0]) throw new NotFoundError('影集不存在');
    const max = await query<any>(`select coalesce(max(sort_no),0)::int as m from student_album_item where album_id=$1`, [albumId]);
    const item = await query<any>(
      `insert into student_album_item (org_id, album_id, url, caption, sort_no) values ($1,$2,$3,$4,$5) returning *`,
      [req.auth.orgId, albumId, body.url, body.caption ?? null, (max[0]?.m ?? 0) + 1],
    );
    await log(req, 'student.album.item', 'student', id, { albumId });
    return item[0];
  });

  app.get('/api/public/album/:token', async (req, reply) => {
    const { token } = z.object({ token: z.string().min(8).max(80) }).parse(req.params);
    const rows = await query<any>(
      `select a.*, s.name as student_name from student_album a join student s on s.id=a.student_id where a.token=$1`,
      [token],
    );
    const album = rows[0];
    if (!album) return reply.code(404).type('text/html; charset=utf-8').send('<h1>影集不存在或已失效</h1>');
    const items = await query<any>(
      `select url, caption from student_album_item where album_id=$1 order by sort_no, created_at`,
      [album.id],
    );
    const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>${esc(album.title)} · ${esc(album.student_name)}</title>
<style>body{font-family:system-ui,-apple-system,sans-serif;margin:0;background:#f8fafc;color:#0f172a}
header{padding:28px 20px 12px;text-align:center}h1{font-size:20px;margin:0 0 6px}p{color:#64748b;margin:0}
.grid{display:grid;grid-template-columns:repeat(2,1fr);gap:10px;padding:16px;max-width:720px;margin:0 auto}
figure{margin:0;background:#fff;border-radius:14px;overflow:hidden;box-shadow:0 6px 18px rgba(15,23,42,.08)}
img{width:100%;height:160px;object-fit:cover;display:block}
figcaption{padding:8px 10px;font-size:12px;color:#475569}</style></head>
<body><header><h1>${esc(album.title)}</h1><p>${esc(album.student_name)} · 共 ${items.length} 张</p></header>
<div class="grid">${items
      .map(
        (it) =>
          `<figure><img src="${esc(it.url)}" alt="${esc(it.caption ?? '成长瞬间')}" loading="lazy"/><figcaption>${esc(it.caption ?? '成长瞬间')}</figcaption></figure>`,
      )
      .join('')}</div></body></html>`;
    return reply.type('text/html; charset=utf-8').send(html);
  });

  // ============================================================ M7-08 在线收款
  app.get('/api/admin/payment', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'org:manage');
    const rows = await query<any>(`select config, status from integration_config where org_id=$1 and provider='wechat_pay'`, [req.auth.orgId]);
    const cfg = rows[0]?.config ?? {};
    return {
      configured: Boolean(cfg.mchId && cfg.appId && cfg.apiV2Key),
      status: rows[0]?.status ?? 'disabled',
      config: { mchId: cfg.mchId ?? '', appId: cfg.appId ?? '', notifyUrl: cfg.notifyUrl ?? `${PUBLIC_BASE_URL}/api/public/payments/wechat/notify`, apiV2Key: cfg.apiV2Key ? '***' : '' },
      boundary: '未配置微信支付商户号时只创建 sandbox 支付单，不会真实扣款；配置后走微信 v2 Native 统一下单。',
    };
  });

  app.put('/api/admin/payment', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'org:manage');
    const body = z
      .object({
        mchId: z.string().max(40).optional(),
        appId: z.string().max(60).optional(),
        apiV2Key: z.string().max(80).optional(),
        notifyUrl: z.string().url().max(200).optional(),
        status: z.enum(['enabled', 'disabled']).default('disabled'),
      })
      .parse(req.body ?? {});
    const old = await query<any>(`select config from integration_config where org_id=$1 and provider='wechat_pay'`, [req.auth.orgId]);
    const prev = old[0]?.config ?? {};
    const config = {
      ...prev,
      mchId: body.mchId ?? prev.mchId ?? '',
      appId: body.appId ?? prev.appId ?? '',
      apiV2Key: body.apiV2Key ? body.apiV2Key : prev.apiV2Key ?? '',
      notifyUrl: body.notifyUrl ?? prev.notifyUrl ?? `${PUBLIC_BASE_URL}/api/public/payments/wechat/notify`,
    };
    await query(
      `insert into integration_config (org_id, provider, config, status) values ($1,'wechat_pay',$2,$3)
       on conflict (org_id, provider) do update set config=excluded.config, status=excluded.status, updated_at=now()`,
      [req.auth.orgId, JSON.stringify(config), body.status],
    );
    await log(req, 'platform.payment.update', 'org', req.auth.orgId, { mchId: config.mchId, status: body.status });
    return { ok: true, configured: Boolean(config.mchId && config.appId && config.apiV2Key), status: body.status };
  });

  app.get('/api/ops/payment-intents', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'finance:read');
    const rows = await query<any>(
      `select pi.*, s.name as student_name from payment_intent pi join student s on s.id=pi.student_id
       where pi.org_id=$1 order by pi.created_at desc limit 50`,
      [req.auth.orgId],
    );
    return { items: rows };
  });

  app.post('/api/ops/payments/online', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'finance:create');
    const body = z.object({ orderId: z.string().uuid(), provider: z.enum(['wechat']).default('wechat') }).parse(req.body ?? {});
    const orders = await query<any>(`select * from enrollment_order where org_id=$1 and id=$2`, [req.auth.orgId, body.orderId]);
    const order = orders[0];
    if (!order) throw new NotFoundError('订单不存在');
    const amount = Number(order.final_amount) - Number(order.paid_amount);
    if (amount <= 0) throw new ConflictError('该订单已结清');
    const cfgRow = await query<any>(`select * from integration_config where org_id=$1 and provider='wechat_pay'`, [req.auth.orgId]);
    const cfg = cfgRow[0]?.config ?? {};
    const real = cfgRow[0]?.status === 'enabled' && cfg.mchId && cfg.appId && cfg.apiV2Key;
    const outTradeNo = `VA${Date.now()}${crypto.randomBytes(3).toString('hex')}`;
    let codeUrl = `${PUBLIC_BASE_URL}/api/public/pay/sandbox/${outTradeNo}`;
    let mode: 'real' | 'sandbox' = 'sandbox';
    let note = '未配置微信支付商户号，生成 sandbox 支付单，不产生真实扣款。';
    if (real) {
      const params: Record<string, string | number> = {
        appid: String(cfg.appId),
        mch_id: String(cfg.mchId),
        nonce_str: crypto.randomBytes(8).toString('hex'),
        body: String(order.title).slice(0, 40),
        out_trade_no: outTradeNo,
        total_fee: Math.round(amount * 100),
        spbill_create_ip: '127.0.0.1',
        notify_url: String(cfg.notifyUrl ?? `${PUBLIC_BASE_URL}/api/public/payments/wechat/notify`),
        trade_type: 'NATIVE',
      };
      params.sign = md5Sign(params, String(cfg.apiV2Key));
      const xml = `<xml>${Object.entries(params)
        .map(([k, v]) => `<${k}>${xmlEscape(String(v))}</${k}>`)
        .join('')}</xml>`;
      try {
        const res = await fetch('https://api.mch.weixin.qq.com/pay/unifiedorder', {
          method: 'POST',
          headers: { 'content-type': 'text/xml' },
          body: xml,
          signal: AbortSignal.timeout(8000),
        });
        const text = await res.text();
        if (xmlField(text, 'return_code') === 'SUCCESS' && xmlField(text, 'result_code') === 'SUCCESS' && xmlField(text, 'code_url')) {
          codeUrl = xmlField(text, 'code_url');
          mode = 'real';
          note = '已调用微信 v2 Native 统一下单，返回真实 code_url。';
        } else {
          throw new AppError('INTERNAL', `微信下单失败：${xmlField(text, 'err_code_des') || xmlField(text, 'return_msg') || '未知错误'}`, 502);
        }
      } catch (err) {
        if (err instanceof AppError) throw err;
        throw new AppError('INTERNAL', `微信下单请求失败：${(err as Error).message}`, 502);
      }
    }
    const intent = await query<any>(
      `insert into payment_intent (org_id, student_id, order_id, bill_id, provider, out_trade_no, amount, status, code_url, mode, created_by)
       values ($1,$2,$3,$4,'wechat',$5,$6,'pending',$7,$8,$9) returning *`,
      [req.auth.orgId, order.student_id, order.id, order.bill_id ?? null, outTradeNo, amount, codeUrl, mode, req.auth.userId],
    );
    await log(req, 'finance.payment.online', 'finance', intent[0].id, { orderId: order.id, amount, mode });
    return { intentId: intent[0].id, outTradeNo, codeUrl, amount, mode, boundary: note };
  });

  app.get('/api/public/pay/sandbox/:outTradeNo', async (req, reply) => {
    const { outTradeNo } = z.object({ outTradeNo: z.string().min(8).max(80) }).parse(req.params);
    const rows = await query<any>(`select * from payment_intent where out_trade_no=$1`, [outTradeNo]);
    const it = rows[0];
    if (!it) return reply.code(404).type('text/html; charset=utf-8').send('<h1>支付单不存在</h1>');
    const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>Sandbox 收银台</title><style>body{font-family:system-ui;display:flex;min-height:100vh;align-items:center;justify-content:center;background:#f1f5f9;margin:0}
.card{background:#fff;border-radius:18px;padding:28px 24px;max-width:360px;width:88%;box-shadow:0 18px 50px rgba(15,23,42,.12);text-align:center}
.amount{font-size:34px;font-weight:700;margin:12px 0}.tag{display:inline-block;background:#fef3c7;color:#b45309;border-radius:999px;padding:4px 10px;font-size:12px}
button{margin-top:18px;width:100%;padding:12px;border:0;border-radius:12px;background:#2563eb;color:#fff;font-size:15px;cursor:pointer}
p{color:#64748b;font-size:12.5px;line-height:1.7}</style></head>
<body><div class="card"><span class="tag">Sandbox · 不会真实扣款</span><div class="amount">¥${Number(it.amount).toFixed(2)}</div>
<p>支付单号 ${esc(it.out_trade_no)}<br/>状态：${esc(it.status)}</p>
<button onclick="pay()">模拟支付成功</button>
<p>该页面仅用于演示支付回执与订单核销；配置微信商户号后由真实收银台替换。</p></div>
<script>async function pay(){const r=await fetch('/api/public/payments/sandbox/${esc(it.out_trade_no)}/pay',{method:'POST',headers:{'content-type':'application/json'},body:'{}'});const j=await r.json();if(r.ok){document.querySelector('.amount').textContent='支付成功';document.querySelector('button').disabled=true;}else{alert(j?.error?.message||'支付失败');}}</script>
</body></html>`;
    return reply.type('text/html; charset=utf-8').send(html);
  });

  app.post('/api/public/payments/sandbox/:outTradeNo/pay', async (req) => {
    const { outTradeNo } = z.object({ outTradeNo: z.string().min(8).max(80) }).parse(req.params);
    const rows = await query<any>(`select * from payment_intent where out_trade_no=$1`, [outTradeNo]);
    if (!rows[0]) throw new NotFoundError('支付单不存在');
    if (rows[0].mode !== 'sandbox') throw new ConflictError('非 sandbox 支付单，不能模拟支付');
    const r = await settleIntent(rows[0].id, 'sandbox 模拟在线支付');
    return { ok: true, status: 'paid', intentId: rows[0].id, alreadyPaid: r.alreadyPaid };
  });

  app.post('/api/public/payments/wechat/notify', async (req, reply) => {
    const raw = typeof req.body === 'string' ? req.body : '';
    if (!raw) throw new AppError('VALIDATION_FAILED', '缺少回调报文', 400);
    const fields: Record<string, string> = {};
    for (const tag of ['return_code', 'result_code', 'out_trade_no', 'transaction_id', 'total_fee', 'sign', 'time_end']) {
      fields[tag] = xmlField(raw, tag);
    }
    const rows = await query<any>(`select * from payment_intent where out_trade_no=$1`, [fields.out_trade_no]);
    const it = rows[0];
    if (!it) throw new NotFoundError('支付单不存在');
    const cfgRow = await query<any>(`select config from integration_config where org_id=$1 and provider='wechat_pay'`, [it.org_id]);
    const key = cfgRow[0]?.config?.apiV2Key;
    if (!key) throw new AppError('INTERNAL', '商户配置缺失，无法验签', 400);
    const signSource: Record<string, string> = {};
    for (const [k, v] of Object.entries(fields)) if (k !== 'sign' && v !== '') signSource[k] = v;
    const expected = md5Sign(signSource, String(key));
    if (expected !== fields.sign) throw new AppError('PERM_DENIED', '微信回调验签失败', 400);
    const ack = '<xml><return_code><![CDATA[SUCCESS]]></return_code><return_msg><![CDATA[OK]]></return_msg></xml>';
    if (fields.return_code !== 'SUCCESS' || fields.result_code !== 'SUCCESS') {
      await query(`update payment_intent set status='failed' where id=$1`, [it.id]);
      return reply.type('text/xml').send(ack);
    }
    await settleIntent(it.id, `微信支付 ${fields.transaction_id}`);
    return reply.type('text/xml').send(ack);
  });

  // ============================================================ M11-05 第三方教学平台
  app.post('/api/ops/integrations/:provider/push', { preHandler: app.authenticate }, async (req) => {
    guard(req.auth, 'org:manage');
    const { provider } = z.object({ provider: z.string().min(2).max(30) }).parse(req.params);
    const body = z.object({ scheduleId: z.string().uuid() }).parse(req.body ?? {});
    const cfgRow = await query<any>(`select * from integration_config where org_id=$1 and provider=$2`, [req.auth.orgId, provider]);
    const cfg = cfgRow[0];
    if (!cfg) throw new NotFoundError('集成未配置');
    if (cfg.status !== 'enabled') throw new ConflictError('集成未启用');
    const sch = await query<any>(
      `select s.*, cg.name as class_name, co.name as course_name from class_schedule s
       join class_group cg on cg.id=s.class_group_id join course co on co.id=s.course_id
       where s.org_id=$1 and s.id=$2`,
      [req.auth.orgId, body.scheduleId],
    );
    if (!sch[0]) throw new NotFoundError('课次不存在');
    const endpoint = cfg.config?.baseUrl ? `${String(cfg.config.baseUrl).replace(/\/$/, '')}/openapi/lessons` : null;
    const token = cfg.config?.token;
    const payload = {
      externalId: sch[0].id,
      title: `${sch[0].class_name} · ${sch[0].course_name}`,
      startAt: sch[0].start_at,
      endAt: sch[0].end_at,
      callbackUrl: `${PUBLIC_BASE_URL}/api/public/integrations/${provider}/callback`,
    };
    let mode: 'real' | 'sandbox' = 'sandbox';
    let response: unknown = null;
    let note = '沙箱模式：仅生成并留痕载荷，未调用第三方真实接口；配置 baseUrl + token 后自动走真实调用。';
    if (endpoint && token) {
      try {
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(8000),
        });
        const text = await res.text();
        if (!res.ok) throw new AppError('INTERNAL', `第三方返回 HTTP ${res.status}`, 502);
        mode = 'real';
        note = '已真实调用第三方教学平台创建课次；开课后由平台回调回写直播链接与出勤。';
        response = (() => {
          try {
            return JSON.parse(text);
          } catch {
            return text.slice(0, 500);
          }
        })();
        const joinUrl = (response as any)?.joinUrl ?? (response as any)?.data?.joinUrl;
        if (joinUrl) await query(`update class_schedule set external_url=$1 where id=$2`, [String(joinUrl), sch[0].id]);
      } catch (err) {
        if (err instanceof AppError) throw err;
        throw new AppError('INTERNAL', `第三方调用失败：${(err as Error).message}`, 502);
      }
    }
    await query(
      `insert into ops_change_log (org_id, entity_type, entity_id, action, after, created_by)
       values ($1,'integration',$2,'push',$3,$4)`,
      [req.auth.orgId, cfg.id, JSON.stringify({ provider, scheduleId: sch[0].id, mode, payload }), req.auth.userId],
    );
    await log(req, 'platform.integration.push', 'org', cfg.id, { provider, scheduleId: sch[0].id, mode });
    return { ok: true, provider, mode, scheduleId: sch[0].id, payload, response, boundary: note };
  });

  app.post('/api/public/integrations/:provider/callback', async (req) => {
    const { provider } = z.object({ provider: z.string().min(2).max(30) }).parse(req.params);
    const body = z
      .object({
        scheduleId: z.string().uuid(),
        joinUrl: z.string().url().max(600).optional(),
        recordingUrl: z.string().url().max(600).optional(),
        attendances: z
          .array(z.object({ studentId: z.string().uuid(), status: z.enum(['present', 'absent', 'leave']) }))
          .max(80)
          .default([]),
      })
      .parse(req.body ?? {});
    const cfgRow = await query<any>(`select * from integration_config where provider=$1 and status='enabled' limit 1`, [provider]);
    const cfg = cfgRow[0];
    if (!cfg) throw new NotFoundError('集成未启用');
    const expected = String(cfg.config?.callbackToken ?? cfg.config?.token ?? '');
    const got = String(req.headers['x-integration-token'] ?? '');
    if (!expected || expected !== got) throw new ForbiddenError('PERM_DENIED', '回调 token 校验失败');
    const sch = await query<any>(`select * from class_schedule where org_id=$1 and id=$2`, [cfg.org_id, body.scheduleId]);
    if (!sch[0]) throw new NotFoundError('课次不存在');
    await withTx(async (tx) => {
      await tx.query(`update class_schedule set external_url=coalesce($1, external_url), note=coalesce($2, note), updated_at=now() where id=$3`, [
        body.joinUrl ?? body.recordingUrl ?? null,
        body.joinUrl ? `第三方直播：${body.joinUrl}` : null,
        body.scheduleId,
      ]);
      for (const a of body.attendances) {
        await tx.query(
          `insert into class_attendance (org_id, campus_id, class_group_id, class_schedule_id, student_id, teacher_id, class_date, status, lesson_units, note, created_by)
           values ($1,$2,$3,$4,$5,$6,current_date,$7,1,$8,null)
           on conflict (class_schedule_id, student_id) do update set status=excluded.status, note=excluded.note`,
          [cfg.org_id, sch[0].campus_id, sch[0].class_group_id, sch[0].id, a.studentId, sch[0].teacher_id, a.status, `第三方教学平台回写（${provider}）`],
        );
      }
      await tx.query(
        `insert into ops_change_log (org_id, entity_type, entity_id, action, after, created_by)
         values ($1,'class_schedule',$2,'integration_callback',$3,null)`,
        [cfg.org_id, body.scheduleId, JSON.stringify({ provider, joinUrl: body.joinUrl ?? null, attendances: body.attendances.length })],
      );
    });
    return { ok: true, provider, scheduleId: body.scheduleId, updated: body.attendances.length };
  });
}

/** 支持 "分 时 * * *" 这类简单表达式；复杂表达式返回 null，避免编造 */
function nextRunOf(expr: string): string | null {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const [min, hour, dom, mon, dow] = parts;
  if (!/^\d+$/.test(min) || !/^\d+$/.test(hour) || dom !== '*' || mon !== '*' || (dow !== '*' && !/^\d+$/.test(dow))) return null;
  const tz = env.DEFAULT_TIMEZONE;
  const offsetMinutes = tz === 'Asia/Shanghai' ? 480 : null;
  if (offsetMinutes === null) return null;
  const now = new Date();
  const shifted = new Date(now.getTime() + offsetMinutes * 60000);
  const next = new Date(Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate(), Number(hour), Number(min), 0, 0));
  if (dow !== '*') {
    const target = Number(dow) % 7;
    while (next.getUTCDay() !== target || next.getTime() <= shifted.getTime()) next.setUTCDate(next.getUTCDate() + 1);
  } else if (next.getTime() <= shifted.getTime()) {
    next.setUTCDate(next.getUTCDate() + 1);
  }
  return new Date(next.getTime() - offsetMinutes * 60000).toISOString();
}
