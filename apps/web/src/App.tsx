import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Card, CardAction } from '@va/shared';
import { QUICK_COMMANDS, ROLE_LABELS, SCOPE_LABELS, type RoleKey } from '@va/shared';
import {
  ApiError,
  api,
  loadAuth,
  saveAuth,
  streamMessage,
  type AuthInfo,
  type ChatMessage,
  type NotificationItem,
  type SessionSummary,
} from './api';
import Sidebar from './components/Sidebar';
import Composer from './components/Composer';
import CardView from './components/cards';
import DataPanel from './components/DataPanel';
import SettingsPanel from './components/SettingsPanel';
import OpsPanel from './components/OpsPanel';
import Icon from './components/Icon';
import { LangToggle, useI18n } from './i18n';

const DEMO_ACCOUNTS: Array<{ key: string; roleKey: RoleKey; userId?: string; name: string; desc: string }> = [
  { key: 'admin', roleKey: 'admin', name: '赵敏', desc: '全机构数据 · 权限与审计' },
  { key: 'principal', roleKey: 'principal', name: '王校长', desc: '所辖校区 · 经营报表与任务分派' },
  { key: 'consultant', roleKey: 'consultant', name: '张三', desc: '本人线索 · 试听登记与跟进' },
  { key: 'consultant2', roleKey: 'consultant', userId: '00000000-0000-0000-0000-000000000204', name: '李四', desc: '本人线索 · 公海认领' },
  { key: 'teacher', roleKey: 'teacher', name: '陈老师', desc: '任教班级 · 学员与试听' },
  { key: 'parent', roleKey: 'parent', name: '王女士', desc: '仅本人子女 · 课程与试听' },
];

interface StreamingState {
  text: string;
  cards: Card[];
  mode?: string;
}

interface Toast {
  type: 'ok' | 'error';
  text: string;
}

function newClientMsgId() {
  return `c_${crypto.randomUUID()}`;
}

function fmtTime(iso: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(d);
}

export default function App() {
  const { t } = useI18n();
  const [auth, setAuth] = useState<AuthInfo | null>(() => loadAuth());
  const [ready, setReady] = useState<any>(null);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [streaming, setStreaming] = useState<StreamingState | null>(null);
  const [busy, setBusy] = useState(false);
  const [loadingMsg, setLoadingMsg] = useState(false);
  const [viewsOpen, setViewsOpen] = useState(false);
  const [opsOpen, setOpsOpen] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [toast, setToast] = useState<Toast | null>(null);
  const [loginBusy, setLoginBusy] = useState<string | null>(null);
  const [loginTab, setLoginTab] = useState<'account' | 'register' | 'demo'>('account');
  const [loginForm, setLoginForm] = useState({ phone: '13800000003', password: 'Demo123456', orgCode: '' });
  const [registerForm, setRegisterForm] = useState({
    orgName: '',
    name: '',
    phone: '',
    password: '',
    orgCode: '',
  });
  const [notifOpen, setNotifOpen] = useState(false);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [unread, setUnread] = useState(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const notifRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!notifOpen) return;
    const onPointerDown = (e: MouseEvent | TouchEvent) => {
      if (notifRef.current && !notifRef.current.contains(e.target as Node)) setNotifOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setNotifOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('touchstart', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('touchstart', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [notifOpen]);

  const bottomRef = useRef<HTMLDivElement>(null);
  const activeIdRef = useRef<string | null>(null);
  const toastTimer = useRef<number | null>(null);

  activeIdRef.current = activeId;

  const notify = useCallback((type: Toast['type'], text: string) => {
    setToast({ type, text });
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 3200);
  }, []);

  const logout = useCallback(() => {
    saveAuth(null);
    setAuth(null);
    setSessions([]);
    setMessages([]);
    setActiveId(null);
    setStreaming(null);
    setBusy(false);
  }, []);

  useEffect(() => {
    api
      .ready()
      .then(setReady)
      .catch(() => setReady({ status: 'unavailable', llm: { enabled: false } }));
  }, []);

  const loadMessages = useCallback(
    async (sessionId: string) => {
      setLoadingMsg(true);
      try {
        const res = await api.messages(sessionId);
        setMessages(res.items);
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          notify('error', '登录已过期，请重新选择身份');
          logout();
          return;
        }
        notify('error', (err as Error).message);
      } finally {
        setLoadingMsg(false);
      }
    },
    [logout, notify],
  );

  const selectSession = useCallback(
    (id: string) => {
      if (busy) {
        notify('error', '当前回复生成中，请稍候');
        return;
      }
      setActiveId(id);
      setMobileOpen(false);
      loadMessages(id);
    },
    [busy, loadMessages, notify],
  );

  const refreshSessions = useCallback(
    async (selectFirst = false) => {
      const res = await api.sessions();
      setSessions(res.items);
      if (selectFirst && res.items[0] && !activeIdRef.current) {
        setActiveId(res.items[0].id);
        await loadMessages(res.items[0].id);
      }
    },
    [loadMessages],
  );

  useEffect(() => {
    if (!auth) return;
    let cancelled = false;
    (async () => {
      try {
        await refreshSessions(true);
      } catch (err) {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 401) {
          notify('error', '登录已过期，请重新选择身份');
          logout();
        } else {
          notify('error', (err as Error).message || '服务连接失败');
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [auth, logout, notify, refreshSessions]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: 'end', behavior: streaming ? 'auto' : 'smooth' });
  }, [messages, streaming]);

  const applyAuth = useCallback(
    (info: AuthInfo, message: string) => {
      saveAuth(info);
      setMessages([]);
      setSessions([]);
      setActiveId(null);
      setAuth(info);
      notify('ok', message);
    },
    [notify],
  );

  const loginAccount = useCallback(async () => {
    if (!loginForm.phone || !loginForm.password) {
      notify('error', '请输入手机号和密码');
      return;
    }
    setLoginBusy('account');
    setBusy(true);
    try {
      const info = await api.login(loginForm.phone.trim(), loginForm.password, loginForm.orgCode.trim() || undefined);
      applyAuth(info, `欢迎回来，${info.user.name}（${info.user.roleName}）`);
    } catch (err) {
      notify('error', (err as Error).message || '登录失败');
    } finally {
      setLoginBusy(null);
      setBusy(false);
    }
  }, [applyAuth, loginForm, notify]);

  const registerAccount = useCallback(async () => {
    const { orgName, name, phone, password, orgCode } = registerForm;
    if (!orgName.trim() || !name.trim() || !phone.trim() || password.length < 8) {
      notify('error', '请填写机构名称、姓名、手机号，密码至少 8 位');
      return;
    }
    setLoginBusy('register');
    setBusy(true);
    try {
      const info = await api.register({
        orgName: orgName.trim(),
        name: name.trim(),
        phone: phone.trim(),
        password,
        ...(orgCode.trim() ? { orgCode: orgCode.trim() } : {}),
      });
      applyAuth(info, `机构已创建，欢迎 ${info.user.name}`);
    } catch (err) {
      notify('error', (err as Error).message || '注册失败');
    } finally {
      setLoginBusy(null);
      setBusy(false);
    }
  }, [applyAuth, notify, registerForm]);

  const refreshNotifications = useCallback(async () => {
    if (!auth) return;
    try {
      const res = await api.notifications();
      setNotifications(res.items);
      setUnread(res.unread);
    } catch {
      /* 通知失败不打扰主流程 */
    }
  }, [auth]);

  useEffect(() => {
    if (!auth) {
      setNotifications([]);
      setUnread(0);
      return;
    }
    void refreshNotifications();
    const timer = window.setInterval(() => void refreshNotifications(), 30000);
    return () => window.clearInterval(timer);
  }, [auth, refreshNotifications]);

  const readNotification = useCallback(
    async (item: NotificationItem) => {
      try {
        if (item.status !== 'read') {
          await api.readNotification(item.id);
          setNotifications((list) => list.map((n) => (n.id === item.id ? { ...n, status: 'read' } : n)));
          setUnread((n) => Math.max(0, n - 1));
        }
      } catch (err) {
        notify('error', (err as Error).message);
      }
    },
    [notify],
  );

  const readAllNotifications = useCallback(async () => {
    try {
      await api.readAllNotifications();
      setNotifications((list) => list.map((n) => ({ ...n, status: 'read' })));
      setUnread(0);
    } catch (err) {
      notify('error', (err as Error).message);
    }
  }, [notify]);

  const login = useCallback(
    async (key: string) => {
      const account = DEMO_ACCOUNTS.find((a) => a.key === key) ?? DEMO_ACCOUNTS[0];
      setLoginBusy(key);
      setBusy(true);
      try {
        const info = await api.demoLogin(account.roleKey, account.userId);
        applyAuth(info, `已切换为${info.user.name}（${info.user.roleName}）`);
      } catch (err) {
        notify('error', (err as Error).message || '登录失败');
      } finally {
        setLoginBusy(null);
        setBusy(false);
      }
    },
    [applyAuth, notify],
  );

  const newestSession = useCallback(async (): Promise<string> => {
    const s = await api.createSession('临时查询');
    setSessions((prev) => [
      { ...s, kind: 'adhoc' as const, taskId: null },
      ...prev.filter((x) => x.id !== s.id),
    ]);
    setActiveId(s.id);
    setMessages([]);
    return s.id;
  }, []);

  const send = useCallback(
    async (text: string, sessionOverride?: string) => {
      const value = text.trim();
      if (!value) return;
      if (busy) {
        notify('error', '当前回复生成中，请稍候');
        return;
      }
      if (!auth) return;
      setBusy(true);
      setMobileOpen(false);

      const clientMsgId = newClientMsgId();
      const optimistic: ChatMessage = {
        id: clientMsgId,
        role: 'user',
        content: value,
        cards: [],
        toolCalls: [],
        createdAt: new Date().toISOString(),
        clientMsgId,
      };
      setMessages((prev) => [...prev, optimistic]);
      setStreaming({ text: '', cards: [] });

      try {
        const sessionId = sessionOverride ?? activeIdRef.current ?? (await newestSession());
        await streamMessage(sessionId, value, clientMsgId, (ev) => {
          if (sessionId !== activeIdRef.current) return;
          if (ev.event === 'message.delta') {
            setStreaming((prev) => ({ text: (prev?.text ?? '') + (ev.data?.text ?? ''), cards: prev?.cards ?? [] }));
          } else if (ev.event === 'card') {
            const card = ev.data as Card;
            setStreaming((prev) => ({ text: prev?.text ?? '', cards: [...(prev?.cards ?? []), card], mode: prev?.mode }));
          } else if (ev.event === 'run.started') {
            setStreaming((prev) => ({ text: prev?.text ?? '', cards: prev?.cards ?? [], mode: ev.data?.mode }));
          } else if (ev.event === 'run.finished') {
            setStreaming((prev) => {
              if (prev) {
                setMessages((list) => [
                  ...list,
                  {
                    id: ev.data?.messageId ?? `a_${clientMsgId}`,
                    role: 'assistant',
                    content: prev.text,
                    cards: prev.cards,
                    toolCalls: [],
                    createdAt: new Date().toISOString(),
                  },
                ]);
              }
              return null;
            });
            if (ev.data?.mode === 'rule_fallback') notify('error', '模型不可用，本次回复已降级为规则模式');
          } else if (ev.event === 'error') {
            setStreaming(null);
            notify('error', ev.data?.message ?? '处理失败');
            setMessages((list) => [
              ...list,
              {
                id: `err_${clientMsgId}`,
                role: 'assistant',
                content: `处理失败：${ev.data?.message ?? '未知错误'}`,
                cards: [],
                toolCalls: [],
                createdAt: new Date().toISOString(),
              },
            ]);
          }
        });
        setStreaming(null);
        await refreshSessions().catch(() => undefined);
      } catch (err) {
        setStreaming(null);
        if (err instanceof ApiError && err.status === 401) {
          notify('error', '登录已过期，请重新选择身份');
          logout();
        } else {
          notify('error', (err as Error).message || '发送失败');
          setMessages((list) => [
            ...list,
            {
              id: `err_${clientMsgId}`,
              role: 'assistant',
              content: `发送失败：${(err as Error).message}`,
              cards: [],
              toolCalls: [],
              createdAt: new Date().toISOString(),
            },
          ]);
        }
      } finally {
        setBusy(false);
        setStreaming(null);
      }
    },
    [auth, busy, logout, newestSession, notify, refreshSessions],
  );

  const onCardAction = useCallback(
    async (action: CardAction) => {
      if (action.kind === 'reply') {
        if (action.payload?.text) send(action.payload.text);
        return;
      }
      if (action.kind === 'link') {
        const url = action.payload?.url;
        if (!url) return;
        try {
          await navigator.clipboard.writeText(url);
          notify('ok', '邀约链接已复制');
        } catch {
          notify('error', '复制失败，请手动选中链接');
        }
        return;
      }
      const actionId = action.payload?.actionId;
      if (!actionId) return;
      if (busy) return;
      setBusy(true);
      try {
        if (action.kind === 'confirm') {
          const res = await api.confirm(actionId);
          notify('ok', res.replay ? '该确认单已执行过，结果已返回' : '已确认并执行，数据已写入');
        } else {
          const res = await api.cancel(actionId);
          notify('ok', res.status === 'cancelled' ? '已取消，本次未写入业务数据' : '该确认单已失效');
        }
        if (activeIdRef.current) await loadMessages(activeIdRef.current);
        await refreshSessions().catch(() => undefined);
      } catch (err) {
        notify('error', (err as Error).message || '操作失败');
      } finally {
        setBusy(false);
      }
    },
    [busy, loadMessages, notify, refreshSessions, send],
  );

  const runDigest = useCallback(async () => {
    if (busy || !auth) return;
    setBusy(true);
    try {
      const res = await api.digest();
      if (res.skipped) {
        notify('ok', '今天没有需要推送的待办');
      } else {
        notify('ok', '已生成今日待办卡片');
      }
      const list = await api.sessions();
      setSessions(list.items);
      const inbox = list.items.find((s) => s.kind === 'inbox');
      if (inbox) {
        setActiveId(inbox.id);
        await loadMessages(inbox.id);
      }
    } catch (err) {
      notify('error', (err as Error).message || '待办推送失败');
    } finally {
      setBusy(false);
    }
  }, [auth, busy, loadMessages, notify]);

  const resetDemo = useCallback(async () => {
    if (!window.confirm('将清空并重新导入演示数据，当前会话记录会丢失。确定继续吗？')) return;
    setBusy(true);
    try {
      await api.reset();
      saveAuth(null);
      setAuth(null);
      setSessions([]);
      setMessages([]);
      setActiveId(null);
      notify('ok', '演示数据已重置，请重新选择身份进入');
    } catch (err) {
      notify('error', (err as Error).message || '重置失败');
    } finally {
      setBusy(false);
    }
  }, [notify]);

  const onRoleChange = useCallback(
    (value: string) => {
      if (busy) return;
      login(value);
    },
    [busy, login],
  );

  const onNewSession = useCallback(async () => {
    if (busy) return;
    try {
      setBusy(true);
      await newestSession();
    } catch (err) {
      notify('error', (err as Error).message || '新建会话失败');
    } finally {
      setBusy(false);
    }
  }, [busy, newestSession, notify]);

  const currentSession = useMemo(() => sessions.find((s) => s.id === activeId) ?? null, [sessions, activeId]);

  if (!auth) {
    return (
      <div className="relative flex min-h-full items-center justify-center px-4 py-10">
        <div className="pointer-events-none absolute inset-0 overflow-hidden">
          <div className="absolute -left-20 top-10 h-72 w-72 rounded-full bg-brand-200/40 blur-3xl" />
          <div className="absolute -right-24 bottom-0 h-80 w-80 rounded-full bg-emerald-200/40 blur-3xl" />
        </div>
        <div className="relative w-full max-w-3xl animate-fadeUp">
          <div className="mb-3 flex justify-end">
            <LangToggle />
          </div>
          <div className="mb-7 text-center">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-brand-600 to-sky-400 text-white shadow-soft">
              <Icon name="spark" className="h-6 w-6" />
            </div>
            <h1 className="mt-4 text-[24px] font-semibold tracking-tight text-slate-800">{t('app.name')}</h1>
            <p className="mt-1.5 text-[12.5px] text-slate-500">{t('login.subtitle')}</p>
            <div className="mt-3 flex flex-wrap items-center justify-center gap-2 text-[10.5px] text-slate-400">
              <span className="pill border border-white bg-white/80 text-slate-500">
                <span className={`mr-1 h-1.5 w-1.5 rounded-full ${ready?.llm?.enabled ? 'bg-emerald-500' : 'bg-amber-400'}`} />
                {ready?.llm?.enabled ? `模型 ${ready?.llm?.model ?? ''}` : '规则模式（无需 API Key）'}
              </span>
              <span className="pill border border-white bg-white/80 text-slate-500">数据库：{ready?.db === 'ok' ? '已连接' : '连接中'}</span>
              <span className="pill border border-white bg-white/80 text-slate-500">演示数据：8 线索 / 4 试听 / 3 学员 / 2 排课</span>
            </div>
          </div>

          <div className="panel p-5">
            <div className="mb-4 flex gap-1 rounded-xl bg-slate-100/70 p-1">
              {[
                { key: 'account', label: t('login.tabAccount') },
                { key: 'register', label: t('login.tabRegister') },
                { key: 'demo', label: t('login.tabDemo') },
              ].map((t) => (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => setLoginTab(t.key as typeof loginTab)}
                  className={`flex-1 rounded-lg px-3 py-1.5 text-[12px] font-medium transition ${
                    loginTab === t.key ? 'bg-white text-brand-700 shadow-sm' : 'text-slate-500 hover:text-slate-700'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            {loginTab === 'account' ? (
              <div className="space-y-3">
                <div>
                  <label className="mb-1 block text-[11px] text-slate-500">{t('login.phone')}</label>
                  <input
                    className="field"
                    value={loginForm.phone}
                    onChange={(e) => setLoginForm({ ...loginForm, phone: e.target.value })}
                    placeholder={t('login.phonePlaceholder')}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-slate-500">{t('login.password')}</label>
                  <input
                    type="password"
                    className="field"
                    value={loginForm.password}
                    onChange={(e) => setLoginForm({ ...loginForm, password: e.target.value })}
                    onKeyDown={(e) => e.key === 'Enter' && loginAccount()}
                    placeholder={t('login.passwordPlaceholder')}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-slate-500">{t('login.orgCode')}</label>
                  <input
                    className="field"
                    value={loginForm.orgCode}
                    onChange={(e) => setLoginForm({ ...loginForm, orgCode: e.target.value })}
                    placeholder={t('login.orgCodePlaceholder')}
                  />
                </div>
                <button type="button" className="btn-primary w-full !py-2.5" disabled={Boolean(loginBusy)} onClick={loginAccount}>
                  {loginBusy === 'account' ? t('login.submitting') : t('login.submit')}
                </button>
                <p className="text-center text-[10.5px] text-slate-400">{t('login.demoHint')}</p>
              </div>
            ) : null}

            {loginTab === 'register' ? (
              <div className="space-y-3">
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-[11px] text-slate-500">机构名称</label>
                    <input
                      className="field"
                      value={registerForm.orgName}
                      onChange={(e) => setRegisterForm({ ...registerForm, orgName: e.target.value })}
                      placeholder="例如 启明教育"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-slate-500">机构编码（可选）</label>
                    <input
                      className="field"
                      value={registerForm.orgCode}
                      onChange={(e) => setRegisterForm({ ...registerForm, orgCode: e.target.value })}
                      placeholder="小写字母/数字/短横线"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-slate-500">管理员姓名</label>
                    <input
                      className="field"
                      value={registerForm.name}
                      onChange={(e) => setRegisterForm({ ...registerForm, name: e.target.value })}
                      placeholder="您的姓名"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-slate-500">手机号</label>
                    <input
                      className="field"
                      value={registerForm.phone}
                      onChange={(e) => setRegisterForm({ ...registerForm, phone: e.target.value })}
                      placeholder="11 位手机号"
                    />
                  </div>
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-slate-500">登录密码（至少 8 位）</label>
                  <input
                    type="password"
                    className="field"
                    value={registerForm.password}
                    onChange={(e) => setRegisterForm({ ...registerForm, password: e.target.value })}
                    placeholder="设置登录密码"
                  />
                </div>
                <button
                  type="button"
                  className="btn-primary w-full !py-2.5"
                  disabled={Boolean(loginBusy)}
                  onClick={registerAccount}
                >
                  {loginBusy === 'register' ? '创建中…' : '创建机构并进入'}
                </button>
                <p className="text-center text-[10.5px] text-slate-400">
                  注册后自动创建机构、主校区与管理员账号，数据按机构隔离
                </p>
              </div>
            ) : null}

            {loginTab === 'demo' ? (
              <>
                <div className="mb-3 flex items-center justify-between">
                  <h2 className="text-[13px] font-semibold text-slate-700">选择演示身份进入</h2>
                  <span className="text-[10.5px] text-slate-400">不同角色的数据范围与指令不同</span>
                </div>
                <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                  {DEMO_ACCOUNTS.map((a) => (
                    <button
                      key={a.key}
                      type="button"
                      disabled={Boolean(loginBusy)}
                      onClick={() => login(a.key)}
                      className="group flex items-start gap-3 rounded-xl border border-slate-200 bg-white px-3 py-3 text-left transition hover:-translate-y-0.5 hover:border-brand-200 hover:shadow-card disabled:opacity-60"
                    >
                      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-brand-100 to-sky-50 text-[12px] font-semibold text-brand-700">
                        {a.name.slice(0, 1)}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5">
                          <span className="text-[13px] font-semibold text-slate-800">{a.name}</span>
                          <span className="pill bg-brand-50 text-[10px] text-brand-600">{ROLE_LABELS[a.roleKey]}</span>
                        </span>
                        <span className="mt-0.5 block text-[10.5px] leading-relaxed text-slate-400">{a.desc}</span>
                      </span>
                      {loginBusy === a.key ? (
                        <span className="mt-2 h-3.5 w-3.5 animate-spin rounded-full border-2 border-brand-200 border-t-brand-600" />
                      ) : (
                        <Icon name="arrow" className="mt-2 h-3.5 w-3.5 text-slate-300 transition group-hover:text-brand-500" />
                      )}
                    </button>
                  ))}
                </div>
                <p className="mt-4 text-center text-[10.5px] leading-relaxed text-slate-400">
                  演示登录同样签发 JWT · 数据范围由服务端作用域过滤，越权请求会被拦截并写审计
                </p>
              </>
            ) : null}
          </div>
        </div>
        {toast ? <ToastView toast={toast} /> : null}
      </div>
    );
  }

  const roleKey = auth.user.roleKey as RoleKey;
  const quick = QUICK_COMMANDS[roleKey] ?? [];
  const modeBadge = ready?.llm?.enabled ? `模型模式 · ${ready?.llm?.model ?? ''}` : '规则模式';

  return (
    <div className="flex h-dvh max-h-dvh flex-col overflow-hidden lg:flex-row">
      <Sidebar
        auth={auth}
        ready={ready}
        sessions={sessions}
        activeId={activeId}
        busy={busy}
        mobileOpen={mobileOpen}
        onCloseMobile={() => setMobileOpen(false)}
        onSelect={selectSession}
        onRole={onRoleChange}
        onNew={onNewSession}
        onSend={(text) => send(text)}
        onDigest={runDigest}
        onOpenViews={() => setViewsOpen(true)}
        onReset={resetDemo}
        onLogout={logout}
      />

      <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <header className="relative z-30 flex shrink-0 items-center gap-2 border-b border-white/70 bg-white/70 px-3 py-2.5 backdrop-blur-xl sm:gap-3 sm:px-6 sm:py-3">
          <button
            type="button"
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 lg:hidden"
            onClick={() => setMobileOpen(true)}
          >
            <Icon name="menu" />
          </button>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <h2 className="truncate text-[14px] font-semibold text-slate-800">{currentSession?.title ?? '对话'}</h2>
              {currentSession?.kind === 'task' ? <span className="pill bg-amber-50 text-amber-600">任务会话</span> : null}
            </div>
            <div className="truncate text-[10.5px] text-slate-400">
              {auth.user.name} · {ROLE_LABELS[roleKey] ?? auth.user.roleName} ·{' '}
              {SCOPE_LABELS[auth.user.scope as keyof typeof SCOPE_LABELS] ?? auth.user.scope} · {modeBadge}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1">
          <div className="relative" ref={notifRef}>
            <button
              type="button"
              onClick={() => {
                setNotifOpen((v) => !v);
                if (!notifOpen) void refreshNotifications();
              }}
              className="relative rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"
              title="站内通知"
              aria-label="站内通知"
            >
              <Icon name="bell" className="h-4 w-4" />
              {unread > 0 ? (
                <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-500 px-1 text-[9px] font-semibold text-white">
                  {unread > 99 ? '99+' : unread}
                </span>
              ) : null}
            </button>
            {notifOpen ? (
              <div className="fixed left-3 right-3 top-[4.25rem] z-[60] overflow-hidden rounded-2xl border border-slate-100 bg-white shadow-soft sm:absolute sm:left-auto sm:right-0 sm:top-full sm:mt-2 sm:w-[320px]">
                <div className="flex items-center justify-between border-b border-slate-100 px-3 py-2">
                  <span className="text-[12px] font-semibold text-slate-700">通知</span>
                  <button type="button" className="text-[10.5px] text-brand-600 hover:text-brand-700" onClick={readAllNotifications}>
                    全部已读
                  </button>
                </div>
                <div className="max-h-[360px] overflow-y-auto">
                  {notifications.length ? (
                    notifications.map((n) => (
                      <button
                        key={n.id}
                        type="button"
                        onClick={() => void readNotification(n)}
                        className={`block w-full border-b border-slate-50 px-3 py-2.5 text-left transition hover:bg-slate-50 ${
                          n.status === 'read' ? 'opacity-60' : ''
                        }`}
                      >
                        <div className="flex items-center gap-1.5">
                          <span className={`h-1.5 w-1.5 rounded-full ${n.status === 'read' ? 'bg-slate-300' : 'bg-rose-500'}`} />
                          <span className="text-[12px] font-medium text-slate-700">{n.title}</span>
                          <span className="ml-auto text-[9.5px] text-slate-400">{fmtTime(n.createdAt)}</span>
                        </div>
                        <div className="mt-0.5 line-clamp-2 text-[11px] leading-relaxed text-slate-500">{n.body}</div>
                      </button>
                    ))
                  ) : (
                    <div className="px-3 py-8 text-center text-[11.5px] text-slate-400">暂无通知</div>
                  )}
                </div>
              </div>
            ) : null}
          </div>
          <LangToggle className="mt-0.5" />
          {auth.permissions?.includes('report:read') || roleKey === 'admin' || roleKey === 'principal' ? (
            <button
              type="button"
              onClick={() => setOpsOpen(true)}
              className="btn-ghost shrink-0 !px-2 !py-1.5 !text-[11px] xl:!px-2.5"
              title="经营中心"
            >
              <Icon name="chart" className="h-3.5 w-3.5" /> <span className="hidden xl:inline">{t('nav.ops')}</span>
            </button>
          ) : null}
          {auth.permissions?.includes('org:manage') || roleKey === 'admin' ? (
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              className="btn-ghost shrink-0 !px-2 !py-1.5 !text-[11px] xl:!px-2.5"
              title="机构设置"
            >
              <Icon name="settings" className="h-3.5 w-3.5" /> <span className="hidden xl:inline">{t('nav.settings')}</span>
            </button>
          ) : null}
          {roleKey !== 'parent' ? (
            <button
              type="button"
              onClick={runDigest}
              disabled={busy}
              className="btn-ghost shrink-0 !px-2 !py-1.5 !text-[11px] xl:!px-2.5"
              title="生成今日待办"
            >
              <Icon name="inbox" className="h-3.5 w-3.5" /> <span className="hidden xl:inline">{t('nav.digest')}</span>
            </button>
          ) : null}
          {roleKey === 'parent' ? (
            <a href="/h5" className="btn-ghost shrink-0 !px-2 !py-1.5 !text-[11px] xl:!px-2.5" title="家长端 H5">
              <Icon name="users" className="h-3.5 w-3.5" /> <span className="hidden xl:inline">{t('nav.parent')}</span>
            </a>
          ) : null}
          {['teacher', 'principal', 'admin'].includes(roleKey) ? (
            <a href="/m" className="btn-ghost shrink-0 !px-2 !py-1.5 !text-[11px] xl:!px-2.5" title="老师移动端点名">
              <Icon name="users" className="h-3.5 w-3.5" /> <span className="hidden xl:inline">{t('nav.teacher')}</span>
            </a>
          ) : null}
          <button
            type="button"
            onClick={() => setViewsOpen(true)}
            className="btn-ghost shrink-0 !px-2 !py-1.5 !text-[11px] xl:!px-2.5"
            title="底层数据视图"
          >
            <Icon name="database" className="h-3.5 w-3.5" /> <span className="hidden xl:inline">{t('nav.views')}</span>
          </button>
          </div>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-3 py-4 sm:px-6">
          <div className="mx-auto flex max-w-3xl flex-col gap-4">
            {loadingMsg ? (
              <div className="py-10 text-center text-[12px] text-slate-400">{t('workbench.loading')}</div>
            ) : null}

            {!loadingMsg && !messages.length && !streaming ? (
              <WelcomeBlock
                roleKey={roleKey}
                roleName={auth.user.roleName}
                quick={quick}
                onPick={(text) => send(text)}
              />
            ) : null}

            {messages.map((m) => (
              <MessageBlock key={m.id} message={m} onAction={onCardAction} />
            ))}

            {streaming ? (
              <div className="flex gap-2.5">
                <Avatar role="assistant" />
                <div className="min-w-0 flex-1 space-y-2">
                  <div className="card-base px-4 py-3">
                    {streaming.text ? (
                      <p className={`whitespace-pre-wrap text-[13px] leading-relaxed text-slate-700 ${busy ? 'typing-cursor' : ''}`}>
                        {streaming.text}
                      </p>
                    ) : (
                      <p className="flex items-center gap-2 text-[12px] text-slate-400">
                        <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-brand-200 border-t-brand-600" />
                        正在理解你的指令并读取数据…
                      </p>
                    )}
                  </div>
                  {streaming.cards.map((c) => (
                    <CardView key={c.cardId} card={c} onAction={onCardAction} />
                  ))}
                </div>
              </div>
            ) : null}

            <div ref={bottomRef} className="h-1" />
          </div>
        </div>

        <Composer
          onSend={(text) => send(text)}
          busy={busy}
          placeholder={`输入指令，例如：${quick[0]?.label ?? '今天的课表'}`}
        />
      </main>

      <DataPanel open={viewsOpen} auth={auth} onClose={() => setViewsOpen(false)} onSend={(text) => send(text)} />
      <OpsPanel open={opsOpen} auth={auth} onClose={() => setOpsOpen(false)} notify={(type, text) => notify(type, text)} />
      <SettingsPanel
        open={settingsOpen}
        auth={auth}
        onClose={() => setSettingsOpen(false)}
        notify={(type, text) => notify(type, text)}
      />

      {toast ? <ToastView toast={toast} /> : null}
    </div>
  );
}

function Avatar({ role }: { role: 'user' | 'assistant' }) {
  if (role === 'user') {
    return (
      <div className="order-2 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-slate-200 text-[10px] font-semibold text-slate-600">
        我
      </div>
    );
  }
  return (
    <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-brand-600 to-sky-400 text-white">
      <Icon name="spark" className="h-3.5 w-3.5" />
    </div>
  );
}

function MessageBlock({ message, onAction }: { message: ChatMessage; onAction: (a: CardAction) => void }) {
  if (message.role === 'user') {
    return (
      <div className="flex items-start justify-end gap-2.5">
        <div className="max-w-[80%] break-words rounded-2xl rounded-tr-md bg-brand-600 px-3.5 py-2.5 text-[13px] leading-relaxed text-white shadow-sm">
          {message.content}
        </div>
        <Avatar role="user" />
      </div>
    );
  }
  return (
    <div className="flex gap-2.5">
      <Avatar role="assistant" />
      <div className="min-w-0 flex-1 space-y-2">
        <div className="flex items-baseline gap-2">
          <span className="text-[10.5px] font-medium text-slate-400">业务 Agent</span>
          <span className="text-[10px] text-slate-300">{fmtTime(message.createdAt)}</span>
        </div>
        {message.content ? (
          <p className="whitespace-pre-wrap break-words text-[13px] leading-relaxed text-slate-700">{message.content}</p>
        ) : null}
        {message.cards.map((c) => (
          <CardView key={c.cardId} card={c} onAction={onAction} />
        ))}
      </div>
    </div>
  );
}

function WelcomeBlock({
  roleKey,
  roleName,
  quick,
  onPick,
}: {
  roleKey: RoleKey;
  roleName: string;
  quick: { label: string; text: string }[];
  onPick: (text: string) => void;
}) {
  return (
    <div className="animate-fadeUp">
      <div className="mb-4 flex items-center gap-3">
        <span className="flex h-10 w-10 items-center justify-center rounded-2xl bg-gradient-to-br from-brand-600 to-sky-400 text-white shadow-soft">
          <Icon name="spark" className="h-5 w-5" />
        </span>
        <div>
          <h3 className="text-[15px] font-semibold text-slate-800">你好，我是启明教育的业务 Agent</h3>
          <p className="text-[11.5px] text-slate-400">
            当前身份：{roleName} · 我只会在你的数据范围内查询与写入，高风险操作会先请你确认
          </p>
        </div>
      </div>

      <div className="card-base p-4">
        <p className="text-[12.5px] leading-relaxed text-slate-600">
          你可以直接用自然语言安排招生工作，例如：登记试听并生成家长邀约链接、查看线索与家长画像、生成经营报表、分派任务。
          我会把结构化结果整理成卡片，并标注写入了哪张表、几条数据、是否已审计。
        </p>
        <div className="mt-3">
          <div className="mb-2 text-[10.5px] font-medium uppercase tracking-wider text-slate-400">试试这些指令</div>
          <div className="flex flex-wrap gap-1.5">
            {quick.map((q) => (
              <button key={q.text} type="button" className="chip" onClick={() => onPick(q.text)}>
                {q.label}
              </button>
            ))}
          </div>
        </div>
        <div className="mt-4 grid gap-2 sm:grid-cols-3">
          {[
            ['对话即操作', '一句话完成线索、试听、任务', 'spark'],
            ['数据可追溯', '卡片标注表名、条数与审计', 'database'],
            ['权限有边界', '越权请求拦截并留痕', 'shield'],
          ].map(([title, desc, icon]) => (
            <div key={title} className="rounded-xl border border-slate-100 bg-slate-50/60 px-3 py-2.5">
              <div className="flex items-center gap-1.5 text-[11.5px] font-medium text-slate-700">
                <Icon name={icon} className="h-3.5 w-3.5 text-brand-600" />
                {title}
              </div>
              <div className="mt-0.5 text-[10.5px] leading-relaxed text-slate-400">{desc}</div>
            </div>
          ))}
        </div>
        <div className="mt-3 flex items-center gap-1.5 text-[10px] text-slate-400">
          <Icon name="info" className="h-3 w-3" />
          {roleKey === 'parent'
            ? '家长身份只能查看本人子女的信息，机构经营数据不可见。'
            : '也可以点开左下角「数据视图」直接查看线索、试听、学员、任务、审计与权限。'}
        </div>
      </div>
    </div>
  );
}

function ToastView({ toast }: { toast: Toast }) {
  return (
    <div
      className={`fixed bottom-28 left-1/2 z-[70] max-w-[calc(100vw-2rem)] -translate-x-1/2 animate-fadeUp break-words rounded-xl px-3.5 py-2 text-center text-[12px] shadow-soft ${
        toast.type === 'ok' ? 'bg-slate-800 text-white' : 'bg-rose-600 text-white'
      }`}
    >
      {toast.text}
    </div>
  );
}
