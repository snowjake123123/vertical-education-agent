import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, type AuthInfo } from '../api';
import Icon from './Icon';
import { SCOPE_LABELS, type Scope } from '@va/shared';

const TABS = [
  { key: 'leads', label: '线索', icon: 'users' },
  { key: 'trials', label: '试听', icon: 'calendar' },
  { key: 'students', label: '学员', icon: 'target' },
  { key: 'attendance', label: '考勤', icon: 'calendar' },
  { key: 'lessons', label: '课消', icon: 'clock' },
  { key: 'finance_bills', label: '应收', icon: 'chart' },
  { key: 'payments', label: '收款', icon: 'arrow' },
  { key: 'contracts', label: '合同', icon: 'shield' },
  { key: 'courses', label: '课程', icon: 'database' },
  { key: 'schedules', label: '排课', icon: 'clock' },
  { key: 'comments', label: '点评', icon: 'chat' },
  { key: 'tasks', label: '任务', icon: 'task' },
  { key: 'notifications', label: '通知', icon: 'bell' },
  { key: 'reports', label: '报表', icon: 'chart' },
  { key: 'members', label: '成员', icon: 'building' },
  { key: 'audit', label: '审计', icon: 'shield' },
  { key: 'permissions', label: '权限', icon: 'lock' },
] as const;

type TabKey = (typeof TABS)[number]['key'];

function fmt(v: any, key: string) {
  if (v === null || v === undefined || v === '') return '—';
  if (typeof v === 'boolean') return v ? '✓' : '—';
  if (
    ['createdAt', 'scheduledAt', 'dueAt', 'nextFollowAt', 'startAt', 'endAt', 'lastLoginAt', 'readAt', 'periodStart', 'periodEnd', 'classDate', 'expiresAt', 'dueDate', 'paidAt', 'signedAt'].includes(key)
  ) {
    const d = new Date(v);
    if (Number.isNaN(d.getTime())) return String(v);
    return new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'Asia/Shanghai',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(d);
  }
  if (key === 'balance') return `¥${Number(v).toLocaleString('zh-CN')}`;
  if (key === 'price' || key === 'revenue') return `¥${Number(v).toLocaleString('zh-CN')}`;
  if (['amountDue', 'amountPaid', 'outstanding', 'amount', 'totalAmount'].includes(key)) {
    return `¥${Number(v).toLocaleString('zh-CN')}`;
  }
  return String(v);
}

interface Props {
  open: boolean;
  auth: AuthInfo;
  onClose: () => void;
  onSend: (text: string) => void;
}

export default function DataPanel({ open, auth, onClose, onSend }: Props) {
  const [tab, setTab] = useState<TabKey>('leads');
  const [page, setPage] = useState(1);
  const [keyword, setKeyword] = useState('');
  const [decision, setDecision] = useState('');

  useEffect(() => {
    setPage(1);
    setKeyword('');
  }, [tab]);

  const query = useQuery({
    queryKey: ['view', tab, page, keyword, decision, auth.token],
    queryFn: () =>
      api.view(tab, {
        page,
        pageSize: tab === 'permissions' ? 10 : 12,
        ...(keyword ? { keyword } : {}),
        ...(tab === 'audit' && decision ? { decision } : {}),
      }),
    enabled: open,
    retry: false,
  });

  const data = query.data;
  const isPerm = tab === 'permissions';
  const isAudit = tab === 'audit';

  return (
    <>
      {open ? <div className="fixed inset-0 z-40 bg-slate-900/25 backdrop-blur-sm" onClick={onClose} /> : null}
      <aside
        className={`fixed inset-y-0 right-0 z-50 flex w-full max-w-[600px] flex-col border-l border-white/70 bg-white/95 shadow-soft backdrop-blur-xl transition-transform duration-200 ${
          open ? 'translate-x-0' : 'translate-x-full'
        }`}
      >
        <div className="flex items-center gap-2 px-5 pb-3 pt-5">
          <div>
            <h3 className="text-[15px] font-semibold text-slate-800">底层数据视图</h3>
            <p className="text-[10.5px] text-slate-400">
              {auth.org.name} · {SCOPE_LABELS[auth.user.scope as Scope] ?? auth.user.scope} · 只读，手机号已脱敏
            </p>
          </div>
          <button type="button" className="ml-auto rounded-lg p-1.5 text-slate-400 hover:bg-slate-100" onClick={onClose}>
            <Icon name="x" />
          </button>
        </div>

        <div className="flex gap-1 overflow-x-auto border-b border-slate-100 px-4 pb-2 no-scrollbar">
          {TABS.map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => setTab(t.key)}
              className={`flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11.5px] font-medium transition ${
                tab === t.key ? 'bg-brand-50 text-brand-700' : 'text-slate-500 hover:bg-slate-50'
              }`}
            >
              <Icon name={t.icon} className="h-3.5 w-3.5" />
              {t.label}
            </button>
          ))}
        </div>

        {!isPerm ? (
          <div className="flex items-center gap-2 px-4 py-2.5">
            <div className="relative flex-1">
              <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-300">
                <Icon name="search" className="h-3.5 w-3.5" />
              </span>
              <input
                value={keyword}
                onChange={(e) => {
                  setKeyword(e.target.value);
                  setPage(1);
                }}
                placeholder={isAudit ? '搜索 action，如 report / task' : '搜索姓名或手机号'}
                className="field !py-1.5 !pl-8 !text-[11.5px]"
              />
            </div>
            {isAudit ? (
              <select
                value={decision}
                onChange={(e) => {
                  setDecision(e.target.value);
                  setPage(1);
                }}
                className="field !w-auto !py-1.5 !text-[11.5px]"
              >
                <option value="">全部结果</option>
                <option value="allow">allow</option>
                <option value="deny">deny</option>
              </select>
            ) : null}
            {tab === 'audit' || tab === 'reports' ? (
              <button
                type="button"
                className="btn-ghost !px-2 !py-1.5 !text-[10.5px]"
                title="导出 CSV"
                onClick={() => {
                  const path =
                    tab === 'audit' ? '/api/audit/export.csv' : '/api/reports/export.csv?period=month';
                  void api
                    .download(path, tab === 'audit' ? 'audit-log.csv' : 'report-month.csv')
                    .catch((err) => window.alert((err as Error).message));
                }}
              >
                导出
              </button>
            ) : null}
            <button
              type="button"
              className="btn-ghost !p-2"
              onClick={() => query.refetch()}
              title="刷新"
            >
              <Icon name="refresh" className="h-3.5 w-3.5" />
            </button>
          </div>
        ) : (
          <div className="px-4 py-2.5 text-[10.5px] text-slate-400">
            角色 × 权限矩阵（数据库 role_permission 实时读取）。高亮行为当前身份。
          </div>
        )}

        <div className="min-h-0 flex-1 overflow-auto px-4 pb-3">
          {query.isLoading ? (
            <div className="flex h-40 items-center justify-center text-[12px] text-slate-400">加载中…</div>
          ) : query.isError ? (
            <div className="flex h-52 flex-col items-center justify-center gap-2 px-8 text-center">
              <span className="flex h-10 w-10 items-center justify-center rounded-full bg-rose-50 text-rose-500">
                <Icon name="lock" />
              </span>
              <p className="text-[12.5px] font-medium text-slate-700">无法查看这个视图</p>
              <p className="text-[11px] text-slate-400">{(query.error as Error).message}</p>
              <p className="text-[10.5px] text-slate-400">当前角色：{auth.user.roleName}；越权请求会在审计视图留痕。</p>
            </div>
          ) : !data?.rows?.length ? (
            <div className="flex h-40 items-center justify-center text-[12px] text-slate-400">暂无数据</div>
          ) : isPerm ? (
            <div className="overflow-x-auto rounded-xl border border-slate-100">
              <table className="min-w-full border-collapse text-[10.5px]">
                <thead>
                  <tr className="bg-slate-50 text-slate-500">
                    {data.columns.map((c, i) => (
                      <th
                        key={c.key}
                        className={`whitespace-nowrap px-2 py-2 text-left font-medium ${
                          i === 0 ? 'sticky left-0 z-10 bg-slate-50' : ''
                        }`}
                      >
                        {c.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.rows.map((r: any) => (
                    <tr key={r.id} className={r.current ? 'bg-brand-50/70' : 'border-t border-slate-100'}>
                      {data.columns.map((c, i) => (
                        <td
                          key={c.key}
                          className={`whitespace-nowrap px-2 py-2 ${
                            i === 0 ? 'sticky left-0 z-10 bg-inherit font-medium text-slate-700' : 'text-slate-500'
                          }`}
                        >
                          {i === 0 ? (
                            <span className="flex items-center gap-1">
                              {r.roleName}
                              {r.current ? <span className="pill bg-brand-600 text-[9px] text-white">当前</span> : null}
                            </span>
                          ) : r[c.key] ? (
                            <span className="text-emerald-600">✓</span>
                          ) : (
                            <span className="text-slate-200">·</span>
                          )}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-slate-100">
              <table className="min-w-full border-collapse text-[11px]">
                <thead>
                  <tr className="bg-slate-50 text-slate-500">
                    {data.columns.map((c) => (
                      <th key={c.key} className="whitespace-nowrap px-2.5 py-2 text-left font-medium">
                        {c.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.rows.map((r: any) => (
                    <tr
                      key={r.id}
                      className={`border-t border-slate-100 transition ${
                        r._rowText ? 'cursor-pointer hover:bg-brand-50/40' : ''
                      }`}
                      onClick={() => {
                        if (r._rowText) {
                          onSend(r._rowText);
                          onClose();
                        }
                      }}
                      title={r._rowText ? `点击：${r._rowText}` : undefined}
                    >
                      {data.columns.map((c) => (
                        <td key={c.key} className="max-w-[180px] truncate whitespace-nowrap px-2.5 py-2 text-slate-600">
                          {c.key === 'decision' ? (
                            <span className={`pill ${r.decision === 'deny' ? 'bg-rose-50 text-rose-600' : 'bg-emerald-50 text-emerald-600'}`}>
                              {r.decision}
                            </span>
                          ) : c.key === 'overdue' && r.overdue ? (
                            <span className="pill bg-rose-50 text-rose-600">逾期</span>
                          ) : (
                            fmt(r[c.key], c.key)
                          )}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-slate-100 px-5 py-3 text-[11px] text-slate-400">
          <span>
            共 {data?.total ?? 0} 条 · 第 {data?.page ?? 1} 页
          </span>
          <div className="flex gap-1.5">
            <button
              type="button"
              className="btn-ghost !px-2.5 !py-1 !text-[11px]"
              disabled={(data?.page ?? 1) <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
            >
              上一页
            </button>
            <button
              type="button"
              className="btn-ghost !px-2.5 !py-1 !text-[11px]"
              disabled={((data?.page ?? 1) * (data?.pageSize ?? 12) >= (data?.total ?? 0))}
              onClick={() => setPage((p) => p + 1)}
            >
              下一页
            </button>
          </div>
        </div>
      </aside>
    </>
  );
}
