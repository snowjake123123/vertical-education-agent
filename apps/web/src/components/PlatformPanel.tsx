import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';

type Notify = (type: 'ok' | 'error', text: string) => void;

const SCOPES = [
  'lead:read',
  'lead:write',
  'student:read',
  'schedule:read',
  'order:read',
  'order:write',
  'lesson:read',
  'lesson:write',
];

export default function PlatformPanel({ notify }: { notify: Notify }) {
  const [data, setData] = useState<Record<string, any>>({});
  const [form, setForm] = useState<Record<string, string>>({
    keyName: '',
    hookUrl: 'self://webhook-echo',
    hookEvents: 'lead.created,payment.received,attendance.marked,schedule.rescheduled',
    hookSecret: 'demo-secret',
    corpId: '',
    agentId: '',
    wecomSecret: '',
    appId: '',
    wechatSecret: '',
    templateId: '',
    studentId: '',
  });
  const [scopes, setScopes] = useState<string[]>(['lead:read', 'order:write', 'lesson:write']);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const [keys, hooks, integrations, wecom, wechat, students] = await Promise.all([
      api.adminGet('api-keys').catch(() => null),
      api.adminGet('webhooks').catch(() => null),
      api.adminGet('integrations').catch(() => null),
      api.adminGet('wecom').catch(() => null),
      api.adminGet('wechat').catch(() => null),
      api.view('students', { pageSize: 20 }).catch(() => null),
    ]);
    setData({ keys, hooks, integrations, wecom, wechat, students });
    setForm((f) => ({
      ...f,
      corpId: f.corpId || wecom?.config?.corp_id || '',
      agentId: f.agentId || wecom?.config?.agent_id || '',
      appId: f.appId || wechat?.config?.appId || '',
      templateId: f.templateId || wechat?.config?.templateId || '',
    }));
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (fn: () => Promise<any>, okText: string) => {
    setBusy(true);
    try {
      const r = await fn();
      notify('ok', okText);
      await load();
      return r;
    } catch (err) {
      notify('error', (err as Error).message || '操作失败');
      return null;
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <Section title="开放 API" hint="文档站、沙箱与鉴权">
        <div className="flex flex-wrap gap-2">
          <a className="btn-ghost !py-1.5 !text-[11px]" href="/open/docs" target="_blank" rel="noreferrer">API 文档站</a>
          <a className="btn-ghost !py-1.5 !text-[11px]" href="/open/sandbox" target="_blank" rel="noreferrer">沙箱说明</a>
          <a className="btn-ghost !py-1.5 !text-[11px]" href="/api/openapi.json" target="_blank" rel="noreferrer">OpenAPI JSON</a>
          <button
            type="button"
            className="btn-ghost !py-1.5 !text-[11px]"
            disabled={busy}
            onClick={() => {
              void act(async () => {
                const json = await api.adminPost('open-demo-check', {});
                window.alert(`服务端沙箱自检返回：${JSON.stringify(json, null, 2)}`);
                return json;
              }, '服务端沙箱自检通过');
            }}
          >
            沙箱回显测试
          </button>
        </div>
        <div className="mt-3 grid gap-2 sm:grid-cols-3">
          <input className="field" placeholder="Key 名称" value={form.keyName} onChange={(e) => setForm({ ...form, keyName: e.target.value })} />
          <button
            type="button"
            className="btn-primary !py-2 !text-[11px]"
            disabled={busy}
            onClick={() => void act(async () => {
              const res = await api.adminPost('api-keys', { name: form.keyName || '第三方应用', scopes });
              window.prompt('请立即保存 API Key（只显示一次）', res.key);
            }, 'API Key 已创建')}
          >
            创建 Key
          </button>
          <span className="text-[10px] text-slate-400">勾选 scopes：</span>
        </div>
        <div className="mt-1 flex flex-wrap gap-1">
          {SCOPES.map((s) => (
            <label key={s} className={`cursor-pointer rounded-lg border px-2 py-1 text-[10px] ${scopes.includes(s) ? 'border-brand-200 bg-brand-50 text-brand-700' : 'border-slate-200 text-slate-500'}`}>
              <input
                type="checkbox"
                className="hidden"
                checked={scopes.includes(s)}
                onChange={() => setScopes((list) => (list.includes(s) ? list.filter((x) => x !== s) : [...list, s]))}
              />
              {s}
            </label>
          ))}
        </div>
        <Table
          cols={['名称', '前缀', 'scopes', '状态', '操作']}
          rows={(data.keys?.items ?? []).map((k: any) => [
            k.name,
            k.key_prefix,
            (k.scopes ?? []).join(','),
            k.status,
            k.status === 'active' ? (
              <button key="d" type="button" className="text-[10.5px] text-rose-600" onClick={() => void act(() => api.adminPost(`api-keys/${k.id}/disable`), 'Key 已停用')}>停用</button>
            ) : '—',
          ])}
        />
      </Section>

      <Section title="Webhook 订阅与真实投递" hint="HMAC 签名 + 失败重试 + 投递日志">
        <div className="grid gap-2 sm:grid-cols-4">
          <input className="field" placeholder="https://... 或 self://webhook-echo" value={form.hookUrl} onChange={(e) => setForm({ ...form, hookUrl: e.target.value })} />
          <input className="field" placeholder="事件，逗号分隔" value={form.hookEvents} onChange={(e) => setForm({ ...form, hookEvents: e.target.value })} />
          <input className="field" placeholder="签名 secret" value={form.hookSecret} onChange={(e) => setForm({ ...form, hookSecret: e.target.value })} />
          <button
            type="button"
            className="btn-primary !py-2 !text-[11px]"
            disabled={busy}
            onClick={() => void act(() => api.adminPost('webhooks', {
              url: form.hookUrl,
              events: form.hookEvents.split(',').map((s) => s.trim()).filter(Boolean),
              secret: form.hookSecret || undefined,
            }), 'Webhook 订阅已创建')}
          >
            创建订阅
          </button>
        </div>
        <p className="mt-1 text-[10px] text-slate-400">
          可选事件：{(data.hooks?.events ?? []).map((e: any) => e.event).join('、') || '—'}。地址填 self://webhook-echo 会真实调用内置回执端点。
        </p>
        <div className="mt-2">
          <Table
            cols={['地址', '事件', '状态', '测试']}
            rows={(data.hooks?.subscriptions ?? []).map((w: any) => [
              w.url,
              (w.events ?? []).join(','),
              w.status,
              <button key="t" type="button" className="text-[10.5px] text-brand-600" onClick={() => void act(() => api.adminPost(`webhooks/${w.id}/test`), '测试投递已发送')}>发送测试</button>,
            ])}
          />
        </div>
        <div className="mt-2 flex items-center gap-2">
          <span className="text-[10.5px] text-slate-400">最近投递</span>
          <button type="button" className="btn-ghost !py-1 !text-[10.5px]" onClick={() => void act(() => api.adminPost('webhooks/retry-due'), '到期失败投递已重试')}>重试到期失败</button>
        </div>
        <Table
          cols={['事件', '类型', '状态', '尝试', '错误', '操作']}
          rows={(data.hooks?.deliveries ?? []).slice(0, 10).map((d: any) => [
            d.event,
            d.internal ? '内置回执' : '外部外发',
            d.status,
            d.attempts,
            d.last_error ?? '—',
            <button key="r" type="button" className="text-[10.5px] text-brand-600" onClick={() => void act(() => api.adminPost(`webhooks/deliveries/${d.id}/retry`), '已重试投递')}>重试</button>,
          ])}
        />
        <div className="mt-2 text-[10.5px] text-slate-400">内置回执（真实 HTTP 到达）：</div>
        <Table
          cols={['事件', '签名', '时间']}
          rows={(data.hooks?.echo ?? []).slice(0, 5).map((e: any) => [e.event, e.signature ? e.signature.slice(0, 22) + '…' : '—', new Date(e.created_at).toLocaleString('zh-CN')])}
        />
      </Section>

      <Section title="第三方集成" hint="ClassIn 沙箱 / 抖音渠道">
        <Table
          cols={['平台', '状态', '配置', '操作']}
          rows={(data.integrations?.items ?? []).map((i: any) => [
            i.provider,
            i.status,
            JSON.stringify(i.config).slice(0, 52),
            <button key="s" type="button" className="text-[10.5px] text-brand-600" onClick={() => void act(() => api.opsPost(`integrations/${i.provider}/sync`), `${i.provider} 同步载荷已生成`)}>同步</button>,
          ])}
        />
        <p className="mt-1 text-[10px] leading-relaxed text-slate-400">
          沙箱模式会生成并留痕学员/排课同步载荷；真实下发需机构在 ClassIn 等平台的账号与 API 凭证，面板会明确标注 mode=sandbox。
        </p>
      </Section>

      <Section title="企业微信" hint="自建应用免登与连通性测试">
        <div className="grid gap-2 sm:grid-cols-4">
          <input className="field" placeholder="CorpID" value={form.corpId} onChange={(e) => setForm({ ...form, corpId: e.target.value })} />
          <input className="field" placeholder="AgentId" value={form.agentId} onChange={(e) => setForm({ ...form, agentId: e.target.value })} />
          <input className="field" placeholder="Secret（可留空）" value={form.wecomSecret} onChange={(e) => setForm({ ...form, wecomSecret: e.target.value })} />
          <button type="button" className="btn-primary !py-2 !text-[11px]" onClick={() => void act(() => api.adminPut('wecom', {
            corpId: form.corpId || 'ww_demo_corp',
            agentId: form.agentId || '1000002',
            secret: form.wecomSecret || undefined,
            status: 'enabled',
          }), '企微配置已保存')}>保存</button>
        </div>
        <div className="mt-2 flex flex-wrap gap-2">
          <a className="btn-ghost !py-1.5 !text-[11px]" href="/api/wecom/callback?code=mock-admin&state=va" target="_blank" rel="noreferrer">模拟企微免登</a>
          <button type="button" className="btn-ghost !py-1.5 !text-[11px]" onClick={() => void act(() => api.adminPost('wecom/test'), '企微测试已执行')}>发送连通性测试</button>
          <span className="text-[10px] text-slate-400">真实 OAuth 与消息下发需企业微信管理员授权。</span>
        </div>
      </Section>

      <Section title="微信小程序 / 服务通知" hint="可配置或模拟，明确边界">
        <div className="grid gap-2 sm:grid-cols-5">
          <input className="field" placeholder="小程序 AppID" value={form.appId} onChange={(e) => setForm({ ...form, appId: e.target.value })} />
          <input className="field" placeholder="AppSecret" value={form.wechatSecret} onChange={(e) => setForm({ ...form, wechatSecret: e.target.value })} />
          <input className="field" placeholder="订阅消息模板 ID" value={form.templateId} onChange={(e) => setForm({ ...form, templateId: e.target.value })} />
          <button type="button" className="btn-primary !py-2 !text-[11px]" onClick={() => void act(() => api.adminPut('wechat', {
            appId: form.appId,
            secret: form.wechatSecret || undefined,
            templateId: form.templateId,
            status: form.appId ? 'enabled' : 'disabled',
          }), '微信配置已保存')}>保存</button>
          <a className="btn-ghost !py-2 !text-[11px] text-center" href="/mp" target="_blank" rel="noreferrer">打开 /mp</a>
        </div>
        <div className="mt-2 grid gap-2 sm:grid-cols-4">
          <select className="field" value={form.studentId} onChange={(e) => setForm({ ...form, studentId: e.target.value })}>
            <option value="">选择学员</option>
            {(data.students?.rows ?? []).map((s: any) => (
              <option key={s.id} value={s.id}>{s.name}</option>
            ))}
          </select>
          <input className="field" placeholder="模板，如 lesson_remind" value={form.wechatTemplate ?? 'lesson_remind'} onChange={(e) => setForm({ ...form, wechatTemplate: e.target.value })} />
          <button
            type="button"
            className="btn-primary !py-2 !text-[11px]"
            disabled={busy || !form.studentId}
            onClick={() => void act(() => api.opsPost('wechat-notify', {
              studentId: form.studentId,
              template: form.wechatTemplate || 'lesson_remind',
              data: { note: '课时提醒' },
            }), '服务通知已记录')}
          >
            发送服务通知
          </button>
          <span className="text-[10px] leading-snug text-slate-400">未配置企业主体 AppID/模板时仅落 simulated 日志，不伪装已发送。</span>
        </div>
        <Table
          cols={['模板', '接收人', '状态', '时间']}
          rows={(data.wechat?.logs ?? []).slice(0, 8).map((l: any) => [l.template, l.user_name ?? '—', l.status, new Date(l.created_at).toLocaleString('zh-CN')])}
        />
        <p className="mt-1 text-[10px] leading-relaxed text-amber-600">{data.wechat?.boundary}</p>
      </Section>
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
