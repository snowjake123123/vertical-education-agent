import { useCallback, useEffect, useState } from 'react';
import { api, type AuthInfo } from '../api';
import Icon from './Icon';

type Props = {
  auth: AuthInfo;
  notify: (type: 'ok' | 'error', text: string) => void;
};

const money = (v: unknown) => `¥${Number(v ?? 0).toLocaleString('zh-CN')}`;
const fmt = (v: unknown) => (v ? new Date(String(v)).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—');

export default function ParityPanel({ auth, notify }: Props) {
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<Record<string, any>>({});
  const [form, setForm] = useState<Record<string, string>>({});
  const [copyText, setCopyText] = useState('');
  const [growth, setGrowth] = useState<any>(null);

  const canManage = Boolean(auth.permissions?.includes('org:manage'));
  const canFinance = Boolean(auth.permissions?.includes('finance:create'));
  const canStudent = Boolean(auth.permissions?.includes('student:update'));

  const load = useCallback(async () => {
    setLoading(true);
    const calls: Record<string, () => Promise<any>> = {
      templates: () => api.opsGet('campaign-templates'),
      students: () => api.opsGet('students-lite', { limit: 100 }),
      classes: () => api.opsGet('classes-lite'),
      campaigns: () => api.opsGet('campaigns'),
      lessonPlans: () => api.opsGet('lesson-plans'),
      questions: () => api.opsGet('questions'),
      receipts: () => api.opsGet('receipts'),
      intents: () => api.opsGet('payment-intents'),
      orders: () => api.opsGet('orders'),
      payments: () => api.view('payments', { pageSize: 20 }),
      digestSub: () => api.opsGet('digest/subscription'),
      digestRuns: () => api.opsGet('digest/runs'),
      reportTemplates: () => api.opsGet('report-templates'),
    };
    if (canManage) {
      calls.wechat = () => api.adminGet('wechat');
      calls.paymentCfg = () => api.adminGet('payment');
    }
    const entries = await Promise.all(
      Object.entries(calls).map(async ([k, fn]) => {
        try {
          return [k, await fn()] as const;
        } catch {
          return [k, null] as const;
        }
      }),
    );
    setData(Object.fromEntries(entries));
    setLoading(false);
  }, [canManage]);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (fn: () => Promise<any>, okText: string) => {
    try {
      await fn();
      notify('ok', okText);
      await load();
    } catch (err) {
      notify('error', (err as Error).message || '操作失败');
    }
  };

  const students: any[] = data.students?.items ?? [];
  const classes: any[] = data.classes?.items ?? [];
  const templates: any[] = data.templates?.items ?? [];
  const selectedStudent = form.studentId ?? students[0]?.id ?? '';

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 rounded-xl border border-brand-100 bg-brand-50/60 px-3 py-2 text-[11px] text-brand-700">
        <Icon name="spark" className="h-4 w-4" />
        <span>对标补齐区：纯代码项已落到接口与页面；外部项保留真实配置入口，未配置时明确标注 sandbox / simulated。</span>
        <button type="button" className="ml-auto text-[10.5px] text-brand-600" onClick={() => void load()}>刷新</button>
        {loading ? <span className="h-3 w-3 animate-spin rounded-full border-2 border-brand-200 border-t-brand-600" /> : null}
      </div>

      <Section title="招生方案模板库" hint="选模板 → 3 分钟生成活动方案 + 可执行任务">
        <div className="mb-2 grid gap-2 sm:grid-cols-5">
          <select className="field !py-1.5 !text-[11px]" value={form.templateKey ?? templates[0]?.key ?? 'trial_class'} onChange={(e) => setForm({ ...form, templateKey: e.target.value })}>
            {templates.map((t) => <option key={t.key} value={t.key}>{t.name}</option>)}
          </select>
          <input className="field !py-1.5 !text-[11px]" placeholder="活动名称" value={form.campaignName ?? ''} onChange={(e) => setForm({ ...form, campaignName: e.target.value })} />
          <input className="field !py-1.5 !text-[11px]" placeholder="价格，0 为免费" value={form.campaignPrice ?? ''} onChange={(e) => setForm({ ...form, campaignPrice: e.target.value })} />
          <input className="field !py-1.5 !text-[11px]" placeholder="名额" value={form.campaignQuota ?? '30'} onChange={(e) => setForm({ ...form, campaignQuota: e.target.value })} />
          <button type="button" className="btn-primary !py-2 !text-[11px]" onClick={() => act(async () => {
            const res = await api.opsPost('campaigns/from-template', {
              templateKey: form.templateKey || templates[0]?.key || 'trial_class',
              name: form.campaignName || undefined,
              price: Number(form.campaignPrice || 0),
              quota: Number(form.campaignQuota || 30),
            });
            setData((d) => ({ ...d, createdCampaign: res }));
          }, '招生活动方案已生成')}>用模板生成</button>
        </div>
        {data.createdCampaign ? (
          <div className="mb-2 rounded-xl border border-emerald-100 bg-emerald-50/60 px-3 py-2 text-[11px] text-emerald-700">
            已生成：{data.createdCampaign.campaign.name} · 任务 {data.createdCampaign.tasks.length} 条
            <button type="button" className="ml-2 underline" onClick={() => void api.download(`/api/ops/campaigns/${data.createdCampaign.campaign.id}/poster.svg`, `campaign-${data.createdCampaign.campaign.slug}.svg`)}>下载活动海报</button>
            <a className="ml-2 underline" href={data.createdCampaign.campaign.landingUrl} target="_blank" rel="noreferrer">落地页</a>
            <a className="ml-2 underline" href={data.createdCampaign.campaign.qrUrl} target="_blank" rel="noreferrer">二维码</a>
          </div>
        ) : null}
        <div className="mb-2 grid gap-2 sm:grid-cols-2">
          {templates.map((t) => (
            <div key={t.key} className="rounded-xl border border-slate-100 bg-slate-50/60 px-3 py-2">
              <div className="flex items-center gap-2 text-[11.5px] font-semibold text-slate-700">
                {t.name}
                <span className="pill bg-white text-[9.5px] text-slate-500">{t.days} 天</span>
                <span className="ml-auto text-[9.5px] text-slate-400">{t.kpi}</span>
              </div>
              <div className="mt-1 text-[10.5px] text-slate-500">{t.headline}</div>
              <div className="mt-1 space-y-0.5">
                {t.steps.map((s: any) => (
                  <div key={s.order} className="text-[10px] text-slate-400">{s.order}. {s.title} · {s.owner}</div>
                ))}
              </div>
            </div>
          ))}
        </div>
        <Table cols={['活动', '类型', '名额', '线索', '操作']} rows={(data.campaigns?.items ?? []).slice(0, 6).map((c: any) => [
          c.name,
          c.campaign_type,
          `${c.joined}/${c.quota}`,
          c.lead_count,
          <button key="p" type="button" className="text-[10.5px] text-brand-600" onClick={() => void api.download(`/api/ops/campaigns/${c.id}/poster.svg`, `campaign-${c.slug}.svg`)}>海报</button>,
        ])} />
      </Section>

      <Section title="学员状态机 / 批量分班 / 转课差价" hint="状态留痕；退学后不再进入点名名单">
        <div className="mb-2 grid gap-2 sm:grid-cols-4">
          <select className="field !py-1.5 !text-[11px]" value={form.studentId ?? selectedStudent} onChange={(e) => setForm({ ...form, studentId: e.target.value })}>
            {students.map((s) => <option key={s.id} value={s.id}>{s.name} · {s.class_name ?? '未分班'} · {s.status}</option>)}
          </select>
          <button type="button" className="btn-ghost !py-1.5 !text-[11px]" disabled={!canStudent} onClick={() => act(() => api.opsPost(`students/${selectedStudent}/status`, { status: 'paused', reason: '面板标记休学' }), '已标记休学')}>标记休学</button>
          <button type="button" className="btn-ghost !py-1.5 !text-[11px]" disabled={!canStudent} onClick={() => act(() => api.opsPost(`students/${selectedStudent}/status`, { status: 'left', reason: '面板标记退学' }), '已标记退学')}>标记退学</button>
          <button type="button" className="btn-ghost !py-1.5 !text-[11px]" disabled={!canStudent} onClick={() => act(() => api.opsPost(`students/${selectedStudent}/status`, { status: 'active', reason: '面板恢复在读' }), '已恢复在读')}>恢复在读</button>
        </div>
        <div className="mb-2 grid gap-2 sm:grid-cols-4">
          <select className="field !py-1.5 !text-[11px]" value={form.targetClass ?? classes[0]?.id ?? ''} onChange={(e) => setForm({ ...form, targetClass: e.target.value })}>
            {classes.map((c) => <option key={c.id} value={c.id}>{c.name}（{c.enrolled_count}/{c.capacity}）</option>)}
          </select>
          <button type="button" className="btn-ghost !py-1.5 !text-[11px]" disabled={!canStudent} onClick={() => act(() => api.opsPost('students/batch-class', { studentIds: [selectedStudent], classGroupId: form.targetClass || classes[0]?.id }), '已完成批量分班')}>批量分班</button>
          <input className="field !py-1.5 !text-[11px]" placeholder="转课补差价（元）" value={form.priceDiff ?? ''} onChange={(e) => setForm({ ...form, priceDiff: e.target.value })} />
          <button type="button" className="btn-primary !py-2 !text-[11px]" disabled={!canStudent} onClick={() => act(() => api.opsPost(`students/${selectedStudent}/transfer`, {
            toClassGroupId: form.targetClass || classes[0]?.id,
            priceDiff: Number(form.priceDiff || 0),
            reason: '面板转课',
          }), '已转课并生成差价账单')}>转课</button>
        </div>
        <Table cols={['学员', '班级', '状态', '手机号']} rows={students.slice(0, 8).map((s: any) => [s.name, s.class_name ?? '未分班', s.status, s.parent_phone ?? '—'])} />
      </Section>

      <Section title="教案库与题库组卷" hint="老师可检索引用历史教案；按知识点 2 分钟出卷">
        <div className="mb-2 grid gap-2 sm:grid-cols-4">
          <input className="field !py-1.5 !text-[11px]" placeholder="教案标题" value={form.planTitle ?? ''} onChange={(e) => setForm({ ...form, planTitle: e.target.value })} />
          <input className="field !py-1.5 !text-[11px]" placeholder="教案内容" value={form.planContent ?? ''} onChange={(e) => setForm({ ...form, planContent: e.target.value })} />
          <input className="field !py-1.5 !text-[11px]" placeholder="标签，用、分隔" value={form.planTags ?? ''} onChange={(e) => setForm({ ...form, planTags: e.target.value })} />
          <button type="button" className="btn-primary !py-2 !text-[11px]" onClick={() => act(() => api.opsPost('lesson-plans', {
            title: form.planTitle || '课堂教案',
            content: form.planContent || '教学目标、重难点与课堂流程',
            tags: (form.planTags || '通用').split(/[、,，]/).filter(Boolean),
          }), '教案已归档')}>新建教案</button>
        </div>
        <Table cols={['教案', '课程', '作者', '操作']} rows={(data.lessonPlans?.items ?? []).slice(0, 5).map((p: any) => [
          p.title,
          p.course_name ?? '—',
          p.author_name ?? '—',
          <button key="c" type="button" className="text-[10.5px] text-brand-600" onClick={() => act(() => api.opsPost(`lesson-plans/${p.id}/cite`), '已引用该教案')}>引用</button>,
        ])} />

        <div className="mt-3 mb-2 grid gap-2 sm:grid-cols-5">
          <input className="field !py-1.5 !text-[11px]" placeholder="知识点" value={form.qPoint ?? ''} onChange={(e) => setForm({ ...form, qPoint: e.target.value })} />
          <input className="field !py-1.5 !text-[11px]" placeholder="题干" value={form.qContent ?? ''} onChange={(e) => setForm({ ...form, qContent: e.target.value })} />
          <input className="field !py-1.5 !text-[11px]" placeholder="答案" value={form.qAnswer ?? ''} onChange={(e) => setForm({ ...form, qAnswer: e.target.value })} />
          <input className="field !py-1.5 !text-[11px]" placeholder="难度 1-5" value={form.qDiff ?? '2'} onChange={(e) => setForm({ ...form, qDiff: e.target.value })} />
          <button type="button" className="btn-ghost !py-2 !text-[11px]" onClick={() => act(() => api.opsPost('questions', {
            knowledgePoint: form.qPoint || '通用',
            qtype: 'solve',
            content: form.qContent || '示例题干',
            answer: form.qAnswer || '略',
            difficulty: Number(form.qDiff || 2),
          }), '题目已入库')}>入库</button>
        </div>
        <div className="mb-2 grid gap-2 sm:grid-cols-3">
          <input className="field !py-1.5 !text-[11px]" placeholder="组卷知识点，用、分隔" value={form.examPoints ?? ''} onChange={(e) => setForm({ ...form, examPoints: e.target.value })} />
          <input className="field !py-1.5 !text-[11px]" placeholder="题量" value={form.examCount ?? '6'} onChange={(e) => setForm({ ...form, examCount: e.target.value })} />
          <button type="button" className="btn-primary !py-2 !text-[11px]" onClick={() => act(async () => {
            const res = await api.opsPost('exams/generate', {
              knowledgePoints: (form.examPoints || form.qPoint || '通用').split(/[、,，]/).filter(Boolean),
              count: Number(form.examCount || 6),
            });
            const w = window.open('', '_blank');
            w?.document.write(res.printHtml);
            w?.document.close();
          }, '试卷已生成，可在新窗口打印')}>智能组卷</button>
        </div>
        <Table cols={['知识点', '题型', '题干', '难度']} rows={(data.questions?.items ?? []).slice(0, 6).map((q: any) => [q.knowledge_point, q.qtype, q.content.slice(0, 26), q.difficulty])} />
      </Section>

      <Section title="收据 / 发票申请与开具" hint="收款后可申请；家长端也可自助申请">
        <div className="mb-2 grid gap-2 sm:grid-cols-3">
          <select className="field !py-1.5 !text-[11px]" value={form.paymentId ?? ''} onChange={(e) => setForm({ ...form, paymentId: e.target.value })}>
            <option value="">选择收款流水</option>
            {(data.payments?.rows ?? []).map((p: any) => <option key={p.id} value={p.id}>{p.student_name ?? p.studentName ?? '—'} · {money(p.amount)} · {fmt(p.paid_at)}</option>)}
          </select>
          <select className="field !py-1.5 !text-[11px]" value={form.receiptType ?? 'receipt'} onChange={(e) => setForm({ ...form, receiptType: e.target.value })}>
            <option value="receipt">收据</option>
            <option value="invoice">发票</option>
          </select>
          <button type="button" className="btn-primary !py-2 !text-[11px]" disabled={!canFinance || !form.paymentId} onClick={() => act(() => api.opsPost('receipts/request', { paymentId: form.paymentId, rtype: form.receiptType || 'receipt' }), '申请已提交')}>提交申请</button>
        </div>
        <Table cols={['编号', '学员', '类型', '金额', '状态', '操作']} rows={(data.receipts?.items ?? []).slice(0, 8).map((r: any) => [
          r.no,
          r.student_name,
          r.rtype,
          money(r.amount),
          r.status,
          r.status === 'requested' && canFinance ? <button key="i" type="button" className="text-[10.5px] text-emerald-600" onClick={() => act(() => api.opsPost(`receipts/${r.id}/issue`), '已开具')}>开具</button> : '—',
        ])} />
      </Section>

      <Section title="成长报告 / 分享海报 / AI 相册" hint="一键生成可分享物料">
        <div className="mb-2 grid gap-2 sm:grid-cols-4">
          <select className="field !py-1.5 !text-[11px]" value={form.shareStudent ?? selectedStudent} onChange={(e) => setForm({ ...form, shareStudent: e.target.value })}>
            {students.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <button type="button" className="btn-ghost !py-1.5 !text-[11px]" onClick={() => act(async () => {
            setGrowth(await api.opsGet(`students/${form.shareStudent || selectedStudent}/growth-report`));
          }, '成长报告已生成')}>生成成长报告</button>
          <button type="button" className="btn-ghost !py-1.5 !text-[11px]" onClick={() => void api.download(`/api/ops/students/${form.shareStudent || selectedStudent}/poster.svg`, 'growth-poster.svg')}>下载成长海报</button>
          <button type="button" className="btn-ghost !py-1.5 !text-[11px]" onClick={() => act(async () => {
            const photos = Array.from({ length: 8 }, (_, i) => ({ url: `https://picsum.photos/seed/va-album-${i}/600/400`, caption: `成长瞬间 ${i + 1}` }));
            const res = await api.opsPost(`students/${form.shareStudent || selectedStudent}/album`, { title: '成长影集', photos });
            setData((d) => ({ ...d, album: res }));
          }, '已生成 8 张照片的成长影集')}>一键生成影集</button>
        </div>
        {growth ? (
          <div className="mb-2 rounded-xl border border-slate-100 bg-slate-50/60 px-3 py-2 text-[11px] text-slate-600">
            {growth.shareText} 点评 {growth.comments?.length ?? 0} 条 · 测评 {growth.assessments?.length ?? 0} 份
          </div>
        ) : null}
        {data.album ? (
          <div className="mb-2 rounded-xl border border-emerald-100 bg-emerald-50/60 px-3 py-2 text-[11px] text-emerald-700">
            影集已生成，共 {data.album.count} 张：
            <a className="ml-1 underline" href={data.album.album.publicUrl} target="_blank" rel="noreferrer">打开分享页</a>
          </div>
        ) : null}

        <div className="mt-3 grid gap-2 sm:grid-cols-5">
          <select className="field !py-1.5 !text-[11px]" value={form.copyKind ?? 'comment'} onChange={(e) => setForm({ ...form, copyKind: e.target.value })}>
            <option value="comment">课堂点评</option>
            <option value="notice">课程通知</option>
            <option value="script">家长话术</option>
          </select>
          <select className="field !py-1.5 !text-[11px]" value={form.copyStudent ?? selectedStudent} onChange={(e) => setForm({ ...form, copyStudent: e.target.value })}>
            {students.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <input className="field !py-1.5 !text-[11px]" placeholder="班级" value={form.copyClass ?? ''} onChange={(e) => setForm({ ...form, copyClass: e.target.value })} />
          <button type="button" className="btn-ghost !py-1.5 !text-[11px]" onClick={() => act(async () => {
            const res = await api.opsPost('ai/copy', { kind: form.copyKind || 'comment', studentId: form.copyStudent || selectedStudent, className: form.copyClass || undefined });
            setCopyText(res.text);
            notify('ok', `已生成${res.source === 'llm' ? '（模型）' : '（模板）'}文案`);
          }, '文案已生成')}>生成文案</button>
          <button type="button" className="btn-primary !py-2 !text-[11px]" disabled={!copyText} onClick={() => act(() => api.opsPost('ai/copy/send', { studentId: form.copyStudent || selectedStudent, kind: form.copyKind || 'comment', text: copyText }), '已发送给家长')}>发送给家长</button>
        </div>
        <textarea className="field mt-2 min-h-[72px] !text-[11px]" placeholder="生成的文案会出现在这里，可编辑后发送" value={copyText} onChange={(e) => setCopyText(e.target.value)} />
      </Section>

      <Section title="定时简报与主动预警" hint="保存 cron 后由服务端调度；执行记录可查">
        <div className="mb-2 grid gap-2 sm:grid-cols-4">
          <select className="field !py-1.5 !text-[11px]" value={form.reportTemplateId ?? data.digestSub?.templateId ?? ''} onChange={(e) => setForm({ ...form, reportTemplateId: e.target.value })}>
            <option value="">不绑定周报模板</option>
            {(data.reportTemplates?.items ?? []).map((t: any) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
          <button type="button" className="btn-ghost !py-1.5 !text-[11px]" onClick={() => act(async () => {
            const tpl = await api.opsPost('report-templates', { name: '招生周报', metrics: ['leads', 'trials', 'conversions', 'revenue', 'attendance'], recipients: [] });
            setForm((f) => ({ ...f, reportTemplateId: tpl.id }));
          }, '已创建招生周报模板')}>新建周报模板</button>
          <input className="field !py-1.5 !text-[11px]" placeholder="cron，例如 0 9 * * 1" value={form.cron ?? data.digestSub?.cron ?? ''} onChange={(e) => setForm({ ...form, cron: e.target.value })} />
          <button type="button" className="btn-ghost !py-1.5 !text-[11px]" disabled={!canManage} onClick={() => act(async () => {
            const res = await fetch('/api/ops/digest/subscription', {
              method: 'PUT',
              headers: { 'content-type': 'application/json', authorization: `Bearer ${auth.token}` },
              body: JSON.stringify({
                cron: form.cron || data.digestSub?.cron || '0 9 * * 1',
                enabled: true,
                templateId: form.reportTemplateId || data.digestSub?.templateId || null,
              }),
            });
            if (!res.ok) {
              const err = await res.json().catch(() => ({}));
              throw new Error(err?.error?.message ?? '保存失败');
            }
          }, '定时订阅已保存')}>保存订阅</button>
        </div>
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <button type="button" className="btn-ghost !py-1.5 !text-[11px]" onClick={() => act(() => api.opsPost('digest/run-now', {}), '已立即执行一次简报')}>立即执行</button>
          <span className="text-[10.5px] text-slate-400">下次：{fmt(data.digestSub?.nextRun)} · {data.digestSub?.timezone} · 模板：{data.digestSub?.templateId ? '已绑定' : '未绑定'}</span>
        </div>
        <Table cols={['类型', '结果', '操作人', '时间']} rows={(data.digestRuns?.items ?? []).slice(0, 8).map((r: any) => [
          r.action,
          r.action === 'run_all' ? JSON.stringify(r.after) : `${r.after?.status ?? '—'} · ${r.after?.sections ?? 0} 个板块`,
          r.operator_name ?? '系统调度',
          fmt(r.created_at),
        ])} />
      </Section>

      <Section title="在线收款" hint="未配置商户号时只生成 sandbox 支付单">
        <div className="mb-2 grid gap-2 sm:grid-cols-4">
          <select className="field !py-1.5 !text-[11px]" value={form.orderId ?? ''} onChange={(e) => setForm({ ...form, orderId: e.target.value })}>
            <option value="">选择待收款订单</option>
            {(data.orders?.items ?? []).filter((o: any) => o.status !== 'paid').map((o: any) => <option key={o.id} value={o.id}>{o.title} · {money(o.final_amount)}</option>)}
          </select>
          <button type="button" className="btn-primary !py-2 !text-[11px]" disabled={!canFinance || !form.orderId} onClick={() => act(async () => {
            const res = await api.opsPost('payments/online', { orderId: form.orderId });
            setData((d) => ({ ...d, payResult: res }));
            window.open(res.codeUrl, '_blank');
          }, '支付单已创建')}>创建在线支付</button>
          <span className="text-[10.5px] text-slate-400">支付配置见下方「外部接入」</span>
        </div>
        {data.payResult ? (
          <div className="mb-2 rounded-xl border border-amber-100 bg-amber-50/60 px-3 py-2 text-[11px] text-amber-700">
            {data.payResult.mode} · {data.payResult.boundary}
          </div>
        ) : null}
        <Table cols={['学员', '金额', '渠道', '状态', '模式', '时间']} rows={(data.intents?.items ?? []).slice(0, 8).map((p: any) => [p.student_name, money(p.amount), p.provider, p.status, p.mode, fmt(p.created_at)])} />
      </Section>

      {canManage ? (
        <Section title="外部接入配置" hint="填入真实凭据即走真实接口；未配置时保持 sandbox / simulated">
          <div className="grid gap-2 sm:grid-cols-4">
            <input className="field !py-1.5 !text-[11px]" placeholder="微信 AppID" value={form.wechatAppId ?? data.wechat?.config?.appId ?? ''} onChange={(e) => setForm({ ...form, wechatAppId: e.target.value })} />
            <input className="field !py-1.5 !text-[11px]" placeholder="微信 Secret" value={form.wechatSecret ?? ''} onChange={(e) => setForm({ ...form, wechatSecret: e.target.value })} />
            <input className="field !py-1.5 !text-[11px]" placeholder="订阅消息模板 ID" value={form.wechatTemplate ?? data.wechat?.config?.templateId ?? ''} onChange={(e) => setForm({ ...form, wechatTemplate: e.target.value })} />
            <button type="button" className="btn-primary !py-2 !text-[11px]" onClick={() => act(() => api.adminPut('wechat', {
              appId: form.wechatAppId || data.wechat?.config?.appId,
              secret: form.wechatSecret || undefined,
              templateId: form.wechatTemplate || data.wechat?.config?.templateId,
              status: 'enabled',
            }), '微信配置已保存')}>保存微信配置</button>
          </div>
          <div className="mt-2 grid gap-2 sm:grid-cols-5">
            <input className="field !py-1.5 !text-[11px]" placeholder="支付商户号 mchId" value={form.mchId ?? data.paymentCfg?.config?.mchId ?? ''} onChange={(e) => setForm({ ...form, mchId: e.target.value })} />
            <input className="field !py-1.5 !text-[11px]" placeholder="支付 AppID" value={form.payAppId ?? data.paymentCfg?.config?.appId ?? ''} onChange={(e) => setForm({ ...form, payAppId: e.target.value })} />
            <input className="field !py-1.5 !text-[11px]" placeholder="API v2 Key" value={form.apiV2Key ?? ''} onChange={(e) => setForm({ ...form, apiV2Key: e.target.value })} />
            <button type="button" className="btn-ghost !py-1.5 !text-[11px]" onClick={() => act(() => api.adminPut('payment', {
              mchId: form.mchId || data.paymentCfg?.config?.mchId,
              appId: form.payAppId || data.paymentCfg?.config?.appId,
              apiV2Key: form.apiV2Key || undefined,
              status: 'enabled',
            }), '支付配置已保存')}>保存支付配置</button>
            <span className="text-[10px] text-slate-400">{data.paymentCfg?.boundary}</span>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <a className="btn-ghost !py-1.5 !text-[11px]" href="/api/wecom/oauth/url" target="_blank" rel="noreferrer">企微 OAuth 授权入口</a>
            <a className="btn-ghost !py-1.5 !text-[11px]" href="/api/wecom/callback?code=mock-admin&state=va" target="_blank" rel="noreferrer">模拟企微免登</a>
            <span className="text-[10px] text-slate-400">真实免登需企微管理员授权与 Secret；回调已支持 code 换 userid。</span>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <button type="button" className="btn-ghost !py-1.5 !text-[11px]" onClick={() => act(async () => {
              const sch = await api.view('schedules', { pageSize: 1 });
              const id = sch.rows?.[0]?.id;
              if (!id) throw new Error('没有可用课次');
              const res = await api.opsPost('integrations/classin/push', { scheduleId: id });
              notify('ok', `ClassIn 推送模式：${res.mode}`);
            }, 'ClassIn 推送完成')}>ClassIn 推送课次</button>
            <span className="text-[10px] text-slate-400">回调：POST /api/public/integrations/classin/callback（x-integration-token）</span>
          </div>
        </Section>
      ) : null}
    </div>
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
