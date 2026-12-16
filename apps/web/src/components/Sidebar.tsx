import { QUICK_COMMANDS, ROLE_LABELS, SCOPE_LABELS, type RoleKey } from '@va/shared';
import Icon from './Icon';
import type { AuthInfo, SessionSummary } from '../api';

const ROLE_OPTIONS = [
  { value: 'consultant', label: '招生顾问 · 张三' },
  { value: 'consultant2', label: '招生顾问 · 李四' },
  { value: 'principal', label: '校长 · 王校长' },
  { value: 'admin', label: '机构管理员 · 赵敏' },
  { value: 'teacher', label: '老师 · 陈老师' },
  { value: 'parent', label: '家长 · 王女士' },
];

interface Props {
  auth: AuthInfo;
  ready: any;
  sessions: SessionSummary[];
  activeId: string | null;
  busy: boolean;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  onSelect: (id: string) => void;
  onRole: (value: string) => void;
  onNew: () => void;
  onSend: (text: string) => void;
  onDigest: () => void;
  onOpenViews: () => void;
  onReset: () => void;
  onLogout: () => void;
}

export default function Sidebar({
  auth,
  ready,
  sessions,
  activeId,
  busy,
  mobileOpen,
  onCloseMobile,
  onSelect,
  onRole,
  onNew,
  onSend,
  onDigest,
  onOpenViews,
  onReset,
  onLogout,
}: Props) {
  const roleKey = auth.user.roleKey as RoleKey;
  const quick = QUICK_COMMANDS[roleKey] ?? [];
  const currentValue = auth.user.id.endsWith('0204') ? 'consultant2' : roleKey;
  const llmEnabled = ready?.llm?.enabled;
  const modeLabel = llmEnabled ? `模型 ${ready?.llm?.model ?? ''}` : '规则模式';

  return (
    <>
      {mobileOpen ? (
        <div className="fixed inset-0 z-30 bg-slate-900/30 backdrop-blur-sm lg:hidden" onClick={onCloseMobile} />
      ) : null}
      <aside
        className={`fixed inset-y-0 left-0 z-40 flex w-[286px] shrink-0 flex-col border-r border-white/70 bg-white/80 backdrop-blur-xl transition-transform duration-200 lg:static lg:z-auto lg:translate-x-0 ${
          mobileOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="flex items-center gap-2.5 px-5 pb-4 pt-5">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-brand-600 to-sky-400 text-white shadow-soft">
            <Icon name="spark" className="h-4.5 w-4.5" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="truncate text-[14px] font-semibold tracking-tight text-slate-800">{auth.org.name}</div>
            <div className="text-[10.5px] text-slate-400">对话式招生与经营助手</div>
          </div>
          <button type="button" className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 lg:hidden" onClick={onCloseMobile}>
            <Icon name="x" />
          </button>
        </div>

        <div className="mx-4 rounded-2xl border border-slate-100 bg-gradient-to-br from-slate-50 to-white p-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-full bg-gradient-to-br from-brand-500 to-sky-400 text-xs font-semibold text-white">
              {auth.user.name.slice(0, 1)}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5">
                <span className="truncate text-[13px] font-semibold text-slate-800">{auth.user.name}</span>
                <span className="pill bg-brand-50 text-brand-600">{ROLE_LABELS[roleKey] ?? auth.user.roleName}</span>
              </div>
              <div className="text-[10.5px] text-slate-400">
                {auth.org.name} · {SCOPE_LABELS[auth.user.scope as never] ?? auth.user.scope}
              </div>
            </div>
          </div>
          <div className="relative mt-2.5">
            {auth.demo ? (
              <>
                <select
                  className="field !py-1.5 !text-[12px]"
                  value={currentValue}
                  disabled={busy}
                  onChange={(e) => onRole(e.target.value)}
                >
                  {ROLE_OPTIONS.map((r) => (
                    <option key={r.value} value={r.value}>
                      {r.label}
                    </option>
                  ))}
                </select>
                <div className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-slate-400">
                  <Icon name="chevronDown" className="h-3.5 w-3.5" />
                </div>
              </>
            ) : (
              <button
                type="button"
                onClick={onLogout}
                className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-slate-200 px-2 py-1.5 text-[11.5px] text-slate-500 transition hover:bg-slate-50"
              >
                <Icon name="logout" className="h-3.5 w-3.5" /> 退出登录
              </button>
            )}
          </div>
          <div className="mt-2 flex items-center gap-1.5 text-[10px] text-slate-400">
            <span className={`h-1.5 w-1.5 rounded-full ${llmEnabled ? 'bg-emerald-500' : 'bg-amber-400'}`} />
            {modeLabel}
            <span className="ml-auto rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[9px] text-slate-400">MVP</span>
          </div>
        </div>

        <div className="mt-4 flex items-center justify-between px-5">
          <span className="text-[10.5px] font-medium uppercase tracking-wider text-slate-400">会话</span>
          <button type="button" onClick={onNew} disabled={busy} className="text-slate-400 transition hover:text-brand-600" title="新建对话">
            <Icon name="plus" className="h-4 w-4" />
          </button>
        </div>
        <div className="mt-1.5 max-h-[190px] space-y-0.5 overflow-y-auto px-3">
          {sessions.map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => onSelect(s.id)}
              className={`flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left transition ${
                activeId === s.id ? 'bg-brand-50 text-brand-700' : 'text-slate-600 hover:bg-slate-50'
              }`}
            >
              <Icon name={s.kind === 'inbox' ? 'inbox' : s.kind === 'task' ? 'task' : 'chat'} className="h-3.5 w-3.5 shrink-0" />
              <span className="min-w-0 flex-1 truncate text-[12px] font-medium">{s.title}</span>
              {s.kind === 'task' ? <span className="pill bg-amber-50 text-[9px] text-amber-600">任务</span> : null}
            </button>
          ))}
          {!sessions.length ? <div className="px-3 py-4 text-center text-[11px] text-slate-400">暂无会话</div> : null}
        </div>

        <div className="mt-4 px-5">
          <span className="text-[10.5px] font-medium uppercase tracking-wider text-slate-400">快捷指令</span>
        </div>
        <div className="mt-1.5 flex flex-wrap gap-1.5 overflow-y-auto px-4 pb-2">
          {quick.map((q) => (
            <button
              key={q.text}
              type="button"
              className="chip !text-[11px]"
              disabled={busy}
              onClick={() => {
                onSend(q.text);
                onCloseMobile();
              }}
            >
              {q.label}
            </button>
          ))}
        </div>

        <div className="mt-auto border-t border-slate-100 p-4">
          <div className="grid grid-cols-2 gap-2">
            <button type="button" className="btn-ghost !justify-start !px-2.5 !py-2 !text-[11.5px]" onClick={onOpenViews}>
              <Icon name="database" className="h-3.5 w-3.5" /> 数据视图
            </button>
            {roleKey !== 'parent' ? (
              <button type="button" className="btn-ghost !justify-start !px-2.5 !py-2 !text-[11.5px]" onClick={onDigest} disabled={busy}>
                <Icon name="inbox" className="h-3.5 w-3.5" /> 今日待办
              </button>
            ) : null}
          </div>
          {auth.demo ? (
            <button
              type="button"
              className="mt-2 flex w-full items-center justify-center gap-1 rounded-xl px-2 py-1.5 text-[10.5px] text-slate-400 transition hover:bg-rose-50 hover:text-rose-500 disabled:opacity-50"
              onClick={onReset}
              disabled={busy}
            >
              <Icon name="refresh" className="h-3 w-3" /> 重置演示数据
            </button>
          ) : null}        </div>
      </aside>
    </>
  );
}
