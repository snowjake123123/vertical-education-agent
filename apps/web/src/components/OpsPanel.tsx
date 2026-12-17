import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, type AuthInfo } from '../api';
import Icon from './Icon';
import ParityPanel from './ParityPanel';

type Tab = 'overview' | 'growth' | 'finance' | 'academic' | 'comms' | 'platform' | 'parity';

const TABS: Array<{ key: Tab; label: string }> = [
  { key: 'overview', label: '经营总览' },
  { key: 'growth', label: '增长裂变' },
  { key: 'finance', label: '财务订单' },
  { key: 'academic', label: '教学教务' },
  { key: 'comms', label: '家校/审批' },
  { key: 'platform', label: '平台与开放' },
  { key: 'parity', label: '对标补齐' },
];

const money = (v: unknown) => `¥${Number(v ?? 0).toLocaleString('zh-CN')}`;
const fmtDate = (v: unknown) => {
  if (!v) return '—';
  const d = new Date(String(v));
  return Number.isNaN(d.getTime()) ? String(v) : d.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
};

export default function OpsPanel({
  open,
  auth,
  onClose,
  notify,
}: {
  open: boolean;
  auth: AuthInfo;
  onClose: () => void;
  notify: (type: 'ok' | 'error', text: string) => void;
}) {
  const [tab, setTab] = useState<Tab>('overview');
  const [campusId, setCampusId] = useState('');
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<Record<string, any>>({});
  const [form, setForm] = useState<Record<string, string>>({});

  const canManage = Boolean(auth.permissions?.includes('org:manage'));
  const canFinance = Boolean(auth.permissions?.includes('finance:create'));
  const canAcademic = Boolean(auth.permissions?.includes('comment:create'));

  const load = useCallback(async () => {
    setLoading(true);
    const endpoints: Record<string, () => Promise<any>> = {
      overview: () => api.opsGet('overview', campusId ? { campusId } : {}),
      alerts: () => api.opsGet('alerts'),
      campaigns: () => api.opsGet('campaigns'),
      referrals: () => api.opsGet('referrals'),
      campuses: () => api.opsGet('campuses'),
      plans: () => api.opsGet('plans'),
      chargeItems: () => api.opsGet('charge-items'),
      contractTemplates: () => api.opsGet('contract-templates'),
      contracts: () => api.opsGet('contracts'),
      orders: () => api.opsGet('orders'),
      refunds: () => api.opsGet('refunds'),
      wallets: () => api.opsGet('wallets'),
      coupons: () => api.opsGet('coupons'),
      receipts: () => api.opsGet('receipts'),
      homework: () => api.opsGet('homework'),
      lessonPlans: () => api.opsGet('lesson-plans'),
      assessments: () => api.opsGet('assessments'),
      approvals: () => api.opsGet('approvals'),
      makeupBoard: () => api.opsGet('makeup/schedule-board'),
      textbooks: () => api.opsGet('textbooks'),
      shopOrders: () => api.opsGet('shop/orders'),
      leaves: () => api.opsGet('leaves'),
      messages: () => api.opsGet('messages'),
      payroll: () => api.opsGet('payroll'),
      profitability: () => api.opsGet('profitability'),
      risk: () => api.opsGet('students/risk'),
      calls: () => api.opsGet('calls'),
      resources: () => api.opsGet('campus-resources'),
      pricing: () => api.opsGet('plans/campus-pricing'),
      schedules: () => api.view('schedules', { pageSize: 12 }),
    };
    const entries = await Promise.all(
      Object.entries(endpoints).map(async ([k, fn]) => {
        try {
          return [k, await fn()] as const;
        } catch {
          return [k, null] as const;
        }
      }),
    );
    setData(Object.fromEntries(entries));
    if (canManage) {
      const [keys, hooks, integrations, wecom] = await Promise.all([
        api.adminGet('api-keys').catch(() => null),
        api.adminGet('webhooks').catch(() => null),
        api.adminGet('integrations').catch(() => null),
        api.adminGet('wecom').catch(() => null),
      ]);
      setData((d) => ({ ...d, keys, hooks, integrations, wecom }));
    }
    setLoading(false);
  }, [canManage, campusId]);

  useEffect(() => {
    if (open) void load();
  }, [open, load]);

  const overview = data.overview;
  const kpis = overview?.kpis ?? {};

  const act = async (fn: () => Promise<any>, okText: string) => {
    try {
      await fn();
      notify('ok', okText);
      await load();
    } catch (err) {
      notify('error', (err as Error).message || '操作失败');
    }
  };

  const cards = useMemo(() => {
    if (!overview) return [];
    return [
      ['本月营收', money(kpis.revenue), '较上月口径一致'],
      ['欠费金额', money(kpis.outstanding), `${kpis.lowLessonStudents ?? 0} 名学员课时不足`],
      ['出勤率', `${kpis.attendanceRate ?? 0}%`, '近 30 天考勤'],
      ['课消率', `${kpis.consumptionRate ?? 0}%`, '已用/总课时'],
      ['续费率', `${kpis.renewalRate ?? 0}%`, '合同到期与在读口径'],
      ['经营毛利', money(kpis.profit), `课酬成本 ${money(kpis.payroll)}`],
    ];
  }, [overview, kpis]);

  if (!open) return null;

  return (
    <>
      <div className="fixed inset-0 z-40 bg-slate-900/25 backdrop-blur-sm" onClick={onClose} />
      <aside className="fixed inset-y-0 right-0 z-50 flex w-full max-w-[900px] flex-col border-l border-white/70 bg-white/95 shadow-soft backdrop-blur-xl">
        <div className="flex items-center gap-3 border-b border-slate-100 px-5 py-4">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-brand-600 to-sky-400 text-white">
            <Icon name="chart" className="h-4 w-4" />
          </div>
          <div className="min-w-0 flex-1">
            <h3 className="text-[15px] font-semibold text-slate-800">经营中心</h3>
            <p className="text-[10.5px] text-slate-400">
              {auth.org.name} · 增长 / 财务 / 教学 / 平台 · 所有写操作写审计
            </p>
          </div>
          {loading ? <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-brand-200 border-t-brand-600" /> : null}
          <button type="button" onClick={() => void load()} className="btn-ghost !px-2 !py-1.5 !text-[11px]">刷新</button>
          <button type="button" className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100" onClick={onClose}><Icon name="x" /></button>
        </div>

        <div className="flex gap-1 overflow-x-auto border-b border-slate-100 px-4 py-2 no-scrollbar">
          {TABS.map((t) => (
            <button key={t.key} type="button" onClick={() => setTab(t.key)} className={`shrink-0 rounded-lg px-3 py-1.5 text-[11.5px] font-medium ${tab === t.key ? 'bg-brand-50 text-brand-700' : 'text-slate-500 hover:bg-slate-50'}`}>
              {t.label}
            </button>
          ))}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {tab === 'overview' ? (
            <div className="space-y-4">
              <div className="flex items-center gap-2">
                <span className="text-[10.5px] text-slate-400">数据范围</span>
                <select
                  className="field !w-auto !py-1.5 !text-[11px]"
                  value={campusId}
                  onChange={(e) => setCampusId(e.target.value)}
                >
                  <option value="">全机构</option>
                  {(data.campuses?.items ?? data.campuses ?? []).map((c: any) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
                {campusId ? <span className="pill bg-brand-50 text-[10px] text-brand-600">已按校区下钻</span> : null}
              </div>
              <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-3">
                {cards.map(([label, value, hint]) => (
                  <div key={label} className="rounded-2xl border border-slate-100 bg-gradient-to-br from-white to-slate-50 p-3">
                    <div className="text-[10.5px] text-slate-400">{label}</div>
                    <div className="mt-1 text-[20px] font-semibold tracking-tight text-slate-800">{value}</div>
                    <div className="mt-0.5 text-[10px] text-slate-400">{hint}</div>
                  </div>
                ))}
              </div>

              <Section title="经营预警" hint="每日主动推送可行动清单">
                <div className="grid gap-2 sm:grid-cols-2">
                  {(overview?.alerts ?? []).map((a: any) => (
                    <div key={a.kind} className={`flex items-center gap-2 rounded-xl border px-3 py-2 ${a.count ? 'border-amber-100 bg-amber-50/60' : 'border-slate-100 bg-slate-50/60'}`}>
                      <span className="text-[12px] font-semibold text-slate-700">{a.title}</span>
                      <span className="ml-auto text-[16px] font-semibold text-amber-600">{a.count}</span>
                    </div>
                  ))}
                </div>
              </Section>

              <div className="grid gap-3 lg:grid-cols-2">
                <Section title="转化漏斗" hint="线索 → 试听 → 到访 → 签约">
                  <div className="space-y-2">
                    {(overview?.funnel ?? []).map((f: any, i: number) => (
                      <div key={f.stage}>
                        <div className="mb-1 flex justify-between text-[11px] text-slate-500"><span>{f.stage}</span><span>{f.count}</span></div>
                        <div className="h-2 rounded-full bg-slate-100">
                          <div className="h-2 rounded-full bg-gradient-to-r from-brand-500 to-sky-400" style={{ width: `${Math.max(4, (f.count / Math.max(1, overview.funnel[0].count)) * 100)}%`, opacity: 1 - i * 0.15 }} />
                        </div>
                      </div>
                    ))}
                  </div>
                </Section>
                <Section title="渠道归因" hint="哪个渠道带来的签约最多">
                  <Table cols={['渠道', '线索', '成交']} rows={(overview?.channels ?? []).map((c: any) => [c.channel, c.leads, c.converted])} />
                </Section>
              </div>

              <Section title="校区横向对比" hint="同一指标并列">
                <Table
                  cols={['校区', '学员', '线索', '营收', '出勤率']}
                  rows={(overview?.campuses ?? []).map((c: any) => [c.name, c.students, c.leads, money(c.revenue), `${c.attendanceRate}%`])}
                />
              </Section>

              <div className="grid gap-3 lg:grid-cols-2">
                <Section title="顾问业绩" hint="线索数 / 成交 / 收款">
                  <Table cols={['顾问', '线索', '成交', '收款']} rows={(overview?.consultants ?? []).map((c: any) => [c.name, c.leads, c.converted, money(c.revenue)])} />
                </Section>
                <Section title="班级盈利" hint="收入 - 课酬成本">
                  <Table cols={['班级', '营收', '毛利', '毛利率']} rows={(data.profitability?.items ?? []).slice(0, 6).map((c: any) => [c.name, money(c.revenue), money(c.profit), `${c.margin}%`])} />
                </Section>
              </div>

              <Section title="课酬月表" hint="按课次与规则生成">
                <div className="mb-2 flex gap-2">
                  <button type="button" className="btn-ghost !py-1.5 !text-[11px]" onClick={() => act(() => api.opsPost('payroll/generate', { rate: 160 }), '课酬已生成')}>生成本月课酬</button>
                </div>
                <Table cols={['老师', '课时', '金额', '状态']} rows={(data.payroll?.items ?? []).map((p: any) => [p.teacher_name, p.lessons, money(p.amount), p.status === 'confirmed' ? '已确认' : '草稿'])} />
              </Section>

              <Section title="跨校区排课调度" hint="当天各校区资源占用 + 跨校区调课">
                <div className="mb-2 flex flex-wrap items-center gap-2">
                  <input type="date" className="field !w-auto !py-1.5 !text-[11px]" value={form.resourceDate ?? ''} onChange={(e) => setForm({ ...form, resourceDate: e.target.value })} />
                  <button type="button" className="btn-ghost !py-1.5 !text-[11px]" onClick={() => act(async () => {
                    const date = form.resourceDate || new Date().toISOString().slice(0, 10);
                    const res = await api.opsGet('campus-resources', { date });
                    setData((d) => ({ ...d, resources: res }));
                  }, '校区资源已刷新')}>查询资源占用</button>
                  <span className="text-[10.5px] text-slate-400">跨校区任课老师：{(data.resources?.crossCampusTeachers ?? []).map((t: any) => `${t.name}(${t.campuses.join('/')})`).join('、') || '无'}</span>
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  {(data.resources?.campuses ?? []).map((c: any) => (
                    <div key={c.id} className="rounded-xl border border-slate-100 bg-slate-50/50 px-3 py-2">
                      <div className="flex items-center gap-2 text-[11.5px] text-slate-700">
                        <b>{c.name}</b>
                        <span className="ml-auto text-[10px] text-slate-400">{c.scheduleCount} 节 · {c.teacherCount} 位老师</span>
                      </div>
                      <div className="mt-1 space-y-0.5">
                        {c.schedules.slice(0, 4).map((s: any) => (
                          <div key={s.id} className="flex gap-2 text-[10.5px] text-slate-500">
                            <span>{new Date(s.startAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}</span>
                            <span>{s.className}</span>
                            <span className="ml-auto">{s.teacherName}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
                <div className="mt-3 grid gap-2 sm:grid-cols-4">
                  <select className="field !py-1.5 !text-[11px]" value={form.transferSchedule ?? ''} onChange={(e) => setForm({ ...form, transferSchedule: e.target.value })}>
                    <option value="">选择课次</option>
                    {(data.schedules?.rows ?? []).map((s: any) => (
                      <option key={s.id} value={s.id}>{s.className} · {fmtDate(s.startAt)}</option>
                    ))}
                  </select>
                  <select className="field !py-1.5 !text-[11px]" value={form.transferCampus ?? ''} onChange={(e) => setForm({ ...form, transferCampus: e.target.value })}>
                    <option value="">目标校区</option>
                    {(data.campuses?.items ?? []).map((c: any) => (
                      <option key={c.id} value={c.id}>{c.name}</option>
                    ))}
                  </select>
                  <input className="field !py-1.5 !text-[11px]" placeholder="教室（可选）" value={form.transferRoom ?? ''} onChange={(e) => setForm({ ...form, transferRoom: e.target.value })} />
                  <button type="button" className="btn-primary !py-2 !text-[11px]" onClick={() => act(() => api.opsPost(`schedules/${form.transferSchedule}/transfer-campus`, {
                    campusId: form.transferCampus,
                    room: form.transferRoom || undefined,
                    reason: '面板跨校区调课',
                  }), '已跨校区调课并通知家长')}>跨校区调课</button>
                </div>
              </Section>

              <Section title="集团统一价与校区微调" hint="基准价 + 校区差异化">
                <Table
                  cols={['收费方案', '集团基准价', '校区价']}
                  rows={(data.pricing?.plans ?? []).map((p: any) => [
                    p.name,
                    money(p.price),
                    p.campusPrices.length ? p.campusPrices.map((c: any) => `${c.campusName} ${money(c.price)}`).join(' / ') : '未设置',
                  ])}
                />
                <div className="mt-2 grid gap-2 sm:grid-cols-4">
                  <select className="field !py-1.5 !text-[11px]" value={form.pricePlan ?? ''} onChange={(e) => setForm({ ...form, pricePlan: e.target.value })}>
                    <option value="">选择方案</option>
                    {(data.pricing?.plans ?? []).map((p: any) => (
                      <option key={p.id} value={p.id}>{p.name}</option>
                    ))}
                  </select>
                  <select className="field !py-1.5 !text-[11px]" value={form.priceCampus ?? ''} onChange={(e) => setForm({ ...form, priceCampus: e.target.value })}>
                    <option value="">校区</option>
                    {(data.pricing?.campuses ?? []).map((c: any) => (
                      <option key={c.id} value={c.id}>{c.name}</option>
                    ))}
                  </select>
                  <input className="field !py-1.5 !text-[11px]" placeholder="校区价" value={form.priceValue ?? ''} onChange={(e) => setForm({ ...form, priceValue: e.target.value })} />
                  <button type="button" className="btn-primary !py-2 !text-[11px]" onClick={() => act(() => api.opsPost(`plans/${form.pricePlan}/campus-pricing`, {
                    campusId: form.priceCampus,
                    price: Number(form.priceValue || 0),
                    note: '集团下发校区微调',
                  }), '校区价已保存')}>保存校区价</button>
                </div>
              </Section>
            </div>
          ) : null}

          {tab === 'growth' ? (
            <div className="space-y-4">
              <Section title="招生活动" hint="独立落地页 + 二维码 + 自动建线索">
                <div className="mb-3 grid gap-2 sm:grid-cols-4">
                  <input className="field" placeholder="活动名称" value={form.campaignName ?? ''} onChange={(e) => setForm({ ...form, campaignName: e.target.value })} />
                  <select className="field" value={form.templateKey ?? 'trial_class'} onChange={(e) => setForm({ ...form, templateKey: e.target.value })}>
                    <option value="trial_class">试听课</option>
                    <option value="group_buy">拼团</option>
                    <option value="limited_discount">限时折扣</option>
                    <option value="referral">老带新</option>
                  </select>
                  <input className="field" placeholder="名额" value={form.quota ?? '30'} onChange={(e) => setForm({ ...form, quota: e.target.value })} />
                  <button type="button" className="btn-primary !py-2 !text-[12px]" onClick={() => act(() => api.opsPost('campaigns', { name: form.campaignName || '春季招生活动', templateKey: form.templateKey || 'trial_class', quota: Number(form.quota || 30) }), '招生活动已创建')}>创建活动</button>
                </div>
                <div className="space-y-2">
                  {(data.campaigns?.items ?? []).map((c: any) => (
                    <div key={c.id} className="rounded-xl border border-slate-100 bg-slate-50/50 px-3 py-2.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[12.5px] font-semibold text-slate-700">{c.name}</span>
                        <span className="pill bg-white text-[10px] text-slate-500">{c.campaign_type}</span>
                        <span className="pill bg-emerald-50 text-[10px] text-emerald-600">{c.joined}/{c.quota}</span>
                        <span className="text-[10.5px] text-slate-400">线索 {c.lead_count} · 成交 {c.converted_count}</span>
                        <a className="ml-auto text-[10.5px] text-brand-600" href={c.landingUrl} target="_blank" rel="noreferrer">落地页</a>
                        <a className="text-[10.5px] text-brand-600" href={c.qrUrl} target="_blank" rel="noreferrer">二维码</a>
                      </div>
                    </div>
                  ))}
                </div>
              </Section>

              <Section title="转介绍" hint="推荐码、归因与奖励结算">
                <div className="mb-2 flex gap-2">
                  <button type="button" className="btn-ghost !py-1.5 !text-[11px]" onClick={() => act(() => api.opsPost('referrals/settle', {}), '奖励已结算')}>结算全部待发奖励</button>
                  <span className="text-[10.5px] text-slate-400">注册 {overview?.growth?.referralRegistered ?? 0} 人 · 待发 {money(overview?.growth?.rewardAmount)}</span>
                </div>
                <Table cols={['推荐人', '被推荐人', '状态', '奖励', '奖励状态']} rows={(data.referrals?.items ?? []).map((r: any) => [r.referrer_name, r.invitee_name ?? '—', r.status, money(r.reward_amount), r.reward_status])} />
              </Section>

              <Section title="线索渠道同步" hint="抖音/公众号等外部渠道自动入库">
                <p className="text-[11px] leading-relaxed text-slate-500">
                  接口：<code>POST /api/public/channel/leads</code>，请求头 <code>x-channel-token: demo-channel-token</code>。同一手机号重复推送会归并为原线索并返回 <code>duplicate:true</code>。
                </p>
              </Section>

              <Section title="外呼与通话记录" hint="聊天说「给李朵朵家长打电话」即可留痕">
                <Table
                  cols={['线索/学员', '号码', '结果', '时长', '坐席', '时间']}
                  rows={(data.calls?.items ?? []).slice(0, 12).map((c: any) => [
                    c.student_name ?? '—',
                    c.phone ?? '—',
                    c.result ?? '—',
                    `${c.duration_sec ?? 0} 秒`,
                    c.user_name ?? '—',
                    fmtDate(c.created_at),
                  ])}
                />
              </Section>
            </div>
          ) : null}

          {tab === 'finance' ? (
            <div className="space-y-4">
              <Section title="收费方案 / 报名订单" hint="课时包与按期两种报价、折扣留痕">
                <Table cols={['方案', '课程', '模式', '价格', '课时/月']} rows={(data.plans?.items ?? []).map((p: any) => [p.name, p.course_name ?? '—', p.mode, money(p.price), p.mode === 'period' ? `${p.months} 月` : `${p.lessons} 课时`])} />
                <div className="mt-3">
                  <div className="mb-1 text-[10.5px] text-slate-400">收费项目（可用聊天「新增收费项目」维护）</div>
                  <Table cols={['项目', '分类', '金额', '课时', '状态']} rows={(data.chargeItems?.items ?? []).map((c: any) => [c.name, c.category ?? '—', money(c.amount), c.lessons, c.status])} />
                </div>
                <div className="mt-3 grid gap-2 sm:grid-cols-5">
                  <input className="field" placeholder="学员姓名" value={form.orderStudent ?? ''} onChange={(e) => setForm({ ...form, orderStudent: e.target.value })} />
                  <input className="field" placeholder="订单标题" value={form.orderTitle ?? ''} onChange={(e) => setForm({ ...form, orderTitle: e.target.value })} />
                  <input className="field" placeholder="金额" value={form.orderAmount ?? ''} onChange={(e) => setForm({ ...form, orderAmount: e.target.value })} />
                  <input className="field" placeholder="优惠金额" value={form.orderDiscount ?? ''} onChange={(e) => setForm({ ...form, orderDiscount: e.target.value })} />
                  <button
                    type="button"
                    className="btn-primary !py-2 !text-[11px]"
                    onClick={() => {
                      const s = (data.overview?.lowLessons ?? []).length;
                      void s;
                      const student = (data.risk?.items ?? []).find((x: any) => x.name === form.orderStudent);
                      if (!student) return notify('error', '请先在学员列表中找到该学员（可先搜索）');
                      void act(() => api.opsPost('orders', { studentId: student.id, title: form.orderTitle || '报名订单', amount: Number(form.orderAmount || 0), discountAmount: Number(form.orderDiscount || 0) }), '订单已创建');
                    }}
                  >创建订单</button>
                </div>
                <Table cols={['订单', '学员', '原价', '优惠', '应收', '状态']} rows={(data.orders?.items ?? []).map((o: any) => [o.title, o.student_name, money(o.amount), money(o.discount_amount), money(o.final_amount), o.status])} />
              </Section>

              <Section title="退费审批" hint="申请 → 审批 → 退款三步留痕">
                <Table
                  cols={['学员', '金额', '原因', '状态', '操作']}
                  rows={(data.refunds?.items ?? []).map((r: any) => [
                    r.student_name,
                    money(r.amount),
                    r.reason ?? '—',
                    r.status,
                    r.status === 'pending' ? (
                      <button key="a" type="button" className="text-[10.5px] text-emerald-600" onClick={() => act(() => api.opsPost(`refunds/${r.id}/approve`), '退费已审批')}>通过</button>
                    ) : '—',
                  ])}
                />
              </Section>

              <Section title="预存金 / 电子钱包" hint="充值写收款流水，可用于抵扣账单；在线支付通道未配置">
                <Table
                  cols={['学员', '校区', '余额', '流水', '操作']}
                  rows={(data.wallets?.items ?? []).slice(0, 12).map((w: any) => [
                    w.student_name,
                    w.campus_name ?? '—',
                    money(w.balance),
                    w.txn_count,
                    canFinance ? (
                      <button
                        key="t"
                        type="button"
                        className="text-[10.5px] text-brand-600"
                        onClick={() => {
                          const amount = Number(window.prompt('充值金额（元）', '1000'));
                          if (!Number.isFinite(amount) || amount <= 0) return notify('error', '请输入有效金额');
                          void act(() => api.opsPost(`wallets/${w.student_id}/topup`, { amount, method: 'other', note: '预存金充值' }), '充值已入账');
                        }}
                      >充值</button>
                    ) : '—',
                  ])}
                />
                <p className="mt-2 text-[10.5px] text-slate-400">{data.wallets?.boundary ?? '预存金记账在本地账本'}</p>
              </Section>

              <Section title="优惠券中心" hint="自建营销券，机构端核销抵扣账单">
                <div className="mb-2 flex flex-wrap gap-2">
                  <button
                    type="button"
                    className="btn-ghost !py-1.5 !text-[11px]"
                    disabled={!canFinance}
                    onClick={() => {
                      const name = window.prompt('券名称', '满 1000 减 300');
                      if (!name) return;
                      const value = Number(window.prompt('抵扣金额（元）', '300'));
                      if (!Number.isFinite(value) || value <= 0) return notify('error', '请输入有效金额');
                      const minAmount = Number(window.prompt('使用门槛（元，0 为无门槛）', '1000')) || 0;
                      void act(() => api.opsPost('coupons', { name, kind: 'amount', value, minAmount, total: 100 }), '优惠券已创建');
                    }}
                  >新建满减券</button>
                </div>
                <Table
                  cols={['名称', '编码', '类型', '额度', '门槛', '未用/已用', '状态']}
                  rows={(data.coupons?.items ?? []).map((c: any) => [
                    c.name,
                    c.code,
                    c.kind === 'amount' ? '满减' : '折扣',
                    c.kind === 'amount' ? money(c.value) : `${c.value}%`,
                    money(c.min_amount),
                    `${c.unused}/${c.used_count}`,
                    c.status,
                  ])}
                />
                <p className="mt-2 text-[10.5px] text-slate-400">{data.coupons?.boundary ?? '仅支持本地核销'}</p>
              </Section>

              <Section title="收据 / 发票" hint="收款后可开具">
                <Table cols={['编号', '学员', '类型', '金额', '状态']} rows={(data.receipts?.items ?? []).map((r: any) => [r.no, r.student_name, r.rtype, money(r.amount), r.status])} />
              </Section>

              {canFinance ? (
                <Section title="快捷登记" hint="所有写操作写审计">
                  <div className="flex flex-wrap gap-2">
                    <button type="button" className="btn-ghost !py-1.5 !text-[11px]" onClick={() => act(() => api.opsPost('payroll/generate', { rate: 160 }), '课酬已生成')}>生成课酬</button>
                    <button type="button" className="btn-ghost !py-1.5 !text-[11px]" onClick={() => act(() => api.opsPost('referrals/settle', {}), '奖励已结算')}>结算推荐奖励</button>
                  </div>
                </Section>
              ) : null}
            </div>
          ) : null}

          {tab === 'academic' ? (
            <div className="space-y-4">
              <Section title="作业" hint="布置 → 家长提交 → 老师批改">
                <div className="mb-3 grid gap-2 sm:grid-cols-4">
                  <input className="field" placeholder="班级名称" value={form.hwClass ?? ''} onChange={(e) => setForm({ ...form, hwClass: e.target.value })} />
                  <input className="field" placeholder="作业标题" value={form.hwTitle ?? ''} onChange={(e) => setForm({ ...form, hwTitle: e.target.value })} />
                  <input className="field" placeholder="作业内容" value={form.hwContent ?? ''} onChange={(e) => setForm({ ...form, hwContent: e.target.value })} />
                  <button
                    type="button"
                    className="btn-primary !py-2 !text-[11px]"
                    disabled={!canAcademic}
                    onClick={() => {
                      const cls = (data.campaigns?.items ?? []).length; void cls;
                      const klass = (data.overview?.campuses ?? []).length; void klass;
                      const found = (data.risk?.items ?? []).find((x: any) => x.class_name === form.hwClass);
                      if (!found) return notify('error', '未找到该班级（请先在聊天里确认班级）');
                      void act(() => api.opsPost('homework', { classGroupId: found.id, title: form.hwTitle || '课后作业', content: form.hwContent || '完成课后练习' }), '作业已布置');
                    }}
                  >布置作业</button>
                </div>
                <Table cols={['作业', '班级', '提交', '批改', '状态']} rows={(data.homework?.items ?? []).map((h: any) => [h.title, h.class_name, `${h.submitted}/${h.student_count}`, h.graded, h.status])} />
                <div className="mt-3">
                  <div className="mb-1 text-[10.5px] text-slate-400">提交记录</div>
                  <Table cols={['学员', '作业', '状态', '得分', '评语', '操作']} rows={(data.homework?.submissions ?? []).slice(0, 8).map((s: any) => [
                    s.student_name,
                    s.homework_id.slice(-4),
                    s.status,
                    s.score ?? '—',
                    s.feedback ?? '—',
                    s.status !== 'graded' ? (
                      <button
                        key="g"
                        type="button"
                        className="text-[10.5px] text-brand-600"
                        disabled={!canAcademic}
                        onClick={() => {
                          const score = Number(window.prompt('得分（0-100）', '90'));
                          if (!Number.isFinite(score) || score < 0 || score > 100) return notify('error', '请输入 0-100 的分数');
                          const feedback = window.prompt('评语', '完成认真，继续保持');
                          if (feedback === null) return;
                          void act(() => api.opsPost(`homework/${s.homework_id}/grade`, { studentId: s.student_id, score, feedback }), '批改已回写，家长端可见');
                        }}
                      >批改</button>
                    ) : '已批改',
                  ])} />
                </div>
              </Section>

              <Section title="补课排期" hint="独立排期，自动校验常规课次与同学员补课冲突">
                <Table
                  cols={['学员', '班级', '状态', '时间', '老师', '操作']}
                  rows={(data.makeupBoard?.items ?? []).map((m: any) => [
                    m.student_name,
                    m.class_name ?? '—',
                    m.status === 'scheduled' ? '已排期' : '待排期',
                    m.scheduled_at ? fmtDate(m.scheduled_at) : '—',
                    m.teacher_name ?? '—',
                    m.status !== 'scheduled' ? (
                      <button
                        key="s"
                        type="button"
                        className="text-[10.5px] text-brand-600"
                        disabled={!canAcademic}
                        onClick={() => {
                          const when = window.prompt('补课时间（如 2026-12-20 18:00）', '');
                          if (!when) return;
                          const parsed = new Date(when.replace(' ', 'T') + ':00+08:00');
                          if (Number.isNaN(parsed.getTime())) return notify('error', '时间格式不正确');
                          const room = window.prompt('教室（可选）', 'A101') ?? undefined;
                          void act(() => api.opsPost(`makeup/${m.id}/schedule`, { scheduledAt: parsed.toISOString(), room }), '补课已排期');
                        }}
                      >排期</button>
                    ) : '—',
                  ])}
                />
              </Section>

              <Section title="教材库存" hint="入库/采购成本计入当月机构毛利">
                <Table
                  cols={['教材', 'SKU', '库存', '成本', '售价', '操作']}
                  rows={(data.textbooks?.items ?? []).map((t: any) => [
                    t.name,
                    t.sku,
                    t.stock,
                    money(t.unit_cost),
                    money(t.price),
                    canFinance ? (
                      <button
                        key="p"
                        type="button"
                        className="text-[10.5px] text-brand-600"
                        onClick={() => {
                          const qty = Number(window.prompt('采购数量', '20'));
                          if (!Number.isFinite(qty) || qty <= 0) return notify('error', '请输入有效数量');
                          const unitCost = Number(window.prompt('采购单价（元）', String(t.unit_cost || 10)));
                          if (!Number.isFinite(unitCost) || unitCost < 0) return notify('error', '请输入有效单价');
                          void act(() => api.opsPost(`textbooks/${t.id}/purchase`, { qty, unitCost, supplier: '线下采购' }), '采购已入库并计入毛利');
                        }}
                      >采购</button>
                    ) : '—',
                  ])}
                />
                <p className="mt-2 text-[10.5px] text-slate-400">{data.textbooks?.boundary ?? '教材库存为本地台账'}</p>
              </Section>

              <Section title="商城订单 / 选座" hint="下单 → sandbox 支付 → 核销；座位冲突拦截">
                <Table
                  cols={['学员', '商品', '场次', '座位', '金额', '状态', '操作']}
                  rows={(data.shopOrders?.items ?? []).slice(0, 10).map((o: any) => [
                    o.student_name,
                    o.item_name,
                    o.session_title ?? '—',
                    o.seat_no ?? '—',
                    money(o.amount),
                    o.status,
                    o.status === 'pending' && canFinance ? (
                      <button key="pay" type="button" className="text-[10.5px] text-brand-600" onClick={() => act(() => api.opsPost(`shop/orders/${o.id}/pay`, {}), '已标记支付（sandbox）')}>支付</button>
                    ) : o.status === 'paid' && canFinance ? (
                      <button key="v" type="button" className="text-[10.5px] text-emerald-600" onClick={() => act(() => api.opsPost(`shop/orders/${o.id}/verify`, {}), '订单已核销')}>核销</button>
                    ) : '—',
                  ])}
                />
              </Section>

              <Section title="合同管理" hint="创建草稿 → 机构/家长签署；线上签名留痕，CA 签章为外部依赖">
                <div className="mb-3 grid gap-2 sm:grid-cols-5">
                  <select className="field !py-1.5 !text-[11px]" value={form.ctStudent ?? ''} onChange={(e) => setForm({ ...form, ctStudent: e.target.value })}>
                    <option value="">选择学员</option>
                    {(data.students?.items ?? []).map((s: any) => (
                      <option key={s.id} value={s.id}>{s.name}</option>
                    ))}
                  </select>
                  <input className="field !py-1.5 !text-[11px]" placeholder="合同标题" value={form.ctTitle ?? ''} onChange={(e) => setForm({ ...form, ctTitle: e.target.value })} />
                  <input className="field !py-1.5 !text-[11px]" placeholder="金额" value={form.ctAmount ?? ''} onChange={(e) => setForm({ ...form, ctAmount: e.target.value })} />
                  <input className="field !py-1.5 !text-[11px]" placeholder="课时数" value={form.ctLessons ?? ''} onChange={(e) => setForm({ ...form, ctLessons: e.target.value })} />
                  <button
                    type="button"
                    className="btn-primary !py-2 !text-[11px]"
                    disabled={!form.ctStudent}
                    onClick={() => act(() => api.opsPost('contracts', {
                      studentId: form.ctStudent,
                      title: form.ctTitle || undefined,
                      totalAmount: Number(form.ctAmount || 0),
                      totalLessons: Number(form.ctLessons || 0),
                    }), '合同草稿已创建')}
                  >创建合同</button>
                </div>
                <Table
                  cols={['学员', '合同', '金额/课时', '状态', '签署', '操作']}
                  rows={(data.contracts?.items ?? []).slice(0, 10).map((c: any) => [
                    c.studentName,
                    c.title,
                    `${money(c.totalAmount)} / ${c.totalLessons}`,
                    c.status,
                    c.signedBy ?? '—',
                    c.status === 'draft' ? (
                      <button key="s" type="button" className="text-[10.5px] text-brand-600"
                        onClick={() => act(() => api.opsPost(`contracts/${c.id}/sign`, {}), '合同已签署')}
                      >机构签署</button>
                    ) : '—',
                  ])}
                />

                <div className="mt-3">
                  <div className="mb-1 text-[10.5px] text-slate-400">两级审批</div>
                  <Table
                    cols={['类型', '状态', '金额/说明', '操作']}
                    rows={(data.approvals?.items ?? []).filter((a: any) => ['pending_campus', 'pending_group'].includes(a.status)).slice(0, 8).map((a: any) => [
                      a.rtype,
                      a.status === 'pending_campus' ? '待校区审批' : '待集团终审',
                      a.payload?.amount ? money(a.payload.amount) : (a.payload?.toClassGroupId ? '转班' : '—'),
                      <span key="ops" className="flex gap-2">
                        <button type="button" className="text-[10.5px] text-emerald-600"
                          onClick={() => act(() => api.opsPost(`approvals/${a.id}/decide`, { approve: true }), a.status === 'pending_campus' ? '一级审批通过，已提交集团' : '集团终审通过，已生效')}
                        >通过</button>
                        <button type="button" className="text-[10.5px] text-rose-500"
                          onClick={() => act(() => api.opsPost(`approvals/${a.id}/decide`, { approve: false }), '已驳回')}
                        >驳回</button>
                      </span>,
                    ])}
                  />
                </div>
              </Section>

              <Section title="教案库" hint="按课程沉淀、可检索复用">
                <Table cols={['教案', '课程', '作者', '标签']} rows={(data.lessonPlans?.items ?? []).map((p: any) => [p.title, p.course_name ?? '—', p.author_name ?? '—', (p.tags ?? []).join('、')])} />
              </Section>

              <Section title="学情测评" hint="测评结果生成薄弱点报告">
                <Table cols={['学员', '测评', '得分', '薄弱点']} rows={(data.assessments?.items ?? []).map((a: any) => [a.student_name, a.title, `${a.score}/${a.full_score}`, a.weak_points ?? '—'])} />
              </Section>

              <Section title="合同模板" hint="可用聊天「新增合同模板」维护版本">
                <Table cols={['模板', '版本', '状态', '摘要']} rows={(data.contractTemplates?.items ?? []).map((t: any) => [t.name, t.version, t.is_active ? '启用' : '停用', t.excerpt ?? '—'])} />
              </Section>

              <Section title="风险学员" hint="连续缺勤/需关注标签">
                <Table cols={['学员', '班级', '缺勤/请假', '标签']} rows={(data.risk?.items ?? []).map((s: any) => [s.name, s.class_name ?? '—', s.miss_count, (s.tags ?? []).join('、')])} />
              </Section>
            </div>
          ) : null}

          {tab === 'comms' ? (
            <div className="space-y-4">
              <Section title="家长消息" hint="家长主动发问，机构回复留痕">
                <Table
                  cols={['学员', '方向', '内容', '状态', '操作']}
                  rows={(data.messages?.items ?? []).slice(0, 10).map((m: any) => [
                    m.student_name,
                    m.direction === 'inbound' ? '家长' : '机构',
                    m.content.slice(0, 40),
                    m.status,
                    m.status === 'open' ? (
                      <button key="r" type="button" className="text-[10.5px] text-brand-600" onClick={() => {
                        const text = window.prompt('回复内容');
                        if (text) void act(() => api.opsPost(`messages/${m.id}/reply`, { content: text }), '已回复家长');
                      }}>回复</button>
                    ) : '—',
                  ])}
                />
              </Section>

              <Section title="请假审批" hint="批准后考勤标记请假并生成补课">
                <Table
                  cols={['学员', '原因', '状态', '操作']}
                  rows={(data.leaves?.items ?? []).map((l: any) => [
                    l.student_name,
                    l.reason ?? '—',
                    l.status,
                    l.status === 'pending' ? (
                      <button key="a" type="button" className="text-[10.5px] text-emerald-600" onClick={() => act(() => api.opsPost(`leaves/${l.id}/decide`, { approve: true }), '请假已批准')}>批准</button>
                    ) : '—',
                  ])}
                />
              </Section>

              <Section title="两级审批" hint="校区 → 集团">
                <Table
                  cols={['类型', '校区', '状态', '操作']}
                  rows={(data.approvals?.items ?? []).map((a: any) => [
                    a.rtype,
                    a.campus_name ?? '—',
                    a.status,
                    a.status !== 'approved' && a.status !== 'rejected' && canManage ? (
                      <button key="a" type="button" className="text-[10.5px] text-brand-600" onClick={() => act(() => api.opsPost(`approvals/${a.id}/decide`, { approve: true }), '审批已推进')}>通过</button>
                    ) : '—',
                  ])}
                />
              </Section>
            </div>
          ) : null}

          {tab === 'parity' ? (
            <ParityPanel auth={auth} notify={notify} />
          ) : null}

          {tab === 'platform' ? (
            <div className="space-y-4">
              {canManage ? (
                <>
                  <Section title="API Key" hint="开放 API 鉴权，可停用">
                    <div className="mb-2 flex gap-2">
                      <input className="field" placeholder="应用名称" value={form.keyName ?? ''} onChange={(e) => setForm({ ...form, keyName: e.target.value })} />
                      <button type="button" className="btn-primary !py-2 !text-[11px]" onClick={() => act(async () => {
                        const res = await api.adminPost('api-keys', { name: form.keyName || '第三方应用' });
                        window.prompt('请立即保存 API Key（只显示一次）', res.key);
                      }, 'API Key 已创建')}>创建 Key</button>
                    </div>
                    <Table
                      cols={['名称', '前缀', '范围', '状态', '操作']}
                      rows={(data.keys?.items ?? []).map((k: any) => [
                        k.name,
                        k.key_prefix,
                        (k.scopes ?? []).join(','),
                        k.status,
                        k.status === 'active' ? (
                          <button key="d" type="button" className="text-[10.5px] text-rose-600" onClick={() => act(() => api.adminPost(`api-keys/${k.id}/disable`), 'Key 已停用')}>停用</button>
                        ) : '—',
                      ])}
                    />
                    <p className="mt-2 text-[10.5px] text-slate-400">API Key 创建后仅显示一次，不会下发到前端；请调用方自行保管。文档 <a className="text-brand-600" href="/api/openapi.json" target="_blank" rel="noreferrer">/api/openapi.json</a></p>
                  </Section>

                  <Section title="Webhook 订阅" hint="事件订阅 + 失败重试 + 真实投递日志">
                    <Table
                      cols={['地址', '事件', '状态', '操作']}
                      rows={(data.hooks?.subscriptions ?? []).map((w: any) => [
                        w.url,
                        (w.events ?? []).join(','),
                        w.status,
                        <button key="t" type="button" className="text-[10.5px] text-brand-600" onClick={() => act(() => api.adminPost(`webhooks/${w.id}/test`), '测试投递已发送')}>发送测试</button>,
                      ])}
                    />
                    <div className="mt-2">
                      <Table
                        cols={['事件', '状态', '尝试', '错误', '操作']}
                        rows={(data.hooks?.deliveries ?? []).slice(0, 8).map((d: any) => [
                          d.event,
                          d.status,
                          d.attempts,
                          d.last_error ?? '—',
                          <button key="r" type="button" className="text-[10.5px] text-brand-600" onClick={() => act(() => api.adminPost(`webhooks/deliveries/${d.id}/retry`), '已重试投递')}>重试</button>,
                        ])}
                      />
                    </div>
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <button type="button" className="btn-ghost !py-1.5 !text-[11px]" onClick={() => act(() => api.adminPost('webhooks/retry-due'), '到期失败投递已重试')}>重试到期失败</button>
                      <span className="text-[10.5px] text-slate-400">内置回执：{(data.hooks?.echo ?? []).slice(0, 2).map((e: any) => e.event).join('、') || '暂无'}</span>
                    </div>
                  </Section>

                  <Section title="第三方集成" hint="ClassIn 沙箱 / 抖音渠道">
                    <Table
                      cols={['平台', '状态', '配置', '操作']}
                      rows={(data.integrations?.items ?? []).map((i: any) => [
                        i.provider,
                        i.status,
                        JSON.stringify(i.config).slice(0, 50),
                        <button key="s" type="button" className="text-[10.5px] text-brand-600" onClick={() => act(() => api.opsPost(`integrations/${i.provider}/sync`), `${i.provider} 同步载荷已生成`)}>同步</button>,
                      ])}
                    />
                    <p className="mt-1 text-[10px] text-slate-400">沙箱模式生成并留痕载荷，不伪称已调用真实第三方。</p>
                  </Section>

                  <Section title="企业微信自建应用" hint="配置后工作台免二次登录（演示可用 mock）">
                    <div className="grid gap-2 sm:grid-cols-4">
                      <input className="field" placeholder="CorpID" value={form.corpId ?? data.wecom?.config?.corp_id ?? ''} onChange={(e) => setForm({ ...form, corpId: e.target.value })} />
                      <input className="field" placeholder="AgentId" value={form.agentId ?? data.wecom?.config?.agent_id ?? ''} onChange={(e) => setForm({ ...form, agentId: e.target.value })} />
                      <input className="field" placeholder="Secret（可留空）" value={form.wecomSecret ?? ''} onChange={(e) => setForm({ ...form, wecomSecret: e.target.value })} />
                      <button type="button" className="btn-primary !py-2 !text-[11px]" onClick={() => act(() => api.adminPut('wecom', { corpId: form.corpId || 'ww_demo_corp', agentId: form.agentId || '1000002', secret: form.wecomSecret || undefined, status: 'enabled' }), '企微配置已保存')}>保存配置</button>
                    </div>
                    <div className="mt-2 flex flex-wrap gap-2">
                      <a className="btn-ghost !py-1.5 !text-[11px]" href="/api/wecom/callback?code=mock-admin&state=va" target="_blank" rel="noreferrer">模拟企微免登</a>
                      <span className="text-[10.5px] text-slate-400">真实环境需企业资质，配置 CorpID/Secret 后走 OAuth 换取 userid。</span>
                    </div>
                  </Section>

                  <Section title="开放平台文档 / 小程序 / 微信服务通知" hint="可配置或模拟，明确边界">
                    <div className="flex flex-wrap gap-2">
                      <a className="btn-ghost !py-1.5 !text-[11px]" href="/open/docs" target="_blank" rel="noreferrer">开放 API 文档</a>
                      <a className="btn-ghost !py-1.5 !text-[11px]" href="/open/sandbox" target="_blank" rel="noreferrer">沙箱</a>
                      <a className="btn-ghost !py-1.5 !text-[11px]" href="/mp" target="_blank" rel="noreferrer">小程序演示容器</a>
                    </div>
                    <p className="mt-2 text-[10.5px] leading-relaxed text-slate-500">
                      微信订阅消息与小程序发布需企业主体 AppID、模板审核与用户授权；未配置时所有通知以 <code>simulated</code> 日志记录，不伪装为已下发。配置入口在「设置 → 开放与微信」。
                    </p>
                  </Section>

                  <Section title="PWA / 离线点名" hint="断网点名，恢复网络自动补传">
                    <div className="flex flex-wrap gap-2">
                      <a className="btn-ghost !py-1.5 !text-[11px]" href="/offline" target="_blank" rel="noreferrer">打开离线点名</a>
                      <a className="btn-ghost !py-1.5 !text-[11px]" href="/manifest.webmanifest" target="_blank" rel="noreferrer">PWA Manifest</a>
                    </div>
                  </Section>

                  <Section title="数据迁移" hint="学员 + 课时余额批量导入，失败行标出">
                    <button type="button" className="btn-ghost !py-1.5 !text-[11px]" onClick={() => act(async () => {
                      const res = await api.opsPost('migrations/students', { rows: [{ name: '迁移测试学员', phone: '13900009999', totalLessons: 20, courseId: '00000000-0000-0000-0000-000000000601' }] });
                      window.alert(`成功 ${res.okCount} 行，失败 ${res.failedCount} 行`);
                    }, '迁移导入完成')}>导入 1 条演示数据</button>
                  </Section>
                </>
              ) : (
                <p className="text-[11.5px] text-slate-500">平台配置仅管理员可见。</p>
              )}
            </div>
          ) : null}
        </div>
      </aside>
    </>
  );
}

function Section({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section className="rounded-2xl border border-slate-100 bg-white p-3.5">
      <div className="mb-2 flex items-baseline gap-2">
        <h4 className="text-[12.5px] font-semibold text-slate-700">{title}</h4>
        {hint ? <span className="text-[10px] text-slate-400">{hint}</span> : null}
      </div>
      {children}
    </section>
  );
}

function Table({ cols, rows }: { cols: string[]; rows: any[][] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[420px] text-left text-[11px]">
        <thead>
          <tr className="text-slate-400">
            {cols.map((c) => <th key={c} className="whitespace-nowrap py-1.5 pr-3 font-medium">{c}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.length ? rows.map((r, i) => (
            <tr key={i} className="border-t border-slate-50 text-slate-600">
              {r.map((v, j) => <td key={j} className="max-w-[220px] truncate py-1.5 pr-3">{v as any}</td>)}
            </tr>
          )) : (
            <tr><td colSpan={cols.length} className="py-4 text-center text-slate-300">暂无数据</td></tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
