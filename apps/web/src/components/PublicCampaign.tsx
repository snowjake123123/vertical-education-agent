import { useEffect, useState } from 'react';
import { api } from '../api';
import Icon from '../components/Icon';

function fmtDay(v?: string) {
  if (!v) return '—';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return v;
  return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;
}

export default function PublicCampaign() {
  const slug = window.location.pathname.split('/c/')[1]?.split('?')[0] ?? '';
  const ref = new URLSearchParams(window.location.search).get('ref') ?? '';
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState('');
  const [form, setForm] = useState({ name: '', phone: '', grade: '' });
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<any>(null);

  useEffect(() => {
    if (!slug) return;
    api.publicGet(`campaigns/${slug}`).then(setData).catch((e) => setError(e.message));
  }, [slug]);

  const submit = async () => {
    if (!form.name || !/^1\d{10}$/.test(form.phone)) {
      setError('请填写姓名和 11 位手机号');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const res = await api.publicPost(`campaigns/${slug}/register`, { ...form, ref: ref || undefined });
      setDone(res);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (error && !data) return <Center text={error} />;
  if (!data) return <Center text="加载活动…" />;

  return (
    <div className="min-h-screen bg-gradient-to-b from-brand-700 via-brand-600 to-sky-500 pb-10">
      <div className="mx-auto max-w-[460px] px-4 pt-8">
        <div className="text-[11px] font-medium tracking-wider text-white/70">{data.orgName}</div>
        <h1 className="mt-2 text-[27px] font-bold leading-tight text-white">{data.headline}</h1>
        <p className="mt-2 text-[13px] text-white/80">{data.name} · {data.courseName ?? '到店体验'}</p>

        <div className="mt-5 rounded-2xl bg-white p-5 shadow-xl">
          <div className="flex items-end gap-2">
            <span className="text-[34px] font-bold leading-none text-rose-500">{data.price > 0 ? `¥${data.price}` : '免费'}</span>
            {data.originalPrice ? <span className="pb-1 text-[12px] text-slate-400 line-through">¥{data.originalPrice}</span> : null}
            <span className="ml-auto rounded-full bg-rose-50 px-2 py-1 text-[10px] text-rose-500">剩余 {Math.max(0, data.quota - data.joined)} 个名额</span>
          </div>

          <ul className="mt-4 space-y-2">
            {(data.bullets ?? []).map((b: string) => (
              <li key={b} className="flex items-center gap-2 text-[13px] text-slate-600">
                <span className="flex h-4 w-4 items-center justify-center rounded-full bg-emerald-50 text-[10px] text-emerald-600">✓</span>
                {b}
              </li>
            ))}
          </ul>

          {done ? (
            <div className="mt-5 rounded-xl bg-emerald-50 px-4 py-5 text-center">
              <div className="text-[15px] font-semibold text-emerald-700">{done.duplicate ? '已为你登记' : '报名成功'}</div>
              <p className="mt-1 text-[11.5px] text-emerald-600">{done.message}</p>
              {done.referralCode ? <p className="mt-1 text-[10.5px] text-emerald-500">推荐码 {done.referralCode} 已归因</p> : null}
            </div>
          ) : (
            <div className="mt-5 space-y-2.5">
              <input className="field !bg-slate-50" placeholder="孩子姓名" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
              <input className="field !bg-slate-50" placeholder="家长手机号" inputMode="numeric" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
              <input className="field !bg-slate-50" placeholder="孩子年级（选填）" value={form.grade} onChange={(e) => setForm({ ...form, grade: e.target.value })} />
              {error ? <p className="text-[11px] text-rose-500">{error}</p> : null}
              <button type="button" disabled={busy} onClick={() => void submit()} className="w-full rounded-xl bg-brand-600 py-3 text-[14px] font-semibold text-white disabled:opacity-60">
                {busy ? '提交中…' : '立即报名，锁定名额'}
              </button>
              <p className="text-center text-[10px] text-slate-400">提交后顾问将在 10 分钟内联系你 · 信息仅用于课程预约</p>
            </div>
          )}
        </div>

        <div className="mt-5 rounded-2xl bg-white/10 p-4 backdrop-blur">
          <div className="text-[11px] text-white/70">活动详情</div>
          <div className="mt-2 grid grid-cols-2 gap-2 text-white">
            <Info label="开课校区" value={data.campusName ?? '就近安排'} />
            <Info label="活动时间" value={`${fmtDay(data.startsAt)} ~ ${fmtDay(data.endsAt)}`} />
            <Info label="已报名" value={`${data.joined} 人`} />
            <Info label="活动类型" value={data.campaignType === 'group_buy' ? '拼团' : data.campaignType === 'limited' ? '限时' : '试听'} />
          </div>
        </div>

        <div className="mt-4 flex items-center justify-center gap-2 text-[10.5px] text-white/60">
          <Icon name="shield" className="h-3.5 w-3.5" /> 启明教育 · 支持到店试听与无理由退费
          <a className="underline" href="/h5">家长端</a>
        </div>
      </div>
    </div>
  );
}

function Info({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-[10px] text-white/50">{label}</div>
      <div className="mt-0.5 text-[12px] font-medium">{value}</div>
    </div>
  );
}

function Center({ text }: { text: string }) {
  return <div className="flex min-h-screen items-center justify-center bg-slate-50 text-[12px] text-slate-400">{text}</div>;
}
