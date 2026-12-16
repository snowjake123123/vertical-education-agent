import { useEffect, useState } from 'react';
import { api } from '../api';

export default function CheckinPage() {
  const studentId = window.location.pathname.split('/checkin/')[1] ?? '';
  const token = new URLSearchParams(window.location.search).get('token') ?? '';
  const [state, setState] = useState<'loading' | 'ok' | 'error'>('loading');
  const [name, setName] = useState('');
  const [msg, setMsg] = useState('');

  useEffect(() => {
    api
      .publicGet(`checkin/${studentId}?token=${token}`)
      .then((r) => {
        setName(r.studentName);
        setState('ok');
      })
      .catch((e) => {
        setMsg(e.message);
        setState('error');
      });
  }, [studentId, token]);

  const mark = async (event: 'arrive' | 'leave') => {
    try {
      await api.publicPost(`checkin/${studentId}`, { token, event });
      setMsg(event === 'arrive' ? '签到成功，家长已收到到校通知' : '签退成功，家长已收到离校通知');
      setState('ok');
    } catch (e) {
      setMsg((e as Error).message);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-gradient-to-b from-sky-50 to-white px-6">
      <div className="w-full max-w-[360px] rounded-3xl border border-white bg-white p-7 text-center shadow-xl">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-brand-50 text-brand-600 text-xl">✓</div>
        <h1 className="mt-4 text-[18px] font-semibold text-slate-800">到校签到</h1>
        {state === 'loading' ? <p className="mt-2 text-[12px] text-slate-400">验证签到链接…</p> : null}
        {state === 'error' ? <p className="mt-2 text-[12px] text-rose-500">{msg}</p> : null}
        {state !== 'error' && name ? (
          <>
            <p className="mt-2 text-[13px] text-slate-500">学员：<b className="text-slate-700">{name}</b></p>
            <div className="mt-6 grid grid-cols-2 gap-2">
              <button type="button" className="rounded-xl bg-brand-600 py-3 text-[13px] font-medium text-white" onClick={() => void mark('arrive')}>签到</button>
              <button type="button" className="rounded-xl bg-slate-100 py-3 text-[13px] font-medium text-slate-600" onClick={() => void mark('leave')}>签退</button>
            </div>
            {msg ? <p className="mt-4 text-[11px] text-emerald-600">{msg}</p> : null}
          </>
        ) : null}
        <p className="mt-6 text-[10px] text-slate-400">启明教育 · 签到链接仅对本次有效</p>
      </div>
    </div>
  );
}
