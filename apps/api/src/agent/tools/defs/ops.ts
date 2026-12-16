import crypto from 'node:crypto';
import { z } from 'zod';
import { ToolError } from '../../../shared/errors';
import type { ToolContext, ToolDefinition } from '../types';
import { outcome, t } from '../types';
import { opsAlertCard, opsTableCard } from '../../cards/builders';
import { Params, scopeFragment } from '../../../shared/scope-sql';
import { PUBLIC_BASE_URL, opsOverview, undoChange } from '../../../modules/ops/service';

const money = (v: unknown) => Number(v ?? 0);

async function scopedStudent(ctx: ToolContext, id: string) {
  const p = new Params();
  const rows = await ctx.tx.query<any>(
    `select s.* from student s where ${scopeFragment('student', 's', ctx.auth, p)} and s.id = ${p.add(id)} limit 1`,
    p.values,
  );
  if (!rows[0]) throw new ToolError('SCOPE_DENIED', '学员不在你的数据范围内');
  return rows[0];
}

const campaignCreate: ToolDefinition = {
  name: 'campaign.create',
  description: '创建招生活动：生成活动方案、独立落地页和报名二维码。用户说招生活动、招生方案、拼团、限时活动、活动海报时使用。',
  input: z.object({
    name: z.string().min(2).max(40),
    templateKey: z.enum(['trial_class', 'group_buy', 'limited_discount', 'referral']).default('trial_class'),
    courseId: z.string().uuid().optional(),
    price: z.number().min(0).default(0),
    quota: z.number().int().min(1).max(500).default(30),
    days: z.number().int().min(1).max(90).default(14),
  }),
  permission: 'lead:create',
  resource: 'growth',
  risk: 'high',
  allowedScopes: ['org', 'campus', 'own'],
  async prepare(args) {
    return {
      summary: `创建招生活动「${args.name}」，名额 ${args.quota}`,
      impact: '将写入一条招生活动并生成落地页/二维码；确认前不会落库。',
    };
  },
  async handler(ctx, args) {
    const tpl: Record<string, { headline: string; bullets: string[] }> = {
      trial_class: { headline: '0 元试听，先体验再决定', bullets: ['小班教学', '课后学情反馈', '到店礼品'] },
      group_buy: { headline: '3 人成团，立减 1000 元', bullets: ['团长额外赠课', '7 天内成团', '支持转赠'] },
      limited_discount: { headline: '限时 8 折，仅剩 3 天', bullets: ['限额 30 名', '老生续费同享', '不满意可退'] },
      referral: { headline: '老带新，双方各得 200 元课时', bullets: ['推荐即得', '报名后结算', '可叠加'] },
    };
    const theme = tpl[args.templateKey];
    const slug = `camp-${crypto.randomBytes(4).toString('hex')}`;
    const rows = await ctx.tx.query<any>(
      `insert into campaign (org_id, campus_id, name, slug, template_key, campaign_type, course_id,
         price, quota, starts_at, ends_at, status, settings, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,current_date,current_date+($10::int),'active',$11,$12)
       returning id, slug, name`,
      [
        ctx.auth.orgId,
        ctx.auth.campusIds[0] ?? null,
        args.name,
        slug,
        args.templateKey,
        args.templateKey === 'group_buy' ? 'group_buy' : args.templateKey === 'limited_discount' ? 'limited' : 'template',
        args.courseId ?? null,
        args.price,
        args.quota,
        args.days,
        JSON.stringify(theme),
        ctx.auth.userId,
      ],
    );
    const landing = `${PUBLIC_BASE_URL}/c/${slug}`;
    return outcome(
      `已生成招生活动「${args.name}」，落地页和二维码可直接分享，预计 ${args.days} 天。`,
      [
        opsTableCard(
          '招生活动已创建',
          [
            { key: 'name', label: '活动' },
            { key: 'headline', label: '主标题' },
            { key: 'quota', label: '名额' },
            { key: 'days', label: '周期' },
          ],
          [{ name: args.name, headline: theme.headline, quota: args.quota, days: `${args.days} 天` }],
          {
            summary: `活动 ID ${rows[0].id}`,
            links: [
              { label: '打开落地页', url: landing },
              { label: '报名二维码', url: `${PUBLIC_BASE_URL}/api/public/campaigns/${slug}/qr.svg` },
            ],
          },
        ),
      ],
      'growth',
      [t('campaign', 1, 'write')],
      { resourceId: rows[0].id, after: { name: args.name, slug, template: args.templateKey } },
    );
  },
};

const campaignList: ToolDefinition = {
  name: 'campaign.list',
  description: '查询招生活动与裂变数据。用户说招生活动、活动列表、拼团、裂变看板时使用。',
  input: z.object({}),
  permission: 'lead:read',
  resource: 'growth',
  risk: 'read',
  allowedScopes: ['org', 'campus', 'own'],
  async handler(ctx) {
    const rows = await ctx.tx.query<any>(
      `select ca.*, (select count(*)::int from lead l where l.campaign_id=ca.id) as leads,
              (select count(*)::int from lead l where l.campaign_id=ca.id and l.status='converted') as converted
       from campaign ca where ca.org_id=$1 order by ca.created_at desc limit 20`,
      [ctx.auth.orgId],
    );
    const items = rows.map((r) => ({
      name: r.name,
      type: r.campaign_type,
      status: r.status,
      joined: `${r.joined}/${r.quota}`,
      leads: r.leads,
      converted: r.converted,
      landing: `${PUBLIC_BASE_URL}/c/${r.slug}`,
    }));
    return outcome(
      `共 ${rows.length} 个招生活动，累计报名 ${rows.reduce((n, r) => n + Number(r.leads), 0)} 条线索。`,
      [
        opsTableCard(
          '招生活动与裂变看板',
          [
            { key: 'name', label: '活动' },
            { key: 'type', label: '类型' },
            { key: 'joined', label: '报名/名额' },
            { key: 'leads', label: '线索' },
            { key: 'converted', label: '成交' },
            { key: 'landing', label: '落地页' },
          ],
          items,
          { links: items.slice(0, 3).map((i) => ({ label: i.name, url: i.landing })) },
        ),
      ],
      'growth',
      [t('campaign', rows.length), t('lead', rows.length)],
      { after: { count: rows.length } },
    );
  },
};

const referralCreate: ToolDefinition = {
  name: 'referral.create',
  description: '为老学员生成推荐码和分享链接。用户说转介绍、推荐码、老带新、分享链接时使用。',
  input: z.object({ studentId: z.string().uuid().optional(), keyword: z.string().max(20).optional() }),
  permission: 'lead:create',
  resource: 'growth',
  risk: 'low',
  allowedScopes: ['org', 'campus', 'own'],
  async handler(ctx, args) {
    const p = new Params();
    const where = [scopeFragment('student', 's', ctx.auth, p)];
    if (args.studentId) where.push(`s.id = ${p.add(args.studentId)}`);
    else if (args.keyword) where.push(`s.name ilike ${p.add(`%${args.keyword}%`)}`);
    const students = await ctx.tx.query<any>(
      `select s.id, s.name from student s where ${where.join(' and ')} order by s.created_at limit 1`,
      p.values,
    );
    if (!students[0]) throw new ToolError('SCOPE_DENIED', '没有找到可推荐的学员');
    const s = students[0];
    const old = await ctx.tx.query<any>(
      `select * from referral where org_id=$1 and referrer_student_id=$2 and status<>'enrolled' order by created_at desc limit 1`,
      [ctx.auth.orgId, s.id],
    );
    const code = old[0]?.code ?? `R${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    let referralId = old[0]?.id as string | undefined;
    if (!old[0]) {
      const inserted = await ctx.tx.query<{ id: string }>(
        `insert into referral (org_id, referrer_student_id, code, reward_amount)
         values ($1,$2,$3,200) returning id`,
        [ctx.auth.orgId, s.id, code],
      );
      referralId = inserted[0].id;
    }
    const actual = await ctx.tx.query<any>(
      `select id, code, status, reward_amount, reward_status, invitee_lead_id from referral
       where org_id=$1 and referrer_student_id=$2 order by created_at desc limit 1`,
      [ctx.auth.orgId, s.id],
    );
    const referral = actual[0];
    const counts = await ctx.tx.query<any>(
      `select count(*) filter (where referrer_student_id=$2)::int as mine, count(*)::int as total
       from referral where org_id=$1`,
      [ctx.auth.orgId, s.id],
    );
    const studentSeq = Number(counts[0]?.mine ?? 0);
    const orgTotal = Number(counts[0]?.total ?? 0);
    const link = `${PUBLIC_BASE_URL}/c/referral-2026?ref=${code}`;
    return outcome(
      `${s.name}的推荐码是 ${code}，这是该学员的第 ${studentSeq} 条转介绍记录（本机构累计 ${orgTotal} 条，状态：${referral?.status ?? 'invited'}），报名成功双方各得 200 元课时。`,
      [
        opsTableCard(
          '转介绍推荐码',
          [
            { key: 'student', label: '推荐人' },
            { key: 'code', label: '推荐码' },
            { key: 'seq', label: '学员/机构记录数' },
            { key: 'status', label: '归因状态' },
            { key: 'reward', label: '奖励' },
            { key: 'link', label: '分享链接' },
          ],
          [{ student: s.name, code, seq: `${studentSeq} / ${orgTotal}`, status: referral?.status ?? 'invited', reward: `¥${money(referral?.reward_amount ?? 200)}（${referral?.reward_status ?? 'pending'}）`, link }],
          { links: [{ label: '分享链接', url: link }, { label: '二维码', url: `${PUBLIC_BASE_URL}/api/public/campaigns/referral-2026/qr.svg?ref=${code}` }] },
        ),
      ],
      'growth',
      [t('referral', referral ? 1 : 0, old[0] ? 'read' : 'write')],
      { resourceId: referralId ?? s.id, after: { code, referralId, studentId: s.id, status: referral?.status ?? 'invited', studentSeq, orgTotal }, result: { referralId, code, studentSeq, orgTotal } },
    );
  },
};

const referralSettle: ToolDefinition = {
  name: 'referral.settle',
  description: '结算转介绍奖励。用户说结算推荐奖励、发放转介绍奖励时使用。',
  input: z.object({ studentId: z.string().uuid().optional() }),
  permission: 'finance:create',
  resource: 'growth',
  risk: 'high',
  allowedScopes: ['org', 'campus'],
  async prepare(args) {
    return {
      summary: `结算${args.studentId ? '指定学员' : '全部'}待发转介绍奖励`,
      impact: '将把 pending 奖励标记为已结算；确认前不会落库。',
    };
  },
  async handler(ctx, args) {
    const rows = await ctx.tx.query<any>(
      `update referral set reward_status='settled' where org_id=$1 and reward_status='pending'
       ${args.studentId ? 'and referrer_student_id=$2' : ''} returning id, reward_amount`,
      args.studentId ? [ctx.auth.orgId, args.studentId] : [ctx.auth.orgId],
    );
    const amount = rows.reduce((n, r) => n + money(r.reward_amount), 0);
    return outcome(
      rows.length ? `已结算 ${rows.length} 笔转介绍奖励，合计 ¥${amount}。` : '没有待结算的转介绍奖励。',
      [opsTableCard('转介绍奖励结算', [{ key: 'name', label: '项目' }, { key: 'value', label: '结果' }], [
        { name: '结算笔数', value: rows.length },
        { name: '结算金额', value: `¥${amount}` },
      ])],
      'growth',
      [t('referral', rows.length, 'write')],
      { after: { count: rows.length, amount } },
    );
  },
};

const leadCall: ToolDefinition = {
  name: 'lead.call',
  description: '记录外呼通话：一键拨号并留通话记录。用户说打电话、外呼、通话记录、联系家长时使用。',
  input: z.object({
    leadId: z.string().uuid().optional(),
    keyword: z.string().max(20).optional(),
    durationSec: z.number().int().min(0).default(0),
    result: z.string().max(30).default('connected'),
    note: z.string().max(200).optional(),
  }),
  permission: 'lead:update',
  resource: 'lead',
  risk: 'low',
  allowedScopes: ['org', 'campus', 'own'],
  async handler(ctx, args) {
    const p = new Params();
    const where = [scopeFragment('lead', 'l', ctx.auth, p)];
    if (args.leadId) where.push(`l.id = ${p.add(args.leadId)}`);
    else if (args.keyword) where.push(`(l.student_name ilike ${p.add(`%${args.keyword}%`)} or l.parent_phone like ${p.add(`%${args.keyword}%`)})`);
    const leads = await ctx.tx.query<any>(
      `select l.id, l.student_name, l.parent_phone from lead l where ${where.join(' and ')} order by l.created_at desc limit 1`,
      p.values,
    );
    if (!leads[0]) throw new ToolError('SCOPE_DENIED', '没有找到可联系的线索');
    const lead = leads[0];
    const call = await ctx.tx.query<{ id: string }>(
      `insert into call_log (org_id, lead_id, user_id, phone, duration_sec, result, note)
       values ($1,$2,$3,$4,$5,$6,$7) returning id`,
      [ctx.auth.orgId, lead.id, ctx.auth.userId, lead.parent_phone, args.durationSec, args.result, args.note ?? null],
    );
    await ctx.tx.query(`update lead set call_count=call_count+1, last_follow_at=now() where id=$1`, [lead.id]);
    await ctx.tx.query(
      `insert into lead_followup (org_id, lead_id, user_id, channel, content) values ($1,$2,$3,'call',$4)`,
      [ctx.auth.orgId, lead.id, ctx.auth.userId, args.note ?? `外呼结果：${args.result}`],
    );
    return outcome(
      `已记录与${lead.student_name}家长的通话（${args.result}，${args.durationSec} 秒）。`,
      [
        opsTableCard(
          '通话记录',
          [
            { key: 'student', label: '线索' },
            { key: 'phone', label: '号码' },
            { key: 'result', label: '结果' },
            { key: 'duration', label: '时长' },
          ],
          [{ student: lead.student_name, phone: lead.parent_phone, result: args.result, duration: `${args.durationSec} 秒` }],
          { links: [{ label: '一键拨号', url: `tel:${lead.parent_phone}` }] },
        ),
      ],
      'lead',
      [t('call_log', 1, 'write'), t('lead', 1, 'write'), t('lead_followup', 1, 'write')],
      { resourceId: lead.id, after: { callId: call[0].id, result: args.result } },
    );
  },
};

const studentStatus: ToolDefinition = {
  name: 'student.status',
  description: '修改学员状态：在读/休学/退学。用户说休学、退学、流失、恢复上课时使用。',
  input: z.object({
    studentId: z.string().uuid(),
    status: z.enum(['active', 'paused', 'left']),
    reason: z.string().max(200).optional(),
  }),
  permission: 'student:update',
  resource: 'student',
  risk: 'high',
  allowedScopes: ['org', 'campus', 'own', 'class'],
  async prepare(args) {
    return {
      summary: `修改学籍状态为 ${args.status}`,
      impact: '将更新学员状态、写状态日志与撤销记录；确认前不会落库。',
    };
  },
  async handler(ctx, args) {
    const s = await scopedStudent(ctx, args.studentId);
    await ctx.tx.query(`update student set status=$1, updated_at=now() where id=$2 and org_id=$3`, [
      args.status,
      s.id,
      ctx.auth.orgId,
    ]);
    await ctx.tx.query(
      `insert into student_status_log (org_id, student_id, from_status, to_status, reason, created_by)
       values ($1,$2,$3,$4,$5,$6)`,
      [ctx.auth.orgId, s.id, s.status, args.status, args.reason ?? null, ctx.auth.userId],
    );
    await ctx.tx.query(
      `insert into ops_change_log (org_id, entity_type, entity_id, action, before, after, created_by)
       values ($1,'student',$2,'status',$3,$4,$5)`,
      [ctx.auth.orgId, s.id, JSON.stringify({ status: s.status }), JSON.stringify({ status: args.status }), ctx.auth.userId],
    );
    if (s.class_group_id) {
      await ctx.tx.query(
        `update class_group set enrolled_count=(select count(*) from student where class_group_id=$1 and status='active') where id=$1`,
        [s.class_group_id],
      );
    }
    const label = args.status === 'left' ? '退学' : args.status === 'paused' ? '休学' : '在读';
    return outcome(
      `${s.name}已标记为${label}，状态变更已留痕，退学学员不再进入点名名单。`,
      [
        opsTableCard('学籍状态变更', [{ key: 'name', label: '学员' }, { key: 'from', label: '原状态' }, { key: 'to', label: '新状态' }, { key: 'reason', label: '原因' }], [
          { name: s.name, from: s.status, to: label, reason: args.reason ?? '—' },
        ]),
      ],
      'student',
      [t('student', 1, 'write'), t('student_status_log', 1, 'write'), t('class_group', s.class_group_id ? 1 : 0, 'write')],
      { resourceId: s.id, before: { status: s.status }, after: { status: args.status, reason: args.reason ?? null } },
    );
  },
};

const studentTransfer: ToolDefinition = {
  name: 'student.transfer',
  description: '学员转班/转课并生成补退差价单据。用户说转班、转课、换班、补差价时使用。',
  input: z.object({
    studentId: z.string().uuid(),
    toClassGroupId: z.string().uuid(),
    priceDiff: z.number().default(0),
    reason: z.string().max(200).optional(),
  }),
  permission: 'student:update',
  resource: 'student',
  risk: 'high',
  allowedScopes: ['org', 'campus'],
  async prepare(args) {
    return {
      summary: `学员转班${args.priceDiff ? `，差价 ¥${args.priceDiff}` : ''}`,
      impact: '将更新学员班级、课时账户班级并可能生成补差价账单；确认前不会落库。',
    };
  },
  async handler(ctx, args) {
    const s = await scopedStudent(ctx, args.studentId);
    const cls = await ctx.tx.query<any>(`select * from class_group where org_id=$1 and id=$2`, [ctx.auth.orgId, args.toClassGroupId]);
    if (!cls[0]) throw new ToolError('VALIDATION_FAILED', '目标班级不存在');
    let billId: string | null = null;
    if (args.priceDiff > 0) {
      const bill = await ctx.tx.query<{ id: string }>(
        `insert into finance_bill (org_id, student_id, title, amount_due, status, due_date, created_by)
         values ($1,$2,$3,$4,'unpaid',current_date+7,$5) returning id`,
        [ctx.auth.orgId, s.id, `转班补差价 → ${cls[0].name}`, args.priceDiff, ctx.auth.userId],
      );
      billId = bill[0].id;
    }
    const rec = await ctx.tx.query<{ id: string }>(
      `insert into transfer_record (org_id, student_id, from_class_group_id, to_class_group_id, price_diff, bill_id, status, created_by)
       values ($1,$2,$3,$4,$5,$6,'done',$7) returning id`,
      [ctx.auth.orgId, s.id, s.class_group_id, args.toClassGroupId, args.priceDiff, billId, ctx.auth.userId],
    );
    await ctx.tx.query(`update student set class_group_id=$1, updated_at=now() where id=$2 and org_id=$3`, [
      args.toClassGroupId,
      s.id,
      ctx.auth.orgId,
    ]);
    await ctx.tx.query(`update student_course set class_group_id=$1 where student_id=$2 and org_id=$3 and status='active'`, [
      args.toClassGroupId,
      s.id,
      ctx.auth.orgId,
    ]);
    return outcome(
      `${s.name}已转入${cls[0].name}${args.priceDiff > 0 ? `，生成补差价账单 ¥${args.priceDiff}` : args.priceDiff < 0 ? `，应退差价 ¥${Math.abs(args.priceDiff)}` : '，无差价'}。`,
      [
        opsTableCard(
          '转班记录',
          [
            { key: 'student', label: '学员' },
            { key: 'to', label: '转入班级' },
            { key: 'diff', label: '差价' },
            { key: 'bill', label: '单据' },
          ],
          [{ student: s.name, to: cls[0].name, diff: `¥${args.priceDiff}`, bill: billId ? '已生成应收账单' : '无' }],
        ),
      ],
      'student',
      [t('student', 1, 'write'), t('transfer_record', 1, 'write'), t('student_course', 1, 'write'), t('finance_bill', billId ? 1 : 0, billId ? 'write' : 'read')],
      { resourceId: s.id, after: { transferId: rec[0].id, billId, priceDiff: args.priceDiff } },
    );
  },
};

const studentBatchClass: ToolDefinition = {
  name: 'student.batch_class',
  description: '批量分班。用户说批量分班、把这些学员分到某班时使用。',
  input: z.object({
    studentIds: z.array(z.string().uuid()).min(1).max(100),
    classGroupId: z.string().uuid(),
  }),
  permission: 'student:update',
  resource: 'student',
  risk: 'high',
  allowedScopes: ['org', 'campus'],
  async prepare(args) {
    return {
      summary: `把 ${args.studentIds.length} 名学员批量分到指定班级`,
      impact: '将批量更新学员班级并重算班级人数；确认前不会落库。',
    };
  },
  async handler(ctx, args) {
    const cls = await ctx.tx.query<any>(`select * from class_group where org_id=$1 and id=$2`, [ctx.auth.orgId, args.classGroupId]);
    if (!cls[0]) throw new ToolError('VALIDATION_FAILED', '班级不存在');
    let ok = 0;
    const failed: string[] = [];
    for (const id of args.studentIds) {
      try {
        const s = await scopedStudent(ctx, id);
        await ctx.tx.query(`update student set class_group_id=$1, updated_at=now() where id=$2 and org_id=$3`, [
          args.classGroupId,
          s.id,
          ctx.auth.orgId,
        ]);
        ok += 1;
      } catch {
        failed.push(id);
      }
    }
    await ctx.tx.query(
      `update class_group set enrolled_count=(select count(*) from student where class_group_id=$1 and status='active') where id=$1`,
      [args.classGroupId],
    );
    return outcome(
      `批量分班完成：成功 ${ok} 人${failed.length ? `，失败 ${failed.length} 人` : ''}。`,
      [
        opsTableCard('批量分班结果', [{ key: 'name', label: '项目' }, { key: 'value', label: '结果' }], [
          { name: '目标班级', value: cls[0].name },
          { name: '成功', value: ok },
          { name: '失败', value: failed.length },
        ]),
      ],
      'student',
      [t('student', ok, 'write'), t('class_group', 1, 'write')],
      { after: { classGroupId: args.classGroupId, ok, failed: failed.length } },
    );
  },
};

const scheduleReschedule: ToolDefinition = {
  name: 'schedule.reschedule',
  description: '调课改期并做老师/教室冲突检测。用户说调课、改时间、换教室时使用。',
  input: z.object({
    scheduleId: z.string().uuid(),
    startAt: z.string().datetime({ offset: true }),
    endAt: z.string().datetime({ offset: true }),
    room: z.string().max(40).optional(),
    reason: z.string().max(200).optional(),
  }),
  permission: 'schedule:create',
  resource: 'schedule',
  risk: 'high',
  allowedScopes: ['org', 'campus'],
  async prepare(args) {
    return {
      summary: `调整课次时间到 ${new Date(args.startAt).toLocaleString('zh-CN')}`,
      impact: '将更新排课时间并写变更记录；确认前不会落库。',
    };
  },
  async handler(ctx, args) {
    const rows = await ctx.tx.query<any>(`select * from class_schedule where org_id=$1 and id=$2`, [ctx.auth.orgId, args.scheduleId]);
    const sch = rows[0];
    if (!sch) throw new ToolError('VALIDATION_FAILED', '课次不存在');
    const conflict = await ctx.tx.query<any>(
      `select id from class_schedule where org_id=$1 and id<>$2 and status='scheduled' and teacher_id=$3 and start_at < $4 and end_at > $5 limit 1`,
      [ctx.auth.orgId, args.scheduleId, sch.teacher_id, args.endAt, args.startAt],
    );
    if (conflict[0]) throw new ToolError('CONFLICT', '该老师在同一时段已有课程，调课被拦截');
    await ctx.tx.query(`update class_schedule set start_at=$1, end_at=$2, room=coalesce($3,room), status='scheduled', updated_at=now() where id=$4`, [
      args.startAt,
      args.endAt,
      args.room ?? null,
      args.scheduleId,
    ]);
    await ctx.tx.query(
      `insert into schedule_change (org_id, schedule_id, change_type, from_start_at, to_start_at, reason, created_by)
       values ($1,$2,'reschedule',$3,$4,$5,$6)`,
      [ctx.auth.orgId, args.scheduleId, sch.start_at, args.startAt, args.reason ?? null, ctx.auth.userId],
    );
    await ctx.tx.query(
      `insert into ops_change_log (org_id, entity_type, entity_id, action, before, after, created_by)
       values ($1,'schedule',$2,'reschedule',$3,$4,$5)`,
      [ctx.auth.orgId, args.scheduleId, JSON.stringify({ start_at: sch.start_at, end_at: sch.end_at, status: sch.status }), JSON.stringify({ start_at: args.startAt, end_at: args.endAt }), ctx.auth.userId],
    );
    return outcome('调课成功，已通过老师时段冲突检测并记录变更。', [
      opsTableCard('调课结果', [{ key: 'name', label: '项目' }, { key: 'value', label: '结果' }], [
        { name: '原时间', value: new Date(sch.start_at).toLocaleString('zh-CN') },
        { name: '新时间', value: new Date(args.startAt).toLocaleString('zh-CN') },
        { name: '冲突检测', value: '通过' },
      ]),
    ], 'schedule', [t('class_schedule', 1, 'write'), t('schedule_change', 1, 'write')], {
      resourceId: args.scheduleId,
      before: { startAt: sch.start_at, endAt: sch.end_at },
      after: { startAt: args.startAt, endAt: args.endAt },
    });
  },
};

const scheduleTransferCampus: ToolDefinition = {
  name: 'schedule.transfer_campus',
  description: '跨校区调课：把某节课调整到另一个校区，并做老师时段冲突检测、家长通知与变更留痕。用户说跨校区调课、换校区、调到某校区时使用。',
  input: z.object({
    scheduleId: z.string().uuid(),
    campusId: z.string().uuid(),
    room: z.string().max(40).optional(),
    reason: z.string().max(200).optional(),
  }),
  permission: 'schedule:create',
  resource: 'schedule',
  risk: 'high',
  allowedScopes: ['org', 'campus'],
  async prepare(args) {
    return {
      summary: '把课次调整到目标校区',
      impact: '将更新课次校区、写变更记录并通知家长；确认前不会落库。',
    };
  },
  async handler(ctx, args) {
    const rows = await ctx.tx.query<any>(`select * from class_schedule where org_id=$1 and id=$2`, [ctx.auth.orgId, args.scheduleId]);
    const sch = rows[0];
    if (!sch) throw new ToolError('VALIDATION_FAILED', '课次不存在');
    const campus = await ctx.tx.query<any>(`select id, name from campus where org_id=$1 and id=$2`, [ctx.auth.orgId, args.campusId]);
    if (!campus[0]) throw new ToolError('VALIDATION_FAILED', '目标校区不存在');
    if (ctx.auth.scope === 'campus' && !ctx.auth.campusIds.includes(args.campusId)) {
      throw new ToolError('SCOPE_DENIED', '目标校区不在你的数据范围内');
    }
    if (sch.teacher_id) {
      const conflict = await ctx.tx.query<any>(
        `select id from class_schedule where org_id=$1 and id<>$2 and status='scheduled'
           and teacher_id=$3 and start_at < $5 and end_at > $4 limit 1`,
        [ctx.auth.orgId, args.scheduleId, sch.teacher_id, sch.start_at, sch.end_at],
      );
      if (conflict[0]) throw new ToolError('CONFLICT', '该老师在目标时段已有课程，跨校区调课被拦截');
    }
    await ctx.tx.query(`update class_schedule set campus_id=$1, room=coalesce($2,room), updated_at=now() where id=$3`, [
      args.campusId,
      args.room ?? null,
      args.scheduleId,
    ]);
    await ctx.tx.query(
      `insert into schedule_change (org_id, schedule_id, change_type, from_start_at, to_start_at, reason, created_by)
       values ($1,$2,'reschedule',$3,$3,$4,$5)`,
      [ctx.auth.orgId, args.scheduleId, sch.start_at, args.reason ?? `跨校区调至${campus[0].name}`, ctx.auth.userId],
    );
    await ctx.tx.query(
      `insert into ops_change_log (org_id, entity_type, entity_id, action, before, after, created_by)
       values ($1,'schedule',$2,'transfer_campus',$3,$4,$5)`,
      [ctx.auth.orgId, args.scheduleId, JSON.stringify({ campus_id: sch.campus_id }), JSON.stringify({ campus_id: args.campusId }), ctx.auth.userId],
    );
    const parents = await ctx.tx.query<any>(
      `select distinct u.id from student s join app_user u on u.id=s.parent_user_id
       where s.org_id=$1 and s.class_group_id=$2 and s.status='active'`,
      [ctx.auth.orgId, sch.class_group_id],
    );
    for (const p of parents) {
      await ctx.tx.query(
        `insert into notification (org_id, user_id, kind, title, body, payload, dedupe_key)
         values ($1,$2,'system','上课校区调整',$3,$4,$5) on conflict do nothing`,
        [ctx.auth.orgId, p.id, `课程调整至${campus[0].name}，请留意教室变化`, JSON.stringify({ scheduleId: args.scheduleId, campusId: args.campusId }), `campus_change:${args.scheduleId}:${p.id}`],
      );
    }
    return outcome(`已把这节课调整到${campus[0].name}，已通知 ${parents.length} 位家长并留痕。`, [
      opsTableCard('跨校区调课', [{ key: 'name', label: '项目' }, { key: 'value', label: '结果' }], [
        { name: '目标校区', value: campus[0].name },
        { name: '冲突检测', value: '通过' },
        { name: '家长通知', value: `${parents.length} 人` },
      ]),
    ], 'schedule', [t('class_schedule', 1, 'write'), t('schedule_change', 1, 'write'), t('notification', parents.length, 'write')], {
      resourceId: args.scheduleId,
      before: { campusId: sch.campus_id },
      after: { campusId: args.campusId, notificationCount: parents.length },
    });
  },
};

const scheduleCancel: ToolDefinition = {
  name: 'schedule.cancel',
  description: '停课并自动生成补课待办。用户说停课、取消这节课时使用。',
  input: z.object({ scheduleId: z.string().uuid(), reason: z.string().max(200).optional(), createMakeup: z.boolean().default(true) }),
  permission: 'schedule:create',
  resource: 'schedule',
  risk: 'high',
  allowedScopes: ['org', 'campus'],
  async prepare() {
    return { summary: '停课并生成补课待办', impact: '将取消课次并可能生成补课记录；确认前不会落库。' };
  },
  async handler(ctx, args) {
    const rows = await ctx.tx.query<any>(`select * from class_schedule where org_id=$1 and id=$2`, [ctx.auth.orgId, args.scheduleId]);
    const sch = rows[0];
    if (!sch) throw new ToolError('VALIDATION_FAILED', '课次不存在');
    await ctx.tx.query(`update class_schedule set status='cancelled', updated_at=now() where id=$1`, [args.scheduleId]);
    await ctx.tx.query(
      `insert into schedule_change (org_id, schedule_id, change_type, from_start_at, reason, created_by)
       values ($1,$2,'cancel',$3,$4,$5)`,
      [ctx.auth.orgId, args.scheduleId, sch.start_at, args.reason ?? null, ctx.auth.userId],
    );
    await ctx.tx.query(
      `insert into ops_change_log (org_id, entity_type, entity_id, action, before, after, created_by)
       values ($1,'schedule',$2,'cancel',$3,$4,$5)`,
      [ctx.auth.orgId, args.scheduleId, JSON.stringify({ start_at: sch.start_at, end_at: sch.end_at, status: sch.status }), JSON.stringify({ status: 'cancelled' }), ctx.auth.userId],
    );
    let created = 0;
    if (args.createMakeup) {
      const students = await ctx.tx.query<any>(
        `select id from student where org_id=$1 and class_group_id=$2 and status='active'`,
        [ctx.auth.orgId, sch.class_group_id],
      );
      for (const st of students) {
        const exists = await ctx.tx.query<any>(
          `select id from makeup_lesson where org_id=$1 and student_id=$2 and status in ('pending','scheduled') and note like '%停课%' limit 1`,
          [ctx.auth.orgId, st.id],
        );
        if (!exists[0]) {
          await ctx.tx.query(
            `insert into makeup_lesson (org_id, student_id, class_group_id, schedule_id, status, note, created_by)
             values ($1,$2,$3,$4,'pending','停课自动生成待补课',$5)`,
            [ctx.auth.orgId, st.id, sch.class_group_id, args.scheduleId, ctx.auth.userId],
          );
          created += 1;
        }
      }
    }
    return outcome(`已停课，并生成 ${created} 条补课待办。`, [
      opsTableCard('停课结果', [{ key: 'name', label: '项目' }, { key: 'value', label: '结果' }], [
        { name: '课次状态', value: '已停课' },
        { name: '补课待办', value: created },
      ]),
    ], 'schedule', [t('class_schedule', 1, 'write'), t('schedule_change', 1, 'write'), t('makeup_lesson', created, 'write')], {
      resourceId: args.scheduleId,
      before: { status: sch.status },
      after: { status: 'cancelled', makeupCreated: created },
    });
  },
};

const makeupComplete: ToolDefinition = {
  name: 'makeup.complete',
  description: '补课完成销账，写课消流水。用户说补课完成、补课销账、补课已上时使用。',
  input: z.object({ makeupId: z.string().uuid().optional(), studentId: z.string().uuid().optional(), note: z.string().max(200).optional() }),
  permission: 'makeup:create',
  resource: 'makeup',
  risk: 'low',
  allowedScopes: ['org', 'campus', 'class'],
  async handler(ctx, args) {
    let mk: any = null;
    if (args.makeupId) {
      const rows = await ctx.tx.query<any>(`select * from makeup_lesson where org_id=$1 and id=$2`, [ctx.auth.orgId, args.makeupId]);
      mk = rows[0];
    } else if (args.studentId) {
      const rows = await ctx.tx.query<any>(
        `select m.* from makeup_lesson m join student s on s.id=m.student_id
         where m.org_id=$1 and m.student_id=$2 and m.status in ('pending','scheduled')
           ${ctx.auth.scope === 'class' ? 'and m.class_group_id in (select id from class_group where teacher_id=$3)' : ''}
         order by m.created_at desc limit 1`,
        ctx.auth.scope === 'class' ? [ctx.auth.orgId, args.studentId, ctx.auth.userId] : [ctx.auth.orgId, args.studentId],
      );
      mk = rows[0];
    } else {
      const rows = await ctx.tx.query<any>(
        `select * from makeup_lesson where org_id=$1 and status in ('pending','scheduled') order by created_at asc limit 1`,
        [ctx.auth.orgId],
      );
      mk = rows[0];
    }
    if (!mk) throw new ToolError('VALIDATION_FAILED', '补课记录不存在');
    if (mk.status === 'done') throw new ToolError('CONFLICT', '该补课已销账');
    await ctx.tx.query(`update makeup_lesson set status='done', note=coalesce($1,note), updated_at=now() where id=$2`, [
      args.note ?? '补课完成销账',
      mk.id,
    ]);
    await ctx.tx.query(
      `insert into lesson_consumption (org_id, student_id, attendance_id, schedule_id, lessons, type, note, created_by)
       values ($1,$2,$3,$4,1,'makeup',$5,$6)`,
      [ctx.auth.orgId, mk.student_id, mk.attendance_id, mk.schedule_id, args.note ?? '补课完成销账', ctx.auth.userId],
    );
    return outcome('补课已完成销账，并写入课时流水。', [
      opsTableCard('补课销账', [{ key: 'name', label: '项目' }, { key: 'value', label: '结果' }], [
        { name: '补课状态', value: '已完成' },
        { name: '课消流水', value: '1 条' },
      ]),
    ], 'makeup', [t('makeup_lesson', 1, 'write'), t('lesson_consumption', 1, 'write')], {
      resourceId: mk.id,
      after: { status: 'done', studentId: mk.student_id },
    });
  },
};

const lessonPlanCreate: ToolDefinition = {
  name: 'lesson_plan.create',
  description: '创建教案/教研资料。用户说写教案、教研资料、备课资料时使用。',
  input: z.object({
    title: z.string().min(2).max(60),
    content: z.string().min(5).max(4000),
    courseId: z.string().uuid().optional(),
    tags: z.array(z.string().max(12)).max(6).default([]),
  }),
  permission: 'comment:create',
  resource: 'academic',
  risk: 'low',
  allowedScopes: ['org', 'campus', 'class'],
  async handler(ctx, args) {
    const rows = await ctx.tx.query<{ id: string }>(
      `insert into lesson_plan (org_id, course_id, title, content, tags, created_by)
       values ($1,$2,$3,$4,$5,$6) returning id`,
      [ctx.auth.orgId, args.courseId ?? null, args.title, args.content, `{${args.tags.map((x: string) => `"${x.replace(/"/g, '')}"`).join(',')}}`, ctx.auth.userId],
    );
    return outcome(`教案《${args.title}》已归档，可在教案库检索复用。`, [
      opsTableCard('教案已归档', [{ key: 'name', label: '教案' }, { key: 'tags', label: '标签' }], [{ name: args.title, tags: args.tags.join('、') || '—' }]),
    ], 'academic', [t('lesson_plan', 1, 'write')], { resourceId: rows[0].id, after: { title: args.title } });
  },
};

const homeworkCreate: ToolDefinition = {
  name: 'homework.create',
  description: '按班级布置作业，家长端收到待完成条目。用户说布置作业、发作业时使用。',
  input: z.object({
    classGroupId: z.string().uuid(),
    title: z.string().min(2).max(60),
    content: z.string().min(2).max(2000),
    dueAt: z.string().datetime({ offset: true }).optional(),
  }),
  permission: 'comment:create',
  resource: 'academic',
  risk: 'low',
  allowedScopes: ['org', 'campus', 'class'],
  async handler(ctx, args) {
    const cls = await ctx.tx.query<any>(`select * from class_group where org_id=$1 and id=$2`, [ctx.auth.orgId, args.classGroupId]);
    if (!cls[0]) throw new ToolError('VALIDATION_FAILED', '班级不存在');
    const hw = await ctx.tx.query<{ id: string }>(
      `insert into homework (org_id, campus_id, class_group_id, course_id, title, content, due_at, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
      [ctx.auth.orgId, cls[0].campus_id, args.classGroupId, cls[0].course_id, args.title, args.content, args.dueAt ?? null, ctx.auth.userId],
    );
    const students = await ctx.tx.query<any>(
      `select id, parent_user_id from student where org_id=$1 and class_group_id=$2 and status='active'`,
      [ctx.auth.orgId, args.classGroupId],
    );
    let pushed = 0;
    for (const s of students) {
      if (!s.parent_user_id) continue;
      await ctx.tx.query(
        `insert into notification (org_id, user_id, kind, title, body, payload, channel, dedupe_key)
         values ($1,$2,'homework','新作业',$3,$4,'in_app',$5) on conflict do nothing`,
        [ctx.auth.orgId, s.parent_user_id, args.title, JSON.stringify({ homeworkId: hw[0].id }), `homework:${hw[0].id}:${s.parent_user_id}`],
      );
      pushed += 1;
    }
    return outcome(`已给${cls[0].name}布置作业《${args.title}》，${students.length} 名学员家长端可见。`, [
      opsTableCard('作业布置结果', [{ key: 'name', label: '项目' }, { key: 'value', label: '结果' }], [
        { name: '班级', value: cls[0].name },
        { name: '学员数', value: students.length },
        { name: '家长通知', value: pushed },
      ]),
    ], 'academic', [t('homework', 1, 'write'), t('notification', pushed, 'write')], {
      resourceId: hw[0].id,
      after: { classGroupId: args.classGroupId, students: students.length },
    });
  },
};

const homeworkGrade: ToolDefinition = {
  name: 'homework.grade',
  description: '批改作业并回传评语。用户说批改作业、作业打分时使用。',
  input: z.object({
    homeworkId: z.string().uuid(),
    studentId: z.string().uuid(),
    score: z.number().int().min(0).max(100),
    feedback: z.string().min(1).max(500),
  }),
  permission: 'comment:create',
  resource: 'academic',
  risk: 'low',
  allowedScopes: ['org', 'campus', 'class'],
  async handler(ctx, args) {
    const rows = await ctx.tx.query<any>(
      `update homework_submission set status='graded', score=$1, feedback=$2, graded_at=now(), graded_by=$3
       where homework_id=$4 and student_id=$5 and org_id=$6 returning *`,
      [args.score, args.feedback, ctx.auth.userId, args.homeworkId, args.studentId, ctx.auth.orgId],
    );
    if (!rows[0]) throw new ToolError('VALIDATION_FAILED', '该学员尚未提交作业');
    const parent = await ctx.tx.query<any>(`select parent_user_id from student where id=$1`, [args.studentId]);
    if (parent[0]?.parent_user_id) {
      await ctx.tx.query(
        `insert into notification (org_id, user_id, kind, title, body, payload, channel, dedupe_key)
         values ($1,$2,'homework','作业批改完成',$3,$4,'in_app',$5) on conflict do nothing`,
        [ctx.auth.orgId, parent[0].parent_user_id, `得分 ${args.score}：${args.feedback}`, JSON.stringify({ homeworkId: args.homeworkId }), `hw-grade:${args.homeworkId}:${args.studentId}`],
      );
    }
    return outcome(`作业已批改，得分 ${args.score}，评语已回传家长端。`, [
      opsTableCard('作业批改', [{ key: 'name', label: '项目' }, { key: 'value', label: '结果' }], [
        { name: '得分', value: args.score },
        { name: '评语', value: args.feedback },
      ]),
    ], 'academic', [t('homework_submission', 1, 'write'), t('notification', 1, 'write')], {
      resourceId: args.homeworkId,
      after: { studentId: args.studentId, score: args.score },
    });
  },
};

const assessmentCreate: ToolDefinition = {
  name: 'assessment.create',
  description: '录入测评并生成学情报告。用户说测评、学情分析、学情报告时使用。',
  input: z.object({
    studentId: z.string().uuid(),
    title: z.string().min(2).max(60),
    score: z.number().min(0).max(150),
    fullScore: z.number().min(1).default(100),
    weakPoints: z.string().max(200).default(''),
    courseId: z.string().uuid().optional(),
  }),
  permission: 'comment:create',
  resource: 'academic',
  risk: 'low',
  allowedScopes: ['org', 'campus', 'class'],
  async handler(ctx, args) {
    const s = await scopedStudent(ctx, args.studentId);
    const rate = args.score / args.fullScore;
    const report = `得分 ${args.score}/${args.fullScore}。${rate >= 0.85 ? '整体掌握良好' : rate >= 0.6 ? '基础尚可，需要针对薄弱点巩固' : '基础薄弱，建议降低难度并增加练习'}。薄弱点：${args.weakPoints || '待老师补充'}。`;
    const rows = await ctx.tx.query<{ id: string }>(
      `insert into assessment (org_id, student_id, course_id, title, score, full_score, weak_points, report, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
      [ctx.auth.orgId, s.id, args.courseId ?? null, args.title, args.score, args.fullScore, args.weakPoints || null, report, ctx.auth.userId],
    );
    return outcome(`已生成${s.name}的学情报告：${report}`, [
      opsTableCard('学情分析报告', [{ key: 'name', label: '项目' }, { key: 'value', label: '结果' }], [
        { name: '学员', value: s.name },
        { name: '得分', value: `${args.score}/${args.fullScore}` },
        { name: '薄弱点', value: args.weakPoints || '待补充' },
      ], { summary: report }),
    ], 'academic', [t('assessment', 1, 'write')], { resourceId: rows[0].id, after: { studentId: s.id, score: args.score } });
  },
};

const financePlanCreate: ToolDefinition = {
  name: 'finance.plan.create',
  description: '创建收费方案，支持课时包与按期收费。用户说收费方案、课时包价格、按期收费时使用。',
  input: z.object({
    name: z.string().min(2).max(50),
    price: z.number().min(0),
    courseId: z.string().uuid().optional(),
    mode: z.enum(['lesson_package', 'period', 'both']).default('lesson_package'),
    lessons: z.number().int().min(0).default(0),
    months: z.number().int().min(0).default(0),
  }),
  permission: 'finance:create',
  resource: 'finance',
  risk: 'low',
  allowedScopes: ['org', 'campus'],
  async handler(ctx, args) {
    const rows = await ctx.tx.query<{ id: string }>(
      `insert into charge_plan (org_id, course_id, name, mode, price, lessons, months)
       values ($1,$2,$3,$4,$5,$6,$7) returning id`,
      [ctx.auth.orgId, args.courseId ?? null, args.name, args.mode, args.price, args.lessons, args.months],
    );
    return outcome(`收费方案「${args.name}」已创建：¥${args.price}，${args.mode === 'period' ? `${args.months} 个月` : `${args.lessons} 课时`}。`, [
      opsTableCard('收费方案', [{ key: 'name', label: '方案' }, { key: 'price', label: '价格' }, { key: 'mode', label: '模式' }, { key: 'content', label: '包含' }], [
        { name: args.name, price: `¥${args.price}`, mode: args.mode, content: args.mode === 'period' ? `${args.months} 个月` : `${args.lessons} 课时` },
      ]),
    ], 'finance', [t('charge_plan', 1, 'write')], { resourceId: rows[0].id, after: { name: args.name, price: args.price } });
  },
};

const financeOrderCreate: ToolDefinition = {
  name: 'finance.order.create',
  description: '创建报名订单并应用优惠，生成应收账单。用户说报名订单、下单、优惠、折扣时使用。',
  input: z.object({
    studentId: z.string().uuid(),
    title: z.string().min(2).max(60),
    amount: z.number().min(0),
    discountAmount: z.number().min(0).default(0),
    discountLabel: z.string().max(30).optional(),
    courseId: z.string().uuid().optional(),
    planId: z.string().uuid().optional(),
  }),
  permission: 'finance:create',
  resource: 'finance',
  risk: 'high',
  allowedScopes: ['org', 'campus'],
  async prepare(args) {
    return { summary: `创建报名订单 ¥${args.amount}（优惠 ¥${args.discountAmount}）`, impact: '将写入订单与应收账单；确认前不会落库。' };
  },
  async handler(ctx, args) {
    const s = await scopedStudent(ctx, args.studentId);
    if (args.discountAmount > args.amount) throw new ToolError('VALIDATION_FAILED', '优惠金额不能大于订单金额');
    const finalAmount = Number((args.amount - args.discountAmount).toFixed(2));
    const bill = await ctx.tx.query<{ id: string }>(
      `insert into finance_bill (org_id, student_id, title, amount_due, status, due_date, period_start, period_end, created_by)
       values ($1,$2,$3,$4,'unpaid',current_date+7,current_date,current_date+90,$5) returning id`,
      [ctx.auth.orgId, s.id, args.title, finalAmount, ctx.auth.userId],
    );
    const order = await ctx.tx.query<{ id: string }>(
      `insert into enrollment_order (org_id, student_id, course_id, plan_id, title, amount, discount_amount, final_amount, status, discount_label, bill_id, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,'pending',$9,$10,$11) returning id`,
      [ctx.auth.orgId, s.id, args.courseId ?? null, args.planId ?? null, args.title, args.amount, args.discountAmount, finalAmount, args.discountLabel ?? null, bill[0].id, ctx.auth.userId],
    );
    return outcome(`已为${s.name}创建订单：原价 ¥${args.amount}${args.discountAmount ? `，优惠 ¥${args.discountAmount}（${args.discountLabel ?? '优惠'}）` : ''}，应收 ¥${finalAmount}。`, [
      opsTableCard('报名订单', [{ key: 'name', label: '项目' }, { key: 'value', label: '金额' }], [
        { name: '订单金额', value: `¥${args.amount}` },
        { name: '优惠', value: `-¥${args.discountAmount}` },
        { name: '应收', value: `¥${finalAmount}` },
      ]),
    ], 'finance', [t('enrollment_order', 1, 'write'), t('finance_bill', 1, 'write')], {
      resourceId: order[0].id,
      after: { studentId: s.id, finalAmount, billId: bill[0].id },
    });
  },
};

const refundRequest: ToolDefinition = {
  name: 'finance.refund.request',
  description: '提交退费申请，需审批后执行。用户说退费、申请退款时使用。',
  input: z.object({ studentId: z.string().uuid(), amount: z.number().positive(), reason: z.string().max(200).optional(), billId: z.string().uuid().optional() }),
  permission: 'finance:create',
  resource: 'finance',
  risk: 'high',
  allowedScopes: ['org', 'campus'],
  async prepare(args) {
    return { summary: `提交退费申请 ¥${args.amount}`, impact: '将写退费申请，审批通过后才退款；确认前不会落库。' };
  },
  async handler(ctx, args) {
    const s = await scopedStudent(ctx, args.studentId);
    const rows = await ctx.tx.query<{ id: string }>(
      `insert into refund_request (org_id, student_id, bill_id, amount, reason, status, requested_by)
       values ($1,$2,$3,$4,$5,'pending',$6) returning id`,
      [ctx.auth.orgId, s.id, args.billId ?? null, args.amount, args.reason ?? null, ctx.auth.userId],
    );
    return outcome(`已提交${s.name}的退费申请 ¥${args.amount}，审批通过后才会退款。`, [
      opsTableCard('退费申请', [{ key: 'name', label: '项目' }, { key: 'value', label: '结果' }], [
        { name: '学员', value: s.name },
        { name: '金额', value: `¥${args.amount}` },
        { name: '状态', value: '待审批' },
      ]),
    ], 'finance', [t('refund_request', 1, 'write')], { resourceId: rows[0].id, after: { studentId: s.id, amount: args.amount } });
  },
};

const refundApprove: ToolDefinition = {
  name: 'finance.refund.approve',
  description: '审批退费并写退款流水。用户说同意退费、审批退费时使用。',
  input: z.object({ refundId: z.string().uuid() }),
  permission: 'finance:create',
  resource: 'finance',
  risk: 'high',
  allowedScopes: ['org', 'campus'],
  async prepare(args) {
    return { summary: `审批通过退费单 ${args.refundId}`, impact: '将写入一条退款流水并回写账单，金额不可再改' };
  },
  async handler(ctx, args) {
    const rows = await ctx.tx.query<any>(`select * from refund_request where org_id=$1 and id=$2`, [ctx.auth.orgId, args.refundId]);
    const r = rows[0];
    if (!r) throw new ToolError('VALIDATION_FAILED', '退费申请不存在');
    if (r.status !== 'pending') throw new ToolError('CONFLICT', '该退费申请已处理');
    await ctx.tx.query(`update refund_request set status='refunded', approved_by=$1, decided_at=now() where id=$2`, [ctx.auth.userId, args.refundId]);
    await ctx.tx.query(
      `insert into payment (org_id, student_id, bill_id, direction, amount, method, operator_id, note)
       values ($1,$2,$3,'refund',$4,'other',$5,'退费审批通过')`,
      [ctx.auth.orgId, r.student_id, r.bill_id, r.amount, ctx.auth.userId],
    );
    if (r.bill_id) {
      await ctx.tx.query(
        `update finance_bill set amount_paid=greatest(0, amount_paid-$1),
           status=case when amount_paid-$1 <= 0 then 'refunded' when amount_paid-$1 < amount_due then 'partial' else 'paid' end,
           updated_at=now() where id=$2`,
        [r.amount, r.bill_id],
      );
    }
    await ctx.tx.query(
      `insert into ops_change_log (org_id, entity_type, entity_id, action, before, after, created_by)
       values ($1,'refund',$2,'approve',$3,$4,$5)`,
      [ctx.auth.orgId, args.refundId, JSON.stringify({ status: r.status }), JSON.stringify({ status: 'refunded', amount: r.amount }), ctx.auth.userId],
    );
    return outcome(`退费已审批通过，退款 ¥${r.amount} 已写流水。`, [
      opsTableCard('退费完成', [{ key: 'name', label: '项目' }, { key: 'value', label: '结果' }], [
        { name: '退款金额', value: `¥${r.amount}` },
        { name: '状态', value: '已退款' },
      ]),
    ], 'finance', [t('refund_request', 1, 'write'), t('payment', 1, 'write'), t('finance_bill', r.bill_id ? 1 : 0, 'write')], {
      resourceId: args.refundId,
      after: { amount: money(r.amount), studentId: r.student_id },
    });
  },
};

const receiptIssue: ToolDefinition = {
  name: 'finance.receipt.issue',
  description: '收款后开具收据/发票申请。用户说开收据、开发票时使用。',
  input: z.object({ paymentId: z.string().uuid(), rtype: z.enum(['receipt', 'invoice']).default('receipt') }),
  permission: 'finance:create',
  resource: 'finance',
  risk: 'low',
  allowedScopes: ['org', 'campus'],
  async handler(ctx, args) {
    const pay = await ctx.tx.query<any>(`select * from payment where org_id=$1 and id=$2`, [ctx.auth.orgId, args.paymentId]);
    if (!pay[0]) throw new ToolError('VALIDATION_FAILED', '收款流水不存在');
    const no = `${args.rtype === 'invoice' ? 'INV' : 'RC'}${new Date().toISOString().slice(0, 10).replace(/-/g, '')}${String(Date.now()).slice(-5)}`;
    const rows = await ctx.tx.query<{ id: string }>(
      `insert into receipt (org_id, payment_id, student_id, no, rtype, amount, status)
       values ($1,$2,$3,$4,$5,$6,'issued') returning id`,
      [ctx.auth.orgId, args.paymentId, pay[0].student_id, no, args.rtype, pay[0].amount],
    );
    return outcome(`已开具${args.rtype === 'invoice' ? '发票申请' : '收据'} ${no}，金额 ¥${pay[0].amount}。`, [
      opsTableCard('收据/发票', [{ key: 'name', label: '编号' }, { key: 'value', label: '内容' }], [
        { name: no, value: `¥${pay[0].amount}` },
      ]),
    ], 'finance', [t('receipt', 1, 'write')], { resourceId: rows[0].id, after: { paymentId: args.paymentId, no } });
  },
};

const opsAlerts: ToolDefinition = {
  name: 'ops.alerts',
  description: '主动经营预警：未跟进线索、课时不足、合同到期、待审批等。用户说经营预警、今日待办、风险提醒时使用。',
  input: z.object({}),
  permission: 'report:read',
  resource: 'report',
  risk: 'read',
  allowedScopes: ['org', 'campus'],
  async handler(ctx) {
    const orgId = ctx.auth.orgId;
    const overdue = await ctx.tx.query<any>(
      `select count(*)::int as c from lead where org_id=$1 and status in ('new','contacted') and merged_into is null
         and coalesce(next_follow_at, created_at) < now() - interval '3 days'`,
      [orgId],
    );
    const low = await ctx.tx.query<any>(
      `select sc.id, s.name as student_name, co.name as course_name, sc.remaining_lessons
       from student_course sc join student s on s.id=sc.student_id join course co on co.id=sc.course_id
       where sc.org_id=$1 and sc.status='active' and sc.remaining_lessons <= 5 order by sc.remaining_lessons limit 10`,
      [orgId],
    );
    const contracts = await ctx.tx.query<any>(
      `select c.id, s.name as student_name, c.end_date from student_contract c join student s on s.id=c.student_id
       where c.org_id=$1 and c.status='signed' and c.end_date between current_date - 5 and current_date + 30
       order by c.end_date limit 10`,
      [orgId],
    );
    const pending = await ctx.tx.query<any>(
      `select (select count(*)::int from refund_request where org_id=$1 and status='pending') as refunds,
              (select count(*)::int from approval_request where org_id=$1 and status in ('pending_campus','pending_group')) as approvals,
              (select count(*)::int from leave_request where org_id=$1 and status='pending') as leaves,
              (select count(*)::int from parent_message where org_id=$1 and status='open') as messages`,
      [orgId],
    );
    const p = pending[0] ?? {};
    const alerts = [
      { kind: 'overdue_lead', title: '超时未跟进线索', detail: '超过 3 天未跟进', count: Number(overdue[0]?.c ?? 0) },
      { kind: 'low_lesson', title: '课时不足学员', detail: '剩余 ≤5 课时，建议续费', count: low.length },
      { kind: 'contract_expiry', title: '合同即将到期', detail: '30 天内到期需续费沟通', count: contracts.length },
      { kind: 'refund', title: '待审批退费', detail: '退费申请等待处理', count: Number(p.refunds ?? 0) },
      { kind: 'approval', title: '待审批事项', detail: '校区/集团审批流', count: Number(p.approvals ?? 0) },
      { kind: 'leave', title: '待审批请假', detail: '家长提交的请假申请', count: Number(p.leaves ?? 0) },
      { kind: 'message', title: '家长未回复消息', detail: '家长端双向消息待回复', count: Number(p.messages ?? 0) },
    ];
    return outcome(
      `今日经营预警 ${alerts.filter((a) => a.count > 0).length} 类，其中超时未跟进 ${alerts[0].count} 条、课时不足 ${low.length} 人。`,
      [opsAlertCard('今日经营预警', alerts, { lowLessons: low, expiringContracts: contracts })],
      'report',
      [t('lead', alerts[0].count), t('student_course', low.length), t('student_contract', contracts.length)],
      { after: { alerts } },
    );
  },
};

const opsUndo: ToolDefinition = {
  name: 'ops.undo',
  description: '撤销最近一次可撤销的写操作（学籍状态、调课、退费审批、活动状态）。用户说撤销、撤回刚才的操作时使用。',
  input: z.object({ changeId: z.string().uuid().optional() }),
  permission: 'org:manage',
  resource: 'platform',
  risk: 'high',
  allowedScopes: ['org', 'campus'],
  async prepare(args) {
    return { summary: `撤销写操作 ${args.changeId ?? '最近一次'}`, impact: '将按变更日志回滚业务数据，并标记该变更已撤销' };
  },
  async handler(ctx, args) {
    const rows = await ctx.tx.query<any>(
      `select * from ops_change_log where org_id=$1 and undone=false
         ${args.changeId ? 'and id=$2' : ''} order by created_at desc limit 1`,
      args.changeId ? [ctx.auth.orgId, args.changeId] : [ctx.auth.orgId],
    );
    const change = rows[0];
    if (!change) throw new ToolError('VALIDATION_FAILED', '没有可撤销的写操作');
    if (change.entity_type === 'student') {
      await ctx.tx.query(`update student set status=$1, updated_at=now() where id=$2 and org_id=$3`, [
        change.before?.status ?? 'active',
        change.entity_id,
        ctx.auth.orgId,
      ]);
    } else if (change.entity_type === 'schedule') {
      const b = change.before ?? {};
      await ctx.tx.query(`update class_schedule set start_at=$1, end_at=$2, status=$3, updated_at=now() where id=$4 and org_id=$5`, [
        b.start_at,
        b.end_at,
        b.status ?? 'scheduled',
        change.entity_id,
        ctx.auth.orgId,
      ]);
    } else if (change.entity_type === 'refund') {
      await ctx.tx.query(`update refund_request set status='pending', approved_by=null, decided_at=null where id=$1 and org_id=$2`, [
        change.entity_id,
        ctx.auth.orgId,
      ]);
    } else if (change.entity_type === 'campaign') {
      await ctx.tx.query(`update campaign set status=$1 where id=$2 and org_id=$3`, [
        change.before?.status ?? 'active',
        change.entity_id,
        ctx.auth.orgId,
      ]);
    } else {
      throw new ToolError('VALIDATION_FAILED', '该类型写操作暂不支持撤销');
    }
    await ctx.tx.query(`update ops_change_log set undone=true where id=$1`, [change.id]);
    const res = { undone: true, changeId: change.id, entityType: change.entity_type, action: change.action };
    return outcome(`已撤销 ${res.entityType} 的 ${res.action} 操作。`, [
      opsTableCard('撤销结果', [{ key: 'name', label: '项目' }, { key: 'value', label: '结果' }], [
        { name: '实体', value: res.entityType },
        { name: '操作', value: res.action },
        { name: '状态', value: '已撤销' },
      ]),
    ], 'platform', [t('ops_change_log', 1, 'write')], { resourceId: res.changeId, after: res });
  },
};

const aiCopy: ToolDefinition = {
  name: 'ai.copy',
  description: '生成课评、通知、家长沟通话术。用户说写课评、写通知、生成话术时使用。',
  input: z.object({
    kind: z.enum(['comment', 'notice', 'script']).default('comment'),
    studentId: z.string().uuid().optional(),
    className: z.string().max(40).optional(),
    keywords: z.string().max(100).optional(),
  }),
  permission: 'comment:create',
  resource: 'academic',
  risk: 'low',
  allowedScopes: ['org', 'campus', 'class'],
  async handler(ctx, args) {
    let name = '';
    if (args.studentId) {
      const s = await scopedStudent(ctx, args.studentId);
      name = s.name;
    }
    const kw = args.keywords ?? '课堂参与、作业完成、下一步建议';
    const texts: Record<string, string> = {
      comment: `${name || args.className || '孩子'}今天课堂参与积极，能主动回答问题，${kw.split('、')[0] ?? '练习'}完成质量较好。建议课后每天坚持 10 分钟巩固，下周我们会重点跟进计算准确率。`,
      notice: `【课程通知】${args.className || '本班'}本周课程正常进行，请提前 10 分钟到校。带好练习册与水杯；如需请假请在家长端提交申请，我们会安排补课。`,
      script: `家长您好，我是${name ? name + '的' : ''}课程老师。这周孩子${kw.split('、')[0] ?? '课堂表现'}不错，我们整理了三点反馈：1）课堂参与；2）作业完成；3）下周计划。您看今晚 8 点方便电话沟通 5 分钟吗？`,
    };
    return outcome('已生成可发送文案，可直接复制或继续改写。', [
      opsTableCard('AI 文案', [{ key: 'name', label: '类型' }, { key: 'value', label: '文案' }], [
        { name: args.kind === 'comment' ? '课评' : args.kind === 'notice' ? '通知' : '话术', value: texts[args.kind] },
      ], { summary: texts[args.kind] }),
    ], 'academic', [t('student_comment', 0)], { after: { kind: args.kind, length: texts[args.kind].length } });
  },
};

const chargeItemCreate: ToolDefinition = {
  name: 'charge_item.create',
  description: '维护收费项目。用户说新增收费项目、收费目录时使用。',
  input: z.object({
    name: z.string().min(2).max(50),
    amount: z.number().min(0),
    lessons: z.number().int().min(0).default(0),
    category: z.string().max(20).optional(),
  }),
  permission: 'finance:create',
  resource: 'finance',
  risk: 'low',
  allowedScopes: ['org'],
  async handler(ctx, args) {
    const rows = await ctx.tx.query<any>(
      `insert into charge_item (org_id, name, category, amount, lessons, status)
       values ($1,$2,$3,$4,$5,'active')
       on conflict (org_id, name) do update set amount=excluded.amount, lessons=excluded.lessons,
         category=excluded.category, status='active' returning id`,
      [ctx.auth.orgId, args.name, args.category ?? null, args.amount, args.lessons],
    );
    return outcome(`收费项目「${args.name}」已保存：¥${args.amount} / ${args.lessons} 课时。`, [
      opsTableCard('收费项目', [{ key: 'name', label: '项目' }, { key: 'amount', label: '金额' }, { key: 'lessons', label: '课时' }], [
        { name: args.name, amount: `¥${args.amount}`, lessons: args.lessons },
      ]),
    ], 'finance', [t('charge_item', 1, 'write')], { resourceId: rows[0].id, after: { name: args.name, amount: args.amount } });
  },
};

const contractTemplateCreate: ToolDefinition = {
  name: 'contract.template.create',
  description: '维护电子合同模板。用户说新增合同模板、合同模板管理时使用。',
  input: z.object({ name: z.string().min(2).max(60), content: z.string().min(10).max(4000), version: z.string().max(10).default('v1') }),
  permission: 'contract:create',
  resource: 'contract',
  risk: 'low',
  allowedScopes: ['org'],
  async handler(ctx, args) {
    const rows = await ctx.tx.query<any>(
      `insert into contract_template (org_id, name, content, version, is_active)
       values ($1,$2,$3,$4,true)
       on conflict (org_id, name, version) do update set content=excluded.content, is_active=true returning id`,
      [ctx.auth.orgId, args.name, args.content, args.version],
    );
    return outcome(`合同模板「${args.name} ${args.version}」已保存并启用。`, [
      opsTableCard('合同模板', [{ key: 'name', label: '模板' }, { key: 'version', label: '版本' }, { key: 'status', label: '状态' }], [
        { name: args.name, version: args.version, status: '启用' },
      ]),
    ], 'contract', [t('contract_template', 1, 'write')], { resourceId: rows[0].id, after: { name: args.name, version: args.version } });
  },
};

export const opsTools: ToolDefinition[] = [
  campaignCreate,
  campaignList,
  referralCreate,
  referralSettle,
  leadCall,
  studentStatus,
  studentTransfer,
  studentBatchClass,
  scheduleReschedule,
  scheduleTransferCampus,
  scheduleCancel,
  makeupComplete,
  lessonPlanCreate,
  homeworkCreate,
  homeworkGrade,
  assessmentCreate,
  financePlanCreate,
  financeOrderCreate,
  refundRequest,
  refundApprove,
  receiptIssue,
  opsAlerts,
  opsUndo,
  aiCopy,
  chargeItemCreate,
  contractTemplateCreate,
];
