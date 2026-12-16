import type { ReactNode } from 'react';
import type { Card, CardAction } from '@va/shared';
import Icon from './Icon';

function fmtDate(iso?: string | null) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(d);
}

function fmtDay(iso?: string | null) {
  if (!iso) return '—';
  const d = new Date(iso);
  return new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit' }).format(d);
}

function money(n: number) {
  return `¥${Number(n ?? 0).toLocaleString('zh-CN')}`;
}

const STATUS_COLOR: Record<string, string> = {
  new: 'bg-sky-50 text-sky-700 border-sky-100',
  contacted: 'bg-amber-50 text-amber-700 border-amber-100',
  trial_booked: 'bg-indigo-50 text-indigo-700 border-indigo-100',
  booked: 'bg-indigo-50 text-indigo-700 border-indigo-100',
  trial_done: 'bg-emerald-50 text-emerald-700 border-emerald-100',
  converted: 'bg-emerald-50 text-emerald-700 border-emerald-100',
  attended: 'bg-emerald-50 text-emerald-700 border-emerald-100',
  no_show: 'bg-rose-50 text-rose-700 border-rose-100',
  cancelled: 'bg-slate-100 text-slate-500 border-slate-200',
  lost: 'bg-slate-100 text-slate-500 border-slate-200',
  pending: 'bg-amber-50 text-amber-700 border-amber-100',
  in_progress: 'bg-sky-50 text-sky-700 border-sky-100',
  done: 'bg-emerald-50 text-emerald-700 border-emerald-100',
  active: 'bg-emerald-50 text-emerald-700 border-emerald-100',
};

function StatusPill({ status, label }: { status: string; label?: string }) {
  return (
    <span className={`pill border ${STATUS_COLOR[status] ?? 'border-slate-200 bg-slate-100 text-slate-600'}`}>
      {label ?? status}
    </span>
  );
}

function MetaFooter({ card }: { card: Card }) {
  const meta = card.meta;
  const tables = meta?.tables ?? [];
  const write = tables.filter((t) => t.op === 'write');
  const cache = tables.filter((t) => t.op === 'cache_write');
  const read = tables.filter((t) => t.op === 'read');
  const parts: string[] = [];
  if (write.length) parts.push(write.map((t) => `写入 ${t.table} ×${t.rows}`).join(' / '));
  if (cache.length) parts.push(cache.map((t) => `缓存写 ${t.table} ×${t.rows}`).join(' / '));
  if (read.length) parts.push(read.map((t) => `读取 ${t.table} ×${t.rows}`).join(' / '));
  if (!parts.length) parts.push('未写库');
  return (
    <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-slate-100 pt-2 text-[10.5px] text-slate-400">
      <span className={write.length ? 'text-emerald-600' : cache.length ? 'text-sky-600' : ''}>{parts.join(' · ')}</span>
      <span className="text-slate-300">|</span>
      <span className={meta?.audited ? 'text-emerald-600' : 'text-slate-400'}>
        {meta?.audited ? `已审计${meta.auditId ? ` #${meta.auditId}` : ''}` : '未审计'}
      </span>
      {meta?.mode ? (
        <>
          <span className="text-slate-300">|</span>
          <span>{meta.mode === 'confirm' ? '确认后执行' : meta.mode === 'digest' ? '每日推送' : meta.mode}</span>
        </>
      ) : null}
      {meta?.requestId ? <span className="ml-auto hidden font-mono text-[9.5px] text-slate-300 sm:inline">{meta.requestId.slice(-8)}</span> : null}
    </div>
  );
}

function Actions({ actions, onAction }: { actions?: CardAction[]; onAction: (a: CardAction) => void }) {
  if (!actions?.length) return null;
  return (
    <div className="mt-3 flex flex-wrap gap-2">
      {actions.map((a) => (
        <button
          key={a.id}
          type="button"
          onClick={() => onAction(a)}
          className={
            a.style === 'primary'
              ? 'btn-primary !px-3 !py-1.5 !text-xs'
              : a.id === 'no'
                ? 'rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-500 hover:bg-slate-50'
                : 'rounded-xl border border-brand-100 bg-brand-50 px-3 py-1.5 text-xs font-medium text-brand-700 hover:bg-brand-100'
          }
        >
          {a.label}
        </button>
      ))}
    </div>
  );
}

function CardShell({
  card,
  icon,
  tone = 'default',
  children,
}: {
  card: Card;
  icon: string;
  tone?: 'default' | 'success' | 'warn' | 'danger';
  children: ReactNode;
}) {
  const tones = {
    default: 'bg-brand-50 text-brand-600',
    success: 'bg-emerald-50 text-emerald-600',
    warn: 'bg-amber-50 text-amber-600',
    danger: 'bg-rose-50 text-rose-600',
  };
  return (
    <div className="card-base overflow-hidden animate-fadeUp">
      <div className="flex items-start gap-3 px-4 pt-4">
        <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${tones[tone]}`}>
          <Icon name={icon} className="h-4 w-4" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h4 className="break-words text-sm font-semibold text-slate-800">{card.title}</h4>
            {card.meta?.tables?.some((t) => t.op === 'write') ? (
              <span className="pill bg-emerald-50 text-emerald-600">已写库</span>
            ) : null}
          </div>
          {card.subtitle ? <p className="mt-0.5 break-words text-[11.5px] text-slate-400">{card.subtitle}</p> : null}
        </div>
      </div>
      <div className="break-words px-4 pb-4 pt-3">{children}</div>
    </div>
  );
}

function LeadList({ card, onAction }: { card: Card; onAction: (a: CardAction) => void }) {
  const items = (card.data as any).items ?? [];
  return (
    <CardShell card={card} icon="users">
      <div className="divide-y divide-slate-100">
        {items.map((it: any) => (
          <div key={it.id} className="flex items-center gap-3 py-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-brand-100 to-sky-50 text-xs font-semibold text-brand-700">
              {it.studentName?.slice(0, 1)}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="truncate text-[13px] font-medium text-slate-800">{it.studentName}</span>
                <StatusPill status={it.status} label={it.statusLabel} />
                <span className="text-[10.5px] text-slate-400">{it.grade ?? ''}</span>
              </div>
              <div className="mt-0.5 flex items-center gap-2 text-[11px] text-slate-400">
                <span>{it.phoneMasked || '—'}</span>
                <span className="text-slate-200">·</span>
                <span>{it.ownerName ?? '公海'}</span>
                {it.nextFollowAt ? (
                  <>
                    <span className="text-slate-200">·</span>
                    <span>跟进 {fmtDate(it.nextFollowAt)}</span>
                  </>
                ) : null}
              </div>
            </div>
            <div className="w-16 shrink-0 text-right">
              <div className="text-[13px] font-semibold text-slate-700">{it.score}</div>
              <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-slate-100">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-brand-500 to-emerald-400"
                  style={{ width: `${Math.min(100, Number(it.score) || 0)}%` }}
                />
              </div>
            </div>
          </div>
        ))}
      </div>
      <Actions actions={card.actions} onAction={onAction} />
      <MetaFooter card={card} />
    </CardShell>
  );
}

function Sparkline({ points }: { points: Array<{ date: string; score: number }> }) {
  if (!points?.length) return <div className="h-12 rounded-lg bg-slate-50" />;
  const w = 260;
  const h = 56;
  const max = Math.max(...points.map((p) => p.score), 1);
  const min = Math.min(...points.map((p) => p.score), 0);
  const step = points.length > 1 ? w / (points.length - 1) : w;
  const coords = points.map((p, i) => {
    const x = i * step;
    const y = h - ((p.score - min) / Math.max(1, max - min)) * (h - 8) - 4;
    return `${x},${y}`;
  });
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="h-14 w-full">
      <polyline points={coords.join(' ')} fill="none" stroke="#2563eb" strokeWidth="2" strokeLinecap="round" />
      <polyline points={`0,${h} ${coords.join(' ')} ${w},${h}`} fill="url(#g)" stroke="none" opacity="0.18" />
      <defs>
        <linearGradient id="g" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#2563eb" />
          <stop offset="100%" stopColor="#ffffff" />
        </linearGradient>
      </defs>
      {points.map((p, i) => (
        <circle key={i} cx={i * step} cy={coords[i].split(',')[1]} r="2" fill="#2563eb" />
      ))}
    </svg>
  );
}

function LeadProfile({ card, onAction }: { card: Card; onAction: (a: CardAction) => void }) {
  const d = card.data as any;
  const lead = d.lead ?? {};
  const personaKeys = Object.keys(d.persona ?? {}).filter((k) => typeof d.persona[k] === 'string' || typeof d.persona[k] === 'number');
  return (
    <CardShell card={card} icon="target">
      <div className="flex items-center gap-3">
        <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-gradient-to-br from-brand-600 to-sky-400 text-base font-semibold text-white">
          {lead.studentName?.slice(0, 1)}
        </div>
        <div className="flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[15px] font-semibold text-slate-800">{lead.studentName}</span>
            <StatusPill status={lead.status} label={lead.statusLabel} />
            <span className="pill border border-brand-100 bg-brand-50 text-brand-700">意向 {d.intentScore}</span>
          </div>
          <div className="mt-1 text-[11.5px] text-slate-400">
            {lead.parentName ?? '家长'} · {lead.phoneMasked} · {lead.ownerName ?? '公海'}
          </div>
        </div>
      </div>
      <p className="mt-3 rounded-xl bg-slate-50 px-3 py-2 text-[12.5px] leading-relaxed text-slate-600">{d.summary}</p>
      {personaKeys.length ? (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {personaKeys.slice(0, 6).map((k) => (
            <span key={k} className="chip !cursor-default">
              {k}：{String(d.persona[k])}
            </span>
          ))}
        </div>
      ) : null}
      <div className="mt-3">
        <div className="mb-1 flex items-center justify-between text-[11px] text-slate-400">
          <span>意向曲线</span>
          <span>{d.curve?.length ?? 0} 个节点</span>
        </div>
        <Sparkline points={d.curve ?? []} />
      </div>
      {d.followups?.length ? (
        <div className="mt-2 space-y-2">
          <div className="text-[11px] font-medium text-slate-500">最近跟进</div>
          {d.followups.slice(0, 3).map((f: any, i: number) => (
            <div key={i} className="flex gap-2 text-[11.5px] text-slate-500">
              <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-brand-400" />
              <div>
                <span className="text-slate-400">{fmtDate(f.createdAt)} · {f.userName ?? '系统'}：</span>
                {f.content}
              </div>
            </div>
          ))}
        </div>
      ) : null}
      <Actions actions={card.actions} onAction={onAction} />
      <MetaFooter card={card} />
    </CardShell>
  );
}

function TrialList({ card, onAction }: { card: Card; onAction: (a: CardAction) => void }) {
  const items = (card.data as any).items ?? [];
  return (
    <CardShell card={card} icon="calendar">
      <div className="space-y-2">
        {items.map((it: any) => (
          <div key={it.id} className="flex items-center gap-3 rounded-xl border border-slate-100 bg-slate-50/50 px-3 py-2">
            <div className="w-12 shrink-0 text-center">
              <div className="text-[10px] uppercase text-slate-400">{fmtDay(it.scheduledAt).slice(0, 2)}月</div>
              <div className="text-[15px] font-semibold text-slate-700">{fmtDay(it.scheduledAt).slice(3)}</div>
              <div className="text-[10px] text-slate-400">
                {new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(it.scheduledAt))}
              </div>
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="truncate text-[13px] font-medium text-slate-800">{it.studentName}</span>
                <StatusPill status={it.status} label={it.statusLabel} />
              </div>
              <div className="mt-0.5 text-[11px] text-slate-400">
                {it.courseName ?? '待定课程'} · {it.teacherName ?? '待定老师'} · {it.campusName ?? ''}
              </div>
            </div>
            {it.hasInvite ? <span className="pill bg-emerald-50 text-emerald-600">已生成邀约</span> : null}
          </div>
        ))}
      </div>
      <Actions actions={card.actions} onAction={onAction} />
      <MetaFooter card={card} />
    </CardShell>
  );
}

function TrialCreated({ card, onAction }: { card: Card; onAction: (a: CardAction) => void }) {
  const d = card.data as any;
  return (
    <CardShell card={card} icon="check" tone="success">
      <div className="grid grid-cols-2 gap-2">
        {[
          ['学员', d.studentName],
          ['课程', d.courseName ?? '待定'],
          ['时间', fmtDate(d.scheduledAt)],
          ['老师', d.teacherName ?? '待定'],
        ].map(([k, v]) => (
          <div key={k} className="rounded-lg bg-slate-50 px-2.5 py-2">
            <div className="text-[10px] text-slate-400">{k}</div>
            <div className="mt-0.5 text-[12.5px] font-medium text-slate-700">{v}</div>
          </div>
        ))}
      </div>
      {d.leadCreated ? <p className="mt-2 text-[11px] text-emerald-600">已同时建立线索档案</p> : null}
      <Actions actions={card.actions} onAction={onAction} />
      <MetaFooter card={card} />
    </CardShell>
  );
}

function InviteLink({ card, onAction }: { card: Card; onAction: (a: CardAction) => void }) {
  const d = card.data as any;
  return (
    <CardShell card={card} icon="link" tone="success">
      <div className="rounded-xl border border-dashed border-brand-200 bg-brand-50/50 p-2.5">
        <div className="break-all font-mono text-[11px] leading-relaxed text-brand-700">{d.url}</div>
      </div>
      <div className="mt-2 flex items-center justify-between text-[11px] text-slate-400">
        <span>{d.courseName ?? ''} · {fmtDate(d.scheduledAt)}</span>
        <button
          type="button"
          className="inline-flex items-center gap-1 text-brand-600 hover:text-brand-700"
          onClick={() => onAction({ id: 'copy-inline', label: '复制', kind: 'link', payload: { url: d.url } })}
        >
          <Icon name="copy" className="h-3.5 w-3.5" /> 复制
        </button>
      </div>
      <div className="mt-2 flex gap-2">
        <a href={d.url} target="_blank" rel="noreferrer" className="btn-ghost !px-3 !py-1.5 !text-xs">
          打开邀约页
        </a>
      </div>
      <MetaFooter card={card} />
    </CardShell>
  );
}

function StudentList({ card, onAction }: { card: Card; onAction: (a: CardAction) => void }) {
  const items = (card.data as any).items ?? [];
  return (
    <CardShell card={card} icon="users">
      <div className="divide-y divide-slate-100">
        {items.map((it: any) => (
          <div key={it.id} className="flex items-center gap-3 py-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-full bg-emerald-50 text-xs font-semibold text-emerald-700">
              {it.name?.slice(0, 1)}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="truncate text-[13px] font-medium text-slate-800">{it.name}</span>
                <StatusPill status={it.status} label={it.statusLabel} />
              </div>
              <div className="mt-0.5 text-[11px] text-slate-400">
                {it.className ?? '未分班'} · {it.courseName ?? '—'} · {it.parentPhoneMasked}
              </div>
            </div>
            <div className="text-right text-[11px]">
              <div className="text-slate-500">余额</div>
              <div className="font-semibold text-slate-700">{money(it.balance)}</div>
            </div>
          </div>
        ))}
      </div>
      <MetaFooter card={card} />
    </CardShell>
  );
}

function ReportCard({ card, onAction }: { card: Card; onAction: (a: CardAction) => void }) {
  const d = card.data as any;
  const m = d.metrics ?? {};
  const daily: Array<{ day: string; leads: number }> = d.daily ?? [];
  const max = Math.max(...daily.map((x) => x.leads), 1);
  return (
    <CardShell card={card} icon="chart">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {(d.kpi ?? []).map((k: any) => (
          <div key={k.key} className="rounded-xl border border-slate-100 bg-gradient-to-b from-white to-slate-50 px-2.5 py-2">
            <div className="text-[10px] text-slate-400">{k.label}</div>
            <div className="mt-0.5 text-[17px] font-semibold tracking-tight text-slate-800">
              {k.key === 'revenue' ? `¥${Number(k.value).toLocaleString('zh-CN')}` : k.value}
              <span className="ml-0.5 text-[10px] font-normal text-slate-400">{k.unit}</span>
            </div>
            {k.note ? <div className="mt-0.5 text-[9.5px] text-slate-400">{k.note}</div> : null}
          </div>
        ))}
      </div>
      <div className="mt-3 rounded-xl bg-slate-50 p-3">
        <div className="mb-2 flex items-center justify-between text-[11px] text-slate-500">
          <span>转化漏斗</span>
          <span>线索 → 签约 {d.conversionRate}%</span>
        </div>
        <div className="space-y-1.5">
          {(d.funnel ?? []).map((f: any, i: number, arr: any[]) => {
            const pct = arr[0].value ? Math.round((f.value / arr[0].value) * 100) : 0;
            return (
              <div key={f.key} className="flex items-center gap-2 text-[11px]">
                <span className="w-8 text-slate-500">{f.label}</span>
                <div className="h-2 flex-1 overflow-hidden rounded-full bg-white">
                  <div
                    className={`h-full rounded-full ${i === arr.length - 1 ? 'bg-emerald-400' : 'bg-brand-500'}`}
                    style={{ width: `${Math.max(pct, f.value ? 6 : 0)}%`, opacity: 0.55 + i * 0.12 }}
                  />
                </div>
                <span className="w-8 text-right font-medium text-slate-700">{f.value}</span>
              </div>
            );
          })}
        </div>
      </div>
      {daily.length ? (
        <div className="mt-3">
          <div className="mb-1 flex items-center justify-between text-[11px] text-slate-400">
            <span>每日新增线索</span>
            <span>{d.period?.start} ~ {d.period?.end}</span>
          </div>
          <div className="flex h-12 items-end gap-[3px]">
            {daily.map((x) => (
              <div key={x.day} className="group relative flex-1">
                <div
                  className="w-full rounded-t bg-gradient-to-t from-brand-200 to-brand-500 transition group-hover:from-brand-300"
                  style={{ height: `${Math.max(3, (x.leads / max) * 46)}px` }}
                  title={`${x.day}: ${x.leads}`}
                />
              </div>
            ))}
          </div>
        </div>
      ) : null}
      <div className="mt-2 text-[10.5px] text-slate-400">
        口径：新增线索按创建时间，试听按安排时间，签约按入学时间；金额取新学员首期余额。
        {d.snapshotId ? <span className="ml-1 font-mono text-slate-300">snapshot {String(d.snapshotId).slice(0, 8)}</span> : null}
      </div>
      <Actions actions={card.actions} onAction={onAction} />
      <MetaFooter card={card} />
    </CardShell>
  );
}

function TaskList({ card, onAction }: { card: Card; onAction: (a: CardAction) => void }) {
  const items = (card.data as any).items ?? [];
  return (
    <CardShell card={card} icon="task">
      <div className="divide-y divide-slate-100">
        {items.map((it: any) => (
          <div key={it.id} className="flex items-start gap-3 py-2.5">
            <span
              className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border ${
                it.status === 'done' ? 'border-emerald-200 bg-emerald-50 text-emerald-600' : 'border-slate-200 text-slate-300'
              }`}
            >
              <Icon name="check" className="h-3 w-3" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className={`text-[13px] font-medium ${it.status === 'done' ? 'text-slate-400 line-through' : 'text-slate-800'}`}>
                  {it.title}
                </span>
                {it.priority === 'high' ? <span className="pill bg-rose-50 text-rose-600">高优先</span> : null}
                {it.overdue ? <span className="pill bg-rose-50 text-rose-600">已逾期</span> : null}
              </div>
              <div className="mt-0.5 text-[11px] text-slate-400">
                {it.assigneeName ?? '—'} · {fmtDate(it.dueAt)} · {it.statusLabel}
              </div>
            </div>
          </div>
        ))}
      </div>
      <Actions actions={card.actions} onAction={onAction} />
      <MetaFooter card={card} />
    </CardShell>
  );
}

function TaskCreated({ card, onAction }: { card: Card; onAction: (a: CardAction) => void }) {
  const d = card.data as any;
  return (
    <CardShell card={card} icon="check" tone="success">
      <div className="rounded-xl bg-emerald-50/70 px-3 py-2.5">
        <div className="text-[13px] font-medium text-emerald-800">{d.title}</div>
        <div className="mt-1 grid grid-cols-2 gap-1 text-[11px] text-emerald-700/80">
          <span>责任人：{d.assigneeName}</span>
          <span>截止：{fmtDate(d.dueAt)}</span>
          <span>优先级：{d.priority === 'high' ? '高' : d.priority === 'low' ? '低' : '中'}</span>
          <span>已生成任务会话</span>
        </div>
      </div>
      <Actions actions={card.actions} onAction={onAction} />
      <MetaFooter card={card} />
    </CardShell>
  );
}

function TaskCompleted({ card }: { card: Card }) {
  const d = card.data as any;
  return (
    <CardShell card={card} icon="check" tone="success">
      <div className="rounded-xl bg-emerald-50/70 px-3 py-2.5 text-[12.5px] text-emerald-800">
        <div className="font-medium">{d.title}</div>
        <div className="mt-1 text-[11px] text-emerald-700/80">
          完成于 {fmtDate(d.completedAt)}
          {d.resultNote ? ` · 记录：${d.resultNote}` : ''}
        </div>
      </div>
      <MetaFooter card={card} />
    </CardShell>
  );
}

function CourseList({ card, onAction }: { card: Card; onAction: (a: CardAction) => void }) {
  const items = (card.data as any).items ?? [];
  return (
    <CardShell card={card} icon="database">
      <div className="divide-y divide-slate-100">
        {items.map((it: any) => (
          <div key={it.id} className="flex items-center gap-3 py-2.5">
            <div className="min-w-0 flex-1">
              <div className="text-[13px] font-medium text-slate-800">{it.name}</div>
              <div className="mt-0.5 text-[11px] text-slate-400">
                {it.category} · {it.durationMin} 分钟
              </div>
            </div>
            <div className="text-right text-[12.5px] font-semibold text-slate-700">{money(it.price)}</div>
          </div>
        ))}
      </div>
      <Actions actions={card.actions} onAction={onAction} />
      <MetaFooter card={card} />
    </CardShell>
  );
}

function ScheduleList({ card, onAction }: { card: Card; onAction: (a: CardAction) => void }) {
  const items = (card.data as any).items ?? [];
  return (
    <CardShell card={card} icon="calendar">
      <div className="space-y-2">
        {items.map((it: any) => (
          <div key={it.id} className="flex items-start gap-3 rounded-xl border border-slate-100 bg-slate-50/50 px-3 py-2">
            <div className="w-14 shrink-0 text-center">
              <div className="text-[10px] text-slate-400">{fmtDay(it.startAt)}</div>
              <div className="text-[12px] font-semibold text-slate-700">
                {new Intl.DateTimeFormat('zh-CN', {
                  timeZone: 'Asia/Shanghai',
                  hour: '2-digit',
                  minute: '2-digit',
                  hour12: false,
                }).format(new Date(it.startAt))}
              </div>
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="truncate text-[13px] font-medium text-slate-800">{it.className}</span>
                <StatusPill status={it.status} label={it.statusLabel} />
              </div>
              <div className="mt-0.5 text-[11px] text-slate-400">
                {it.courseName} · {it.teacherName ?? '待定老师'} · {it.room ?? '教室待定'}
              </div>
            </div>
          </div>
        ))}
      </div>
      <Actions actions={card.actions} onAction={onAction} />
      <MetaFooter card={card} />
    </CardShell>
  );
}

function CommentList({ card, onAction }: { card: Card; onAction: (a: CardAction) => void }) {
  const items = (card.data as any).items ?? [];
  return (
    <CardShell card={card} icon="chat">
      <div className="space-y-2">
        {items.map((it: any) => (
          <div key={it.id} className="rounded-xl border border-slate-100 bg-slate-50/50 px-3 py-2">
            <div className="flex items-center gap-2">
              <span className="text-[12.5px] font-medium text-slate-800">{it.studentName}</span>
              <span className="pill bg-brand-50 text-brand-600">{it.kindLabel}</span>
              {it.score ? <span className="text-[11px] text-amber-600">{it.score} 分</span> : null}
              {!it.visibleToParent ? <span className="pill bg-slate-100 text-slate-500">仅内部</span> : null}
              <span className="ml-auto text-[10px] text-slate-400">{fmtDate(it.createdAt)}</span>
            </div>
            <p className="mt-1 text-[11.5px] leading-relaxed text-slate-600">{it.content}</p>
            <div className="mt-0.5 text-[10px] text-slate-400">{it.teacherName ?? '老师'}</div>
          </div>
        ))}
      </div>
      <Actions actions={card.actions} onAction={onAction} />
      <MetaFooter card={card} />
    </CardShell>
  );
}

function FollowupCreated({ card }: { card: Card }) {
  const d = card.data as any;
  return (
    <CardShell card={card} icon="check" tone="success">
      <div className="rounded-xl bg-emerald-50/70 px-3 py-2.5 text-[12.5px] text-emerald-800">
        <div className="font-medium">
          {d.studentName} · {d.statusLabel}
        </div>
        <div className="mt-1 text-[11.5px] leading-relaxed text-emerald-700/80">{d.content}</div>
        {d.nextAction ? <div className="mt-1 text-[11px] text-emerald-700/70">下一步：{d.nextAction}</div> : null}
        {d.nextFollowAt ? <div className="text-[11px] text-emerald-700/70">下次跟进：{fmtDate(d.nextFollowAt)}</div> : null}
      </div>
      <MetaFooter card={card} />
    </CardShell>
  );
}

function SlotFill({ card, onAction }: { card: Card; onAction: (a: CardAction) => void }) {
  const d = card.data as any;
  const slots = d.slots ?? [];
  return (
    <CardShell card={card} icon="info" tone="warn">
      <p className="text-[12.5px] text-slate-600">{d.question}</p>
      {slots.map((s: any) => (
        <div key={s.key} className="mt-2">
          <div className="mb-1 text-[10.5px] text-slate-400">{s.label}</div>
          {s.options?.length ? (
            <div className="flex flex-wrap gap-1.5">
              {s.options.map((o: any) => (
                <button
                  key={o.value}
                  type="button"
                  onClick={() => onAction({ id: `slot-${o.value}`, label: o.label, kind: 'reply', payload: { text: o.label } })}
                  className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11.5px] font-medium text-amber-800 transition hover:border-amber-300 hover:bg-amber-100"
                >
                  {o.label}
                </button>
              ))}
            </div>
          ) : (
            <div className="rounded-lg border border-dashed border-slate-200 px-3 py-2 text-[11.5px] text-slate-400">
              直接在下方输入{s.label}
            </div>
          )}
        </div>
      ))}
      <MetaFooter card={card} />
    </CardShell>
  );
}

function Confirm({ card, onAction }: { card: Card; onAction: (a: CardAction) => void }) {
  const d = card.data as any;
  return (
    <CardShell card={card} icon="shield" tone="warn">
      <div className="rounded-xl border border-amber-200 bg-amber-50/70 px-3 py-2.5">
        <div className="text-[13px] font-medium text-amber-900">{d.summary}</div>
        <div className="mt-1 text-[11.5px] leading-relaxed text-amber-800/80">{d.impact}</div>
      </div>
      <div className="mt-2 text-[10.5px] text-slate-400">确认单有效期至 {fmtDate(d.expiresAt)}，确认后立即生效。</div>
      <div className="mt-3 flex gap-2">
        <button type="button" className="btn-primary !px-3.5 !py-2 !text-xs" onClick={() => onAction({ id: 'ok', label: '确认执行', kind: 'confirm', payload: { actionId: d.actionId } })}>
          确认执行
        </button>
        <button type="button" className="btn-ghost !px-3.5 !py-2 !text-xs" onClick={() => onAction({ id: 'no', label: '取消', kind: 'cancel', payload: { actionId: d.actionId } })}>
          取消
        </button>
      </div>
      <MetaFooter card={card} />
    </CardShell>
  );
}

function Denied({ card }: { card: Card }) {
  const d = card.data as any;
  return (
    <CardShell card={card} icon="lock" tone="danger">
      <div className="rounded-xl border border-rose-100 bg-rose-50/60 px-3 py-2.5">
        <div className="text-[12.5px] font-medium text-rose-800">{d.reason}</div>
        <div className="mt-1 text-[11.5px] leading-relaxed text-rose-700/80">{d.allowedHint}</div>
      </div>
      <div className="mt-2 text-[10.5px] text-slate-400">
        请求「{d.requestText}」已被拦截，并写入审计日志（decision=deny）。
      </div>
      <MetaFooter card={card} />
    </CardShell>
  );
}

function Digest({ card, onAction }: { card: Card; onAction: (a: CardAction) => void }) {
  const d = card.data as any;
  return (
    <CardShell card={card} icon="inbox">
      <div className="space-y-3">
        {(d.sections ?? []).map((s: any) => (
          <div key={s.key}>
            <div className="mb-1.5 flex items-center gap-2 text-[11.5px] font-medium text-slate-500">
              {s.title}
              <span className="text-slate-300">· {s.items.length}</span>
            </div>
            <div className="space-y-1.5">
              {s.items.map((it: any) => (
                <button
                  key={it.id}
                  type="button"
                  onClick={() => onAction({ id: `digest-${it.id}`, label: it.title, kind: 'reply', payload: { text: it.text } })}
                  className="flex w-full items-start gap-2 rounded-lg border border-slate-100 bg-slate-50/60 px-2.5 py-2 text-left transition hover:border-brand-100 hover:bg-brand-50/50"
                >
                  <span className="mt-0.5 h-1.5 w-1.5 shrink-0 rounded-full bg-brand-500" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[12px] text-slate-700">{it.title}</span>
                    <span className="block text-[10.5px] text-slate-400">{it.meta}</span>
                  </span>
                  <Icon name="chevron" className="mt-1 h-3 w-3 shrink-0 text-slate-300" />
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
      <MetaFooter card={card} />
    </CardShell>
  );
}

function Help({ card, onAction }: { card: Card; onAction: (a: CardAction) => void }) {
  const d = card.data as any;
  return (
    <CardShell card={card} icon="spark">
      <div className="space-y-3">
        {(d.groups ?? []).map((g: any) => (
          <div key={g.title}>
            <div className="mb-1.5 text-[11.5px] font-medium text-slate-500">{g.title}</div>
            <div className="flex flex-wrap gap-1.5">
              {g.examples.map((e: any) => (
                <button
                  key={e.text}
                  type="button"
                  onClick={() => onAction({ id: e.text, label: e.label, kind: 'reply', payload: { text: e.text } })}
                  className="chip"
                >
                  {e.label}
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
      <MetaFooter card={card} />
    </CardShell>
  );
}

function ErrorCard({ card }: { card: Card }) {
  const d = card.data as any;
  return (
    <CardShell card={card} icon="alert" tone="danger">
      <div className="rounded-xl border border-rose-100 bg-rose-50/60 px-3 py-2 text-[12px] text-rose-700">
        {d.message}
        {d.retryable ? <span className="ml-1 text-rose-400">（可重试）</span> : null}
      </div>
      <MetaFooter card={card} />
    </CardShell>
  );
}

function AttendanceList({ card }: { card: Card }) {
  const d = card.data as any;
  return (
    <CardShell card={card} icon="calendar">
      <div className="mb-2 flex gap-2 text-[11px]">
        <span className="pill bg-emerald-50 text-emerald-600">到场 {d.present ?? 0}</span>
        <span className="pill bg-amber-50 text-amber-600">请假 {d.leave ?? 0}</span>
        <span className="pill bg-rose-50 text-rose-600">缺席 {d.absent ?? 0}</span>
      </div>
      <div className="divide-y divide-slate-100">
        {(d.items ?? []).map((it: any) => (
          <div key={it.id} className="flex items-center gap-2 py-2">
            <span className="w-14 shrink-0 text-[10.5px] text-slate-400">{fmtDay(it.classDate)}</span>
            <span className="min-w-0 flex-1 truncate text-[12px] text-slate-700">{it.studentName}</span>
            <span className="hidden text-[10.5px] text-slate-400 sm:inline">{it.className}</span>
            <span className="text-[10.5px] text-slate-400">{it.lessonUnits} 课时</span>
            <StatusPill status={it.status} label={it.statusLabel} />
          </div>
        ))}
      </div>
      <MetaFooter card={card} />
    </CardShell>
  );
}

function LessonBalance({ card }: { card: Card }) {
  const d = card.data as any;
  return (
    <CardShell card={card} icon="target">
      <div className="divide-y divide-slate-100">
        {(d.items ?? []).map((it: any) => (
          <div key={it.id} className="flex items-center gap-3 py-2.5">
            <div className="min-w-0 flex-1">
              <div className="text-[12.5px] font-medium text-slate-700">{it.studentName}</div>
              <div className="text-[10.5px] text-slate-400">
                {it.courseName}
                {it.className ? ` · ${it.className}` : ''}
                {it.expiresAt ? ` · 到期 ${it.expiresAt}` : ''}
              </div>
            </div>
            <div className="text-right">
              <div className="text-[15px] font-semibold text-brand-700">{it.remainingLessons}</div>
              <div className="text-[9.5px] text-slate-400">剩余 / 共 {it.totalLessons}</div>
            </div>
          </div>
        ))}
      </div>
      <MetaFooter card={card} />
    </CardShell>
  );
}

function FinanceBill({ card }: { card: Card }) {
  const d = card.data as any;
  const t = d.totals ?? {};
  return (
    <CardShell card={card} icon="chart">
      {d.totals ? (
        <div className="mb-2 grid grid-cols-3 gap-2 rounded-xl bg-slate-50 px-3 py-2 text-center">
          <div>
            <div className="text-[10px] text-slate-400">应收</div>
            <div className="text-[13px] font-semibold text-slate-700">{money(t.due)}</div>
          </div>
          <div>
            <div className="text-[10px] text-slate-400">实收</div>
            <div className="text-[13px] font-semibold text-emerald-600">{money(t.paid)}</div>
          </div>
          <div>
            <div className="text-[10px] text-slate-400">欠费</div>
            <div className="text-[13px] font-semibold text-rose-600">{money(t.outstanding)}</div>
          </div>
        </div>
      ) : null}
      <div className="divide-y divide-slate-100">
        {(d.items ?? []).map((it: any) => (
          <div key={it.id} className="flex items-center gap-2 py-2">
            <span className="min-w-0 flex-1 truncate text-[12px] text-slate-700">
              {it.studentName} · {it.title}
            </span>
            <span className="text-[11px] text-slate-500">{money(it.amountDue)}</span>
            <span className="text-[11px] text-emerald-600">收 {money(it.amountPaid)}</span>
            <StatusPill status={it.status} label={it.statusLabel} />
          </div>
        ))}
      </div>
      <MetaFooter card={card} />
    </CardShell>
  );
}

function FinancePayment({ card }: { card: Card }) {
  const d = card.data as any;
  return (
    <CardShell card={card} icon="arrow">
      <div className="mb-2 flex gap-3 text-[11px]">
        <span className="text-emerald-600">收款 {money(d.receipt ?? 0)}</span>
        <span className="text-rose-600">退费 {money(d.refund ?? 0)}</span>
        <span className="text-slate-500">净收 {money(d.net ?? 0)}</span>
      </div>
      <div className="divide-y divide-slate-100">
        {(d.items ?? []).map((it: any) => (
          <div key={it.id} className="flex items-center gap-2 py-2">
            <span className="w-14 shrink-0 text-[10.5px] text-slate-400">{fmtDay(it.paidAt)}</span>
            <span className="min-w-0 flex-1 truncate text-[12px] text-slate-700">
              {it.studentName}
              <span className="ml-1 text-[10.5px] text-slate-400">{it.methodLabel}</span>
            </span>
            <span className={`text-[12px] font-medium ${it.direction === 'refund' ? 'text-rose-600' : 'text-emerald-600'}`}>
              {it.direction === 'refund' ? '-' : '+'}
              {money(it.amount)}
            </span>
          </div>
        ))}
      </div>
      <MetaFooter card={card} />
    </CardShell>
  );
}

function FinanceReconcile({ card }: { card: Card }) {
  const d = card.data as any;
  const kpis = [
    { label: '应收', value: d.due, color: 'text-slate-700' },
    { label: '实收', value: d.paid, color: 'text-emerald-600' },
    { label: '欠费', value: d.outstanding, color: 'text-rose-600' },
    { label: '退费', value: d.refund, color: 'text-amber-600' },
  ];
  return (
    <CardShell card={card} icon="chart">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {kpis.map((k) => (
          <div key={k.label} className="rounded-xl border border-slate-100 bg-slate-50/60 px-3 py-2">
            <div className="text-[10px] text-slate-400">{k.label}</div>
            <div className={`text-[15px] font-semibold ${k.color}`}>{money(k.value ?? 0)}</div>
          </div>
        ))}
      </div>
      {(d.billItems ?? []).length ? (
        <div className="mt-3 divide-y divide-slate-100">
          {d.billItems.map((b: any) => (
            <div key={b.id} className="flex items-center gap-2 py-2 text-[11.5px]">
              <span className="min-w-0 flex-1 truncate text-slate-700">
                {b.studentName} · {b.title}
              </span>
              <span className="text-rose-500">欠 {money(b.outstanding)}</span>
              <span className="text-slate-400">{b.statusLabel}</span>
            </div>
          ))}
        </div>
      ) : null}
      <MetaFooter card={card} />
    </CardShell>
  );
}

function ContractList({ card }: { card: Card }) {
  const d = card.data as any;
  return (
    <CardShell card={card} icon="shield">
      <div className="divide-y divide-slate-100">
        {(d.items ?? []).map((it: any) => (
          <div key={it.id} className="flex items-center gap-2 py-2.5">
            <div className="min-w-0 flex-1">
              <div className="truncate text-[12.5px] font-medium text-slate-700">
                {it.studentName} · {it.title}
              </div>
              <div className="text-[10.5px] text-slate-400">
                {it.startDate} ~ {it.endDate} · {it.totalLessons} 课时 · {money(it.totalAmount)}
                {it.signedBy ? ` · ${it.signedBy}签署` : ''}
              </div>
            </div>
            <StatusPill status={it.status} label={it.statusLabel} />
          </div>
        ))}
      </div>
      <MetaFooter card={card} />
    </CardShell>
  );
}

function ContractCreated({ card }: { card: Card }) {
  const d = card.data as any;
  return (
    <CardShell card={card} icon="shield" tone="success">
      <div className="rounded-xl border border-emerald-100 bg-emerald-50/60 px-3 py-2.5">
        <div className="text-[12.5px] font-medium text-slate-800">
          {d.studentName} · {d.title}
        </div>
        <div className="mt-1 text-[11px] text-slate-500">
          {d.startDate} ~ {d.endDate} · {d.totalLessons} 课时 · {money(d.totalAmount)}
        </div>
        <div className="mt-1 text-[11px] text-emerald-700">{d.compliance}</div>
        <div className="mt-1 text-[10.5px] text-slate-400">
          {d.statusLabel}
          {d.signedBy ? ` · 签署人 ${d.signedBy}` : ''}
        </div>
      </div>
      <MetaFooter card={card} />
    </CardShell>
  );
}

function MakeupList({ card }: { card: Card }) {
  const d = card.data as any;
  return (
    <CardShell card={card} icon="clock">
      <div className="divide-y divide-slate-100">
        {(d.items ?? []).map((it: any) => (
          <div key={it.id} className="flex items-center gap-2 py-2">
            <span className="min-w-0 flex-1 truncate text-[12px] text-slate-700">
              {it.studentName}
              <span className="ml-1 text-[10.5px] text-slate-400">{it.className ?? ''}</span>
            </span>
            <span className="text-[10.5px] text-slate-400">{it.scheduledAt ? fmtDate(it.scheduledAt) : '待排课'}</span>
            <StatusPill status={it.status === 'scheduled' ? 'booked' : it.status} label={it.statusLabel} />
          </div>
        ))}
      </div>
      <MetaFooter card={card} />
    </CardShell>
  );
}

function OpsTable({ card }: { card: Card }) {
  const d = card.data as any;
  const cols: Array<{ key: string; label: string }> = d.columns ?? [];
  return (
    <CardShell card={card} icon="chart">
      {d.summary ? <p className="mb-2 text-[11.5px] leading-relaxed text-slate-500">{d.summary}</p> : null}
      <div className="overflow-x-auto">
        <table className="w-full min-w-[360px] text-left text-[11px]">
          <thead>
            <tr className="text-slate-400">
              {cols.map((c) => <th key={c.key} className="whitespace-nowrap py-1.5 pr-3 font-medium">{c.label}</th>)}
            </tr>
          </thead>
          <tbody>
            {(d.items ?? []).map((row: any, i: number) => (
              <tr key={i} className="border-t border-slate-50 text-slate-600">
                {cols.map((c) => <td key={c.key} className="max-w-[220px] truncate py-1.5 pr-3">{String(row[c.key] ?? '—')}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {(d.links ?? []).length ? (
        <div className="mt-2 flex flex-wrap gap-2">
          {(d.links ?? []).map((l: any) => (
            <a key={l.url} href={l.url} target="_blank" rel="noreferrer" className="rounded-lg bg-brand-50 px-2 py-1 text-[10.5px] font-medium text-brand-700">
              {l.label} ↗
            </a>
          ))}
        </div>
      ) : null}
      <MetaFooter card={card} />
    </CardShell>
  );
}

function OpsAlert({ card }: { card: Card }) {
  const d = card.data as any;
  return (
    <CardShell card={card} icon="bell">
      <div className="grid gap-1.5 sm:grid-cols-2">
        {(d.alerts ?? []).map((a: any) => (
          <div key={a.kind} className="flex items-center gap-2 rounded-xl border border-amber-100 bg-amber-50/70 px-2.5 py-2">
            <div className="min-w-0">
              <div className="text-[11.5px] font-medium text-slate-700">{a.title}</div>
              <div className="text-[10px] text-slate-400">{a.detail}</div>
            </div>
            <span className="ml-auto text-[16px] font-semibold text-amber-600">{a.count}</span>
          </div>
        ))}
      </div>
      <MetaFooter card={card} />
    </CardShell>
  );
}

export default function CardView({ card, onAction }: { card: Card; onAction: (a: CardAction) => void }) {
  switch (card.cardType) {
    case 'lead_list':
      return <LeadList card={card} onAction={onAction} />;
    case 'lead_profile':
      return <LeadProfile card={card} onAction={onAction} />;
    case 'trial_list':
      return <TrialList card={card} onAction={onAction} />;
    case 'trial_created':
      return <TrialCreated card={card} onAction={onAction} />;
    case 'invite_link':
      return <InviteLink card={card} onAction={onAction} />;
    case 'student_list':
      return <StudentList card={card} onAction={onAction} />;
    case 'course_list':
      return <CourseList card={card} onAction={onAction} />;
    case 'schedule_list':
      return <ScheduleList card={card} onAction={onAction} />;
    case 'comment_list':
      return <CommentList card={card} onAction={onAction} />;
    case 'attendance_list':
      return <AttendanceList card={card} />;
    case 'lesson_balance':
      return <LessonBalance card={card} />;
    case 'finance_bill':
      return <FinanceBill card={card} />;
    case 'finance_payment':
      return <FinancePayment card={card} />;
    case 'finance_reconcile':
      return <FinanceReconcile card={card} />;
    case 'contract_list':
      return <ContractList card={card} />;
    case 'contract_created':
      return <ContractCreated card={card} />;
    case 'makeup_list':
      return <MakeupList card={card} />;
    case 'ops_table':
      return <OpsTable card={card} />;
    case 'ops_alert':
      return <OpsAlert card={card} />;
    case 'followup_created':
      return <FollowupCreated card={card} />;
    case 'report_business':
      return <ReportCard card={card} onAction={onAction} />;
    case 'task_list':
      return <TaskList card={card} onAction={onAction} />;
    case 'task_created':
      return <TaskCreated card={card} onAction={onAction} />;
    case 'task_completed':
      return <TaskCompleted card={card} />;
    case 'slot_fill':
      return <SlotFill card={card} onAction={onAction} />;
    case 'confirm':
      return <Confirm card={card} onAction={onAction} />;
    case 'permission_denied':
      return <Denied card={card} />;
    case 'daily_digest':
      return <Digest card={card} onAction={onAction} />;
    case 'help':
      return <Help card={card} onAction={onAction} />;
    case 'error':
      return <ErrorCard card={card} />;
    default:
      return (
        <CardShell card={card} icon="info">
          <p className="text-[12px] text-slate-500">{card.fallbackText}</p>
          <MetaFooter card={card} />
        </CardShell>
      );
  }
}
