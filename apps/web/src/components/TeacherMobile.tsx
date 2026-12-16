import { useCallback, useEffect, useState } from 'react';
import { api, loadAuth, saveAuth, type AuthInfo } from '../api';

type Roster = { scheduleId: string; items: Array<{ student_id: string; name: string; attendance_status: string | null; remaining_lessons: number | null }> };

const QUEUE_KEY = 'va_offline_attendance';

export default function TeacherMobile({ offline = false }: { offline?: boolean }) {
  const [auth, setAuth] = useState<AuthInfo | null>(() => loadAuth());
  const [phone, setPhone] = useState('13800000005');
  const [password, setPassword] = useState('Demo123456');
  const [schedules, setSchedules] = useState<any[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [roster, setRoster] = useState<Roster | null>(null);
  const [marks, setMarks] = useState<Record<string, 'present' | 'leave' | 'absent'>>({});
  const [msg, setMsg] = useState('');
  const [online, setOnline] = useState(navigator.onLine);
  const [checkin, setCheckin] = useState<{ name: string; url: string; qr: string } | null>(null);

  const formatWhen = (v: string | undefined) => {
    if (!v) return '时间待定';
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? '时间待定' : d.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  };

  const openCheckin = async (studentId: string, name: string) => {
    try {
      const r = await api.opsGet<{ url: string; qr: string; studentName: string }>(`checkin-link/${studentId}`);
      setCheckin({ name: r.studentName ?? name, url: r.url, qr: r.qr });
    } catch (e) {
      setMsg((e as Error).message);
    }
  };

  useEffect(() => {
    if (auth && !['teacher', 'principal', 'admin'].includes(auth.user.roleKey)) {
      saveAuth(null);
      setAuth(null);
      setMsg('该入口仅限老师/校长使用，已清除不匹配的登录状态');
    }
  }, [auth]);

  useEffect(() => {
    const on = () => { setOnline(true); void sync(); };
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const load = useCallback(async () => {
    if (!auth) return;
    const v = await api.view('schedules', { pageSize: 20 });
    setSchedules(v.rows ?? []);
  }, [auth]);

  useEffect(() => {
    void load();
  }, [load]);

  const openRoster = async (id: string) => {
    setActive(id);
    setMsg('');
    const cached = localStorage.getItem(`va_roster_${id}`);
    if (cached) setRoster(JSON.parse(cached));
    try {
      const r = await api.opsGet<Roster>(`schedules/${id}/roster`);
      setRoster(r);
      localStorage.setItem(`va_roster_${id}`, JSON.stringify(r));
    } catch (e) {
      if (!cached) setMsg((e as Error).message);
    }
  };

  const mark = (studentId: string, status: 'present' | 'leave' | 'absent') => {
    setMarks((m) => ({ ...m, [studentId]: status }));
  };

  const submit = async () => {
    if (!active) return;
    const records = Object.entries(marks).map(([studentId, status]) => ({ studentId, status }));
    if (!records.length) {
      setMsg('请先点名');
      return;
    }
    const payload = { scheduleId: active, records };
    if (!online) {
      const q = JSON.parse(localStorage.getItem(QUEUE_KEY) ?? '[]');
      q.push(payload);
      localStorage.setItem(QUEUE_KEY, JSON.stringify(q));
      setMsg(`已离线保存 ${records.length} 条点名，恢复网络后自动上传`);
      return;
    }
    try {
      const r = await api.opsPost<any>('attendance/offline-sync', payload);
      setMsg(`已同步 ${r.synced} 条考勤，课消与审计已写入`);
      setMarks({});
      await openRoster(active);
    } catch (e) {
      setMsg((e as Error).message);
    }
  };

  const sync = async () => {
    const q: any[] = JSON.parse(localStorage.getItem(QUEUE_KEY) ?? '[]');
    if (!q.length) return;
    const rest: any[] = [];
    for (const payload of q) {
      try {
        await api.opsPost('attendance/offline-sync', payload);
      } catch {
        rest.push(payload);
      }
    }
    localStorage.setItem(QUEUE_KEY, JSON.stringify(rest));
    if (!rest.length) setMsg('离线考勤已全部补传');
  };

  const login = async () => {
    try {
      const a = await api.login(phone, password);
      if (!['teacher', 'principal', 'admin'].includes(a.user.roleKey)) {
        setMsg('该入口仅限老师/校长账号，请使用老师账号登录');
        return;
      }
      saveAuth(a);
      setAuth(a);
    } catch (e) {
      setMsg((e as Error).message);
    }
  };

  if (!auth) {
    return (
      <Center>
        <div className="w-full max-w-[340px] space-y-2">
          <h1 className="text-center text-[18px] font-semibold text-slate-800">老师移动端</h1>
          <input className="field" placeholder="手机号" value={phone} onChange={(e) => setPhone(e.target.value)} />
          <input className="field" type="password" placeholder="密码" value={password} onChange={(e) => setPassword(e.target.value)} />
          <button type="button" className="w-full rounded-xl bg-brand-600 py-3 text-[13px] text-white" onClick={() => void login()}>登录</button>
          {msg ? <p className="text-center text-[11px] text-rose-500">{msg}</p> : null}
        </div>
      </Center>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 pb-24">
      <header className="sticky top-0 z-10 flex items-center gap-2 border-b border-white bg-white/90 px-4 py-3 backdrop-blur">
        <div>
          <h1 className="text-[14px] font-semibold text-slate-800">{offline ? '离线点名' : '老师移动端'}</h1>
          <p className="text-[10px] text-slate-400">{auth.user.name} · {online ? '在线' : '离线模式'}</p>
        </div>
        <span className={`ml-auto rounded-full px-2 py-1 text-[10px] ${online ? 'bg-emerald-50 text-emerald-600' : 'bg-amber-50 text-amber-600'}`}>{online ? '网络正常' : '断网可点名'}</span>
      </header>

      <main className="mx-auto max-w-[460px] space-y-3 px-4 py-4">
        {!active ? (
          <>
            <p className="text-[11px] text-slate-400">选择课次开始点名；名单会缓存到本机，断网也能操作。</p>
            {schedules.map((s) => (
              <button key={s.id} type="button" onClick={() => void openRoster(s.id)} className="w-full rounded-2xl border border-slate-100 bg-white px-4 py-3 text-left shadow-sm">
                <div className="flex items-center gap-2">
                  <span className="text-[12.5px] font-semibold text-slate-700">{s.class_name}</span>
                  <span className="ml-auto text-[10px] text-slate-400">{s.course_name}</span>
                </div>
                <div className="mt-1 text-[11px] text-slate-500">
                  {formatWhen(s.startAt ?? s.start_at)} · {s.room ?? '待定'}
                </div>
              </button>
            ))}
            {!schedules.length ? <p className="py-8 text-center text-[11px] text-slate-400">暂无可点名课次</p> : null}
          </>
        ) : (
          <>
            <button type="button" className="text-[11px] text-brand-600" onClick={() => { setActive(null); setRoster(null); }}>← 返回课次</button>
            <div className="rounded-2xl border border-slate-100 bg-white p-4">
              <div className="mb-2 flex items-center">
                <span className="text-[12px] font-semibold text-slate-700">点名名单</span>
                <span className="ml-auto text-[10px] text-slate-400">{roster?.items?.length ?? 0} 人</span>
              </div>
              <div className="divide-y divide-slate-50">
                {(roster?.items ?? []).map((st) => (
                  <div key={st.student_id} className="flex items-center gap-2 py-2.5">
                    <div className="min-w-0 flex-1">
                      <div className="text-[12px] text-slate-700">{st.name}</div>
                      <div className="text-[10px] text-slate-400">剩余 {st.remaining_lessons ?? '—'} 课时</div>
                    </div>
                    <div className="flex gap-1">
                      {(['present', 'leave', 'absent'] as const).map((x) => (
                        <button
                          key={x}
                          type="button"
                          onClick={() => mark(st.student_id, x)}
                          className={`rounded-lg px-2 py-1 text-[10px] ${(marks[st.student_id] ?? st.attendance_status) === x ? 'bg-brand-600 text-white' : 'bg-slate-100 text-slate-500'}`}
                        >
                          {x === 'present' ? '到场' : x === 'leave' ? '请假' : '缺席'}
                        </button>
                      ))}
                      <button type="button" onClick={() => void openCheckin(st.student_id, st.name)} className="rounded-lg bg-sky-50 px-2 py-1 text-[10px] text-sky-600">
                        签到码
                      </button>
                    </div>
                  </div>
                ))}
              </div>
              {msg ? <p className="mt-2 text-[10.5px] text-emerald-600">{msg}</p> : null}
              <button type="button" onClick={() => void submit()} className="mt-3 w-full rounded-xl bg-brand-600 py-3 text-[13px] font-medium text-white">提交点名</button>
            </div>
          </>
        )}
        {msg && !active ? <p className="text-center text-[10.5px] text-emerald-600">{msg}</p> : null}
      </main>
      {checkin ? (
        <div className="fixed inset-0 z-30 flex items-center justify-center bg-slate-900/40 px-6" onClick={() => setCheckin(null)}>
          <div className="w-full max-w-[300px] rounded-2xl bg-white p-4 text-center shadow-xl" onClick={(e) => e.stopPropagation()}>
            <div className="text-[13px] font-semibold text-slate-700">{checkin.name} 的签到码</div>
            <p className="mt-0.5 text-[10.5px] text-slate-400">家长扫码可自助签到/签退，并触达到校通知</p>
            <div className="mx-auto mt-2 w-[200px] [&>svg]:h-full [&>svg]:w-full" dangerouslySetInnerHTML={{ __html: checkin.qr }} />
            <div className="mt-2 break-all rounded-lg bg-slate-50 px-2 py-1.5 text-[9.5px] text-slate-500">{checkin.url}</div>
            <div className="mt-3 flex gap-2">
              <a href={checkin.url} target="_blank" rel="noreferrer" className="flex-1 rounded-xl bg-brand-600 py-2 text-[11.5px] text-white">打开签到页</a>
              <button type="button" className="rounded-xl bg-slate-100 px-3 py-2 text-[11.5px] text-slate-600" onClick={() => setCheckin(null)}>关闭</button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function Center({ children }: { children: React.ReactNode }) {
  return <div className="flex min-h-screen items-center justify-center bg-slate-50 px-6">{children}</div>;
}
