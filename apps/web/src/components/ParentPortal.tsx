import { useCallback, useEffect, useState } from 'react';
import { api, loadAuth, saveAuth, type AuthInfo, type ParentOverview } from '../api';
import Icon from '../components/Icon';
import { LangToggle, useI18n, type I18nKey } from '../i18n';

type Tab = 'home' | 'schedule' | 'attendance' | 'lessons' | 'finance' | 'contracts' | 'comments' | 'homework' | 'comm' | 'growth';

const TABS: Array<{ key: Tab; label: I18nKey }> = [
  { key: 'home', label: 'tab.home' },
  { key: 'schedule', label: 'tab.schedule' },
  { key: 'attendance', label: 'tab.attendance' },
  { key: 'lessons', label: 'tab.lessons' },
  { key: 'finance', label: 'tab.finance' },
  { key: 'contracts', label: 'tab.contracts' },
  { key: 'homework', label: 'tab.homework' },
  { key: 'comm', label: 'tab.comm' },
  { key: 'growth', label: 'tab.growth' },
  { key: 'comments', label: 'tab.comments' },
];

const ATT_LABEL: Record<string, { text: string; cls: string }> = {
  present: { text: '到场', cls: 'bg-emerald-50 text-emerald-600' },
  leave: { text: '请假', cls: 'bg-amber-50 text-amber-600' },
  absent: { text: '缺席', cls: 'bg-rose-50 text-rose-600' },
};

const BILL_LABEL: Record<string, string> = {
  unpaid: '待缴',
  partial: '部分缴纳',
  paid: '已结清',
  refunded: '已退费',
};

function money(n: number | string) {
  return `¥${Number(n ?? 0).toLocaleString('zh-CN')}`;
}

function fmt(iso?: string | null, withTime = true) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: '2-digit',
    day: '2-digit',
    ...(withTime ? { hour: '2-digit', minute: '2-digit', hour12: false } : {}),
  }).format(d);
}

export default function ParentPortal() {
  const { t } = useI18n();
  const [auth, setAuth] = useState<AuthInfo | null>(() => loadAuth());
  const [data, setData] = useState<ParentOverview | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<Tab>('home');
  const [phone, setPhone] = useState('13800138000');
  const [password, setPassword] = useState('Demo123456');
  const [busy, setBusy] = useState(false);
  const [bindPhone, setBindPhone] = useState('');
  const [bindName, setBindName] = useState('');
  const [bindTip, setBindTip] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await api.parentOverview();
      setData(res);
    } catch (err) {
      if ((err as any)?.status === 401) {
        saveAuth(null);
        setAuth(null);
      } else {
        setError((err as Error).message || '加载失败');
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (auth && auth.user.roleKey !== 'parent') {
      saveAuth(null);
      setAuth(null);
      setError('家长端仅支持家长账号，请使用家长手机号登录');
    }
  }, [auth]);

  useEffect(() => {
    if (auth) void load();
  }, [auth, load]);

  const login = async () => {
    if (!phone || !password) {
      setError('请输入手机号和密码');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const info = await api.login(phone.trim(), password);
      if (info.user.roleKey !== 'parent') {
        setError('请使用家长账号登录家长端');
        return;
      }
      saveAuth(info);
      setAuth(info);
    } catch (err) {
      setError((err as Error).message || '登录失败');
    } finally {
      setBusy(false);
    }
  };

  const logout = () => {
    saveAuth(null);
    setAuth(null);
    setData(null);
  };

  const switchChild = async (studentId: string) => {
    try {
      await api.parentPost('active-child', { studentId });
      await load();
    } catch (err) {
      setError((err as Error).message || '切换孩子失败');
    }
  };

  const bindChild = async () => {
    if (!/^1[3-9]\d{9}$/.test(bindPhone) || !bindName.trim()) {
      setBindTip('请输入家长手机号（11 位）与学员姓名');
      return;
    }
    setBusy(true);
    setBindTip('');
    try {
      const res = await api.parentPost<{ studentName: string }>('children/bind', { phone: bindPhone, name: bindName.trim() });
      setBindTip(`已绑定 ${res.studentName}（绑定校验使用手机号+姓名，短信验证通道未配置）`);
      await load();
    } catch (err) {
      setBindTip((err as Error).message || '绑定失败');
    } finally {
      setBusy(false);
    }
  };

  if (!auth) {
    return (
      <div className="flex min-h-full items-center justify-center bg-slate-50 px-4 py-10">
        <div className="w-full max-w-sm rounded-2xl border border-slate-100 bg-white p-5 shadow-soft">
          <div className="mb-5 text-center">
            <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-2xl bg-gradient-to-br from-brand-600 to-sky-400 text-white">
              <Icon name="users" className="h-5 w-5" />
            </div>
            <h1 className="mt-3 text-[18px] font-semibold text-slate-800">{t('parent.login')}</h1>
            <p className="mt-1 text-[11.5px] text-slate-400">{t('login.subtitle')}</p>
          </div>
          <div className="space-y-3">
            <div>
              <label className="mb-1 block text-[11px] text-slate-500">{t('login.phone')}</label>
              <input className="field" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder={t('parent.bindPhone')} />
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-slate-500">{t('login.password')}</label>
              <input
                type="password"
                className="field"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && void login()}
                placeholder={t('login.passwordPlaceholder')}
              />
            </div>
            {error ? <p className="text-[11.5px] text-rose-600">{error}</p> : null}
            <button type="button" className="btn-primary w-full !py-2.5" disabled={busy} onClick={() => void login()}>
              {busy ? t('login.submitting') : t('login.submit')}
            </button>
            <p className="text-center text-[10.5px] text-slate-400">{t('parent.loginHint')}</p>
            <a href="/" className="block text-center text-[10.5px] text-brand-600">
              {t('parent.backWorkbench')}
            </a>
          </div>
        </div>
      </div>
    );
  }

  const children = data?.children ?? [];
  const child = children[0];
  const unpaid = (data?.bills ?? []).filter((b) => b.status === 'unpaid' || b.status === 'partial');
  const nextClass = (data?.schedules ?? [])[0];

  return (
    <div className="min-h-full bg-slate-50 pb-16">
      <header className="sticky top-0 z-20 border-b border-slate-100 bg-white/90 px-4 py-3 backdrop-blur">
        <div className="mx-auto flex max-w-md items-center gap-2">
          <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-gradient-to-br from-brand-600 to-sky-400 text-white">
            <Icon name="users" className="h-4 w-4" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-semibold text-slate-800">{t('parent.title')}</div>
            <div className="text-[10.5px] text-slate-400">
              {child ? `${child.name} · ${child.class_name ?? '未分班'}` : t('parent.noChild')} · {auth.user.name}
            </div>
          </div>
          <LangToggle className="!border-0 !bg-transparent" />
          <button type="button" className="text-[10.5px] text-slate-400" onClick={logout}>
            {t('parent.exit')}
          </button>
        </div>
      </header>

      <main className="mx-auto max-w-md px-4 pt-4">
        {children.length > 1 ? (
          <div className="mb-3 flex gap-2 overflow-x-auto no-scrollbar">
            {children.map((c: any) => (
              <button
                key={c.id}
                type="button"
                onClick={() => void switchChild(c.id)}
                className={`shrink-0 rounded-full border px-3 py-1.5 text-[11.5px] font-medium ${
                  c.id === child?.id ? 'border-brand-200 bg-brand-50 text-brand-700' : 'border-slate-200 bg-white text-slate-500'
                }`}
              >
                {c.name}
              </button>
            ))}
          </div>
        ) : null}
        {loading ? <div className="py-16 text-center text-[12px] text-slate-400">{t('parent.loading')}</div> : null}
        {error ? (
          <div className="mb-3 rounded-xl bg-rose-50 px-3 py-2 text-[11.5px] text-rose-600">
            {error}
            <button type="button" className="ml-2 underline" onClick={() => void load()}>
              {t('parent.retry')}
            </button>
          </div>
        ) : null}

        {!children.length && !loading ? (
          <div className="rounded-2xl border border-slate-100 bg-white px-4 py-6 text-center">
            <p className="text-[12.5px] text-slate-500">{t('parent.bindTitle')}</p>
            <p className="mt-1 text-[11px] text-slate-400">{t('parent.bindHint')}</p>
            <div className="mt-4 space-y-2 text-left">
              <input className="field" placeholder={t('parent.bindPhone')} value={bindPhone} onChange={(e) => setBindPhone(e.target.value)} />
              <input className="field" placeholder={t('parent.bindName')} value={bindName} onChange={(e) => setBindName(e.target.value)} />
              <button type="button" className="btn-primary w-full !py-2.5" disabled={busy} onClick={() => void bindChild()}>
                {busy ? t('parent.binding') : t('parent.bindSubmit')}
              </button>
            </div>
            {bindTip ? <p className="mt-2 text-[11px] text-amber-600">{bindTip}</p> : null}
            <a href="/" className="mt-4 inline-block text-[11.5px] text-brand-600">
              {t('parent.backWorkbench')}
            </a>
          </div>
        ) : null}

        {children.length ? (
          <>
            <div className="mb-3 flex gap-1 overflow-x-auto rounded-xl bg-white p-1 shadow-sm no-scrollbar">
              {TABS.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => setTab(item.key)}
                  className={`min-w-[54px] shrink-0 whitespace-nowrap rounded-lg px-2 py-1.5 text-[11.5px] font-medium transition ${
                    tab === item.key ? 'bg-brand-50 text-brand-700' : 'text-slate-500'
                  }`}
                >
                  {t(item.label)}
                </button>
              ))}
            </div>

            {tab === 'home' ? (
              <div className="space-y-3">
                {(data?.reminders ?? []).map((r, i) => (
                  <div key={`${r.kind}-${i}`} className="rounded-xl border border-amber-100 bg-amber-50/70 px-3 py-2.5">
                    <div className="text-[12px] font-medium text-amber-800">{r.title}</div>
                    <div className="text-[10.5px] text-amber-600">{r.detail}</div>
                  </div>
                ))}

                <div className="rounded-2xl border border-slate-100 bg-white p-4 shadow-sm">
                  <div className="flex items-center gap-3">
                    <div className="flex h-10 w-10 items-center justify-center rounded-full bg-gradient-to-br from-brand-100 to-sky-50 text-[13px] font-semibold text-brand-700">
                      {child.name.slice(0, 1)}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="text-[14px] font-semibold text-slate-800">{child.name}</div>
                      <div className="text-[11px] text-slate-400">
                        {child.course_name ?? '课程待定'} · {child.campus_name ?? '校区'}
                      </div>
                    </div>
                    <span className="pill bg-emerald-50 text-[10px] text-emerald-600">
                      {child.status === 'active' ? '在读' : '暂停'}
                    </span>
                  </div>
                  <div className="mt-3 grid grid-cols-3 gap-2 border-t border-slate-50 pt-3 text-center">
                    <div>
                      <div className="text-[15px] font-semibold text-brand-700">
                        {(data?.lessons ?? []).reduce((n, l) => n + Number(l.remaining_lessons), 0)}
                      </div>
                      <div className="text-[10px] text-slate-400">剩余课时</div>
                    </div>
                    <div>
                      <div className="text-[15px] font-semibold text-emerald-600">{data?.attendance.filter((a) => a.status === 'present').length ?? 0}</div>
                      <div className="text-[10px] text-slate-400">近期到场</div>
                    </div>
                    <div>
                      <div className="text-[15px] font-semibold text-rose-600">{unpaid.length}</div>
                      <div className="text-[10px] text-slate-400">待缴账单</div>
                    </div>
                  </div>
                </div>

                <Section title="下一节课">
                  {nextClass ? (
                    <div className="flex items-center gap-3 rounded-xl bg-white px-3 py-2.5 shadow-sm">
                      <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-brand-50 text-brand-600">
                        <Icon name="calendar" className="h-4 w-4" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="text-[12px] font-medium text-slate-700">
                          {nextClass.course_name} · {nextClass.class_name}
                        </div>
                        <div className="text-[10.5px] text-slate-400">
                          {fmt(nextClass.start_at)} · {nextClass.teacher_name ?? '老师待定'} · {nextClass.room ?? '教室待定'}
                        </div>
                      </div>
                    </div>
                  ) : (
                    <Empty text="暂无排课" />
                  )}
                </Section>

                <Section title="最新点评">
                  {data?.comments[0] ? (
                    <div className="rounded-xl bg-white px-3 py-2.5 shadow-sm">
                      <div className="flex items-center gap-2 text-[10.5px] text-slate-400">
                        <span>{data.comments[0].teacher_name ?? '老师'}</span>
                        <span>·</span>
                        <span>{fmt(data.comments[0].created_at)}</span>
                        {data.comments[0].score ? <span className="ml-auto text-amber-500">{data.comments[0].score} 分</span> : null}
                      </div>
                      <p className="mt-1 text-[12px] leading-relaxed text-slate-600">{data.comments[0].content}</p>
                    </div>
                  ) : (
                    <Empty text="暂无点评" />
                  )}
                </Section>

                <Section title="通知">
                  <p className="mb-2 rounded-lg bg-amber-50 px-2.5 py-2 text-[10.5px] leading-relaxed text-amber-700">
                    本页为站内通知，实时可达。微信服务通知需机构开通企业主体小程序、配置模板并取得你的订阅授权；未开通时不会向微信推送，也不会显示为“已发送”。
                  </p>
                  {(data?.notifications ?? []).slice(0, 4).map((n) => (
                    <div key={n.id} className="rounded-xl bg-white px-3 py-2.5 shadow-sm">
                      <div className="flex items-center gap-2">
                        <span className={`h-1.5 w-1.5 rounded-full ${n.status === 'read' ? 'bg-slate-300' : 'bg-rose-500'}`} />
                        <span className="text-[12px] font-medium text-slate-700">{n.title}</span>
                        <span className="ml-auto text-[9.5px] text-slate-400">{fmt(n.created_at)}</span>
                      </div>
                      <p className="mt-0.5 text-[11px] text-slate-500">{n.body}</p>
                    </div>
                  ))}
                  {!data?.notifications.length ? <Empty text="暂无通知" /> : null}
                </Section>
              </div>
            ) : null}

            {tab === 'schedule' ? (
              <Section title="近期课表">
                {(data?.schedules ?? []).map((s) => (
                  <div key={s.id} className="flex items-center gap-3 rounded-xl bg-white px-3 py-2.5 shadow-sm">
                    <div className="w-12 shrink-0 text-center">
                      <div className="text-[12px] font-semibold text-slate-700">{fmt(s.start_at, false)}</div>
                      <div className="text-[9.5px] text-slate-400">{fmt(s.start_at).slice(-5)}</div>
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="text-[12px] font-medium text-slate-700">{s.course_name}</div>
                      <div className="text-[10.5px] text-slate-400">
                        {s.class_name} · {s.teacher_name ?? '老师待定'} · {s.room ?? '教室待定'}
                      </div>
                    </div>
                  </div>
                ))}
                {!data?.schedules.length ? <Empty text="近期没有排课" /> : null}
              </Section>
            ) : null}

            {tab === 'attendance' ? (
              <Section title="考勤记录">
                {(data?.attendance ?? []).map((a) => {
                  const s = ATT_LABEL[a.status] ?? { text: a.status, cls: 'bg-slate-100 text-slate-500' };
                  return (
                    <div key={a.id} className="flex items-center gap-2 rounded-xl bg-white px-3 py-2.5 shadow-sm">
                      <span className="w-12 shrink-0 text-[10.5px] text-slate-400">{fmt(a.class_date, false)}</span>
                      <div className="min-w-0 flex-1">
                        <div className="text-[12px] text-slate-700">{a.course_name}</div>
                        <div className="text-[10.5px] text-slate-400">{a.note ?? a.class_name}</div>
                      </div>
                      <span className={`pill ${s.cls}`}>{s.text}</span>
                    </div>
                  );
                })}
                {!data?.attendance.length ? <Empty text="暂无考勤记录" /> : null}
              </Section>
            ) : null}

            {tab === 'lessons' ? (
              <Section title="课时与课消">
                {(data?.lessons ?? []).map((l) => (
                  <div key={l.id} className="rounded-xl bg-white px-3 py-3 shadow-sm">
                    <div className="flex items-center gap-2">
                      <span className="text-[12.5px] font-medium text-slate-700">
                        {l.student_name} · {l.course_name}
                      </span>
                      <span className="ml-auto text-[13px] font-semibold text-brand-700">{l.remaining_lessons}</span>
                      <span className="text-[10px] text-slate-400">剩余</span>
                    </div>
                    <div className="mt-1 flex items-center gap-2 text-[10.5px] text-slate-400">
                      <span>共 {l.total_lessons} 课时</span>
                      <span>· 已用 {l.used_lessons}</span>
                      {l.expires_at ? <span>· 到期 {l.expires_at}</span> : null}
                    </div>
                    <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-100">
                      <div
                        className="h-full rounded-full bg-brand-500"
                        style={{ width: `${Math.min(100, (Number(l.remaining_lessons) / Math.max(1, Number(l.total_lessons))) * 100)}%` }}
                      />
                    </div>
                  </div>
                ))}
                {!data?.lessons.length ? <Empty text="暂无课时账户" /> : null}
              </Section>
            ) : null}

            {tab === 'finance' ? (
              <Section title="缴费记录">
                {(data?.bills ?? []).map((b) => (
                  <div key={b.id} className="rounded-xl bg-white px-3 py-2.5 shadow-sm">
                    <div className="flex items-center gap-2">
                      <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-slate-700">{b.title}</span>
                      <span className="text-[12px] text-slate-700">{money(b.amount_due)}</span>
                    </div>
                    <div className="mt-0.5 flex items-center gap-2 text-[10.5px] text-slate-400">
                      <span>已缴 {money(b.amount_paid)}</span>
                      {b.due_date ? <span>· 截止 {b.due_date}</span> : null}
                      <span className="ml-auto">{BILL_LABEL[b.status] ?? b.status}</span>
                    </div>
                  </div>
                ))}
                {(data?.payments ?? []).map((p) => (
                  <div key={p.id} className="flex items-center gap-2 rounded-xl bg-white px-3 py-2.5 shadow-sm">
                    <div className="min-w-0 flex-1">
                      <div className="text-[12px] text-slate-700">{p.bill_title ?? (p.direction === 'refund' ? '退费' : '收款')}</div>
                      <div className="text-[10.5px] text-slate-400">{fmt(p.paid_at)} · {p.note ?? ''}</div>
                    </div>
                    <span className={`text-[12px] font-medium ${p.direction === 'refund' ? 'text-rose-600' : 'text-emerald-600'}`}>
                      {p.direction === 'refund' ? '-' : '+'}
                      {money(p.amount)}
                    </span>
                  </div>
                ))}
                {!data?.bills.length && !data?.payments.length ? <Empty text="暂无缴费记录" /> : null}
              </Section>
            ) : null}

            {tab === 'contracts' ? (
              <Section title="合同">
                {(data?.contracts ?? []).map((c) => (
                  <div key={c.id} className="rounded-xl bg-white px-3 py-3 shadow-sm">
                    <div className="flex items-center gap-2">
                      <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-slate-700">{c.title}</span>
                      <span className="pill bg-slate-100 text-[10px] text-slate-500">
                        {c.status === 'signed' ? '已签署' : c.status === 'draft' ? '草稿' : c.status === 'expired' ? '已到期' : '已终止'}
                      </span>
                    </div>
                    <div className="mt-1 text-[10.5px] text-slate-400">
                      {c.start_date} ~ {c.end_date} · {c.total_lessons} 课时 · {money(c.total_amount)}
                    </div>
                    {c.signed_by ? <div className="mt-0.5 text-[10px] text-slate-400">签署人：{c.signed_by}</div> : null}
                    {c.status === 'draft' ? (
                      <button
                        type="button"
                        className="mt-2 rounded-lg bg-brand-600 px-3 py-1.5 text-[10.5px] text-white"
                        onClick={async () => {
                          if (!window.confirm(`确认签署《${c.title}》？线上签署将留痕记录签署人。`)) return;
                          try {
                            await api.parentPost(`contracts/${c.id}/sign`, {});
                            await load();
                          } catch (err) {
                            setError((err as Error).message);
                          }
                        }}
                      >签署合同</button>
                    ) : null}
                  </div>
                ))}
                {!data?.contracts.length ? <Empty text="暂无合同" /> : null}
              </Section>
            ) : null}

            {tab === 'homework' ? (
              <Section title="作业">
                {(data?.homework ?? []).map((h) => (
                  <div key={h.id} className="rounded-xl bg-white px-3 py-3 shadow-sm">
                    <div className="flex items-center gap-2">
                      <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-slate-700">{h.title}</span>
                      <span className={`pill text-[10px] ${h.submission?.status === 'graded' ? 'bg-emerald-50 text-emerald-600' : h.submission ? 'bg-sky-50 text-sky-600' : 'bg-amber-50 text-amber-600'}`}>
                        {h.submission?.status === 'graded' ? '已批改' : h.submission ? '已提交' : '待提交'}
                      </span>
                    </div>
                    <p className="mt-1 text-[11.5px] leading-relaxed text-slate-500">{h.content}</p>
                    {h.due_at ? <div className="mt-1 text-[10px] text-slate-400">截止 {fmt(h.due_at)}</div> : null}
                    {h.submission?.feedback ? (
                      <div className="mt-2 rounded-lg bg-emerald-50 px-2.5 py-2 text-[10.5px] text-emerald-700">
                        得分 {h.submission.score} · {h.submission.feedback}
                      </div>
                    ) : null}
                    {!h.submission ? (
                      <button
                        type="button"
                        className="mt-2 rounded-lg bg-brand-600 px-3 py-1.5 text-[10.5px] text-white"
                        onClick={async () => {
                          const content = window.prompt('填写提交内容（可描述完成情况）');
                          if (!content) return;
                          await api.parentPost(`homework/${h.id}/submit`, { content });
                          await load();
                        }}
                      >提交作业</button>
                    ) : null}
                  </div>
                ))}
                {!data?.homework.length ? <Empty text="暂无作业" /> : null}
              </Section>
            ) : null}

            {tab === 'comm' ? (
              <div className="space-y-3">
                <Section title="与老师沟通">
                  {(data?.messages ?? []).map((m) => (
                    <div key={m.id} className={`rounded-xl px-3 py-2.5 shadow-sm ${m.direction === 'inbound' ? 'ml-8 bg-brand-50' : 'mr-8 bg-white'}`}>
                      <div className="text-[10px] text-slate-400">{m.direction === 'inbound' ? '我' : '老师'} · {fmt(m.created_at)}</div>
                      <div className="mt-0.5 text-[12px] leading-relaxed text-slate-600">{m.content}</div>
                    </div>
                  ))}
                  {!data?.messages.length ? <Empty text="还没有沟通记录" /> : null}
                  <button
                    type="button"
                    className="mt-1 w-full rounded-xl border border-brand-100 bg-white py-2 text-[11.5px] text-brand-600"
                    onClick={async () => {
                      const content = window.prompt('给老师留言');
                      if (!content) return;
                      await api.parentPost('messages', { content });
                      await load();
                    }}
                  >给老师留言</button>
                </Section>
                <Section title="请假申请">
                  {(data?.leaves ?? []).map((l) => (
                    <div key={l.id} className="rounded-xl bg-white px-3 py-2.5 shadow-sm">
                      <div className="flex items-center gap-2">
                        <span className="text-[12px] text-slate-600">{l.reason ?? '请假'}</span>
                        <span className="ml-auto text-[10px] text-slate-400">{l.status === 'pending' ? '待审批' : l.status === 'approved' ? '已批准' : '已驳回'}</span>
                      </div>
                      <div className="mt-0.5 text-[10px] text-slate-400">{fmt(l.created_at)}</div>
                    </div>
                  ))}
                  <button
                    type="button"
                    className="mt-1 w-full rounded-xl border border-amber-100 bg-white py-2 text-[11.5px] text-amber-600"
                    onClick={async () => {
                      const reason = window.prompt('请假原因');
                      if (!reason) return;
                      await api.parentPost('leaves', { reason, scheduleId: nextClass?.id });
                      await load();
                    }}
                  >申请请假</button>
                </Section>
              </div>
            ) : null}

            {tab === 'growth' ? (
              <div className="space-y-3">
                <Section title="学情测评">
                  {(data?.assessments ?? []).map((a) => (
                    <div key={a.id} className="rounded-xl bg-white px-3 py-3 shadow-sm">
                      <div className="flex items-center gap-2">
                        <span className="text-[12.5px] font-medium text-slate-700">{a.title}</span>
                        <span className="ml-auto text-[12px] font-semibold text-brand-600">{a.score}/{a.full_score}</span>
                      </div>
                      <p className="mt-1 text-[11px] leading-relaxed text-slate-500">{a.report}</p>
                      {a.weak_points ? <p className="mt-1 text-[10.5px] text-amber-600">薄弱点：{a.weak_points}</p> : null}
                    </div>
                  ))}
                  {!data?.assessments.length ? <Empty text="暂无测评报告" /> : null}
                </Section>
                <Section title="到离校记录">
                  {(data?.arrivals ?? []).map((a) => (
                    <div key={a.id} className="flex items-center gap-2 rounded-xl bg-white px-3 py-2.5 shadow-sm">
                      <span className={`pill text-[10px] ${a.event === 'arrive' ? 'bg-emerald-50 text-emerald-600' : 'bg-slate-100 text-slate-500'}`}>{a.event === 'arrive' ? '到校' : '离校'}</span>
                      <span className="text-[11px] text-slate-500">{a.source === 'qr' ? '扫码' : a.source === 'face' ? '刷脸' : '自助'}</span>
                      <span className="ml-auto text-[10px] text-slate-400">{fmt(a.occurred_at)}</span>
                    </div>
                  ))}
                  {!data?.arrivals.length ? <Empty text="暂无到离校记录" /> : null}
                </Section>
              </div>
            ) : null}

            {tab === 'comments' ? (
              <Section title="老师点评">
                {(data?.comments ?? []).map((c) => (
                  <div key={c.id} className="rounded-xl bg-white px-3 py-2.5 shadow-sm">
                    <div className="flex items-center gap-2 text-[10.5px] text-slate-400">
                      <span>{c.teacher_name ?? '老师'}</span>
                      <span>·</span>
                      <span>{fmt(c.created_at)}</span>
                      {c.score ? <span className="ml-auto text-amber-500">{c.score} 分</span> : null}
                    </div>
                    <p className="mt-1 text-[12px] leading-relaxed text-slate-600">{c.content}</p>
                  </div>
                ))}
                {!data?.comments.length ? <Empty text="暂无点评" /> : null}
              </Section>
            ) : null}

            <p className="mt-5 text-center text-[10px] text-slate-400">
              数据仅限本人子女 · 更新时间 {data ? fmt(data.generatedAt) : '—'}
            </p>
          </>
        ) : null}
      </main>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-2">
      <h2 className="text-[11px] font-medium uppercase tracking-wide text-slate-400">{title}</h2>
      {children}
    </section>
  );
}

function Empty({ text }: { text: string }) {
  return <div className="rounded-xl bg-white px-3 py-6 text-center text-[11.5px] text-slate-400 shadow-sm">{text}</div>;
}
