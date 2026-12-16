import { useEffect, useMemo, useState } from 'react';
import {
  api,
  type AdminMember,
  type AdminPermission,
  type AdminRole,
  type AuthInfo,
} from '../api';
import Icon from './Icon';
import PlatformPanel from './PlatformPanel';
import { ROLE_LABELS, SCOPE_LABELS, type RoleKey, type Scope } from '@va/shared';

const ROLE_OPTIONS: RoleKey[] = ['admin', 'principal', 'consultant', 'teacher', 'parent'];
const SCOPE_OPTIONS: Scope[] = ['org', 'campus', 'own', 'class', 'self'];

interface Props {
  open: boolean;
  auth: AuthInfo;
  onClose: () => void;
  notify: (type: 'ok' | 'error', text: string) => void;
}

type SettingsTab = 'llm' | 'webhook' | 'members' | 'roles' | 'platform';

export default function SettingsPanel({ open, onClose, notify }: Props) {
  const [tab, setTab] = useState<SettingsTab>('llm');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [members, setMembers] = useState<AdminMember[]>([]);
  const [campuses, setCampuses] = useState<Array<{ id: string; name: string }>>([]);
  const [roles, setRoles] = useState<AdminRole[]>([]);
  const [permissions, setPermissions] = useState<AdminPermission[]>([]);
  const [selectedRole, setSelectedRole] = useState('consultant');
  const [rolePerms, setRolePerms] = useState<string[]>([]);
  const [llm, setLlm] = useState({
    provider: 'rule',
    baseUrl: '',
    model: '',
    temperature: 0.2,
    maxTokens: 800,
    apiKey: '',
    persona: '',
    scripts: '',
    apiKeyConfigured: false,
  });
  const [webhook, setWebhook] = useState({ enabled: false, url: '' });
  const [newMember, setNewMember] = useState({
    name: '',
    phone: '',
    password: '',
    roleCode: 'consultant' as RoleKey,
    scope: 'own' as Scope,
  });

  const loadAll = async () => {
    setLoading(true);
    try {
      const [settingsRes, membersRes, rolesRes] = await Promise.all([
        api.adminSettings(),
        api.adminMembers(),
        api.adminRoles(),
      ]);
      const s = settingsRes.settings ?? {};
      const l = s.llm ?? {};
      setLlm({
        provider: l.provider ?? 'rule',
        baseUrl: l.baseUrl ?? '',
        model: l.model ?? '',
        temperature: typeof l.temperature === 'number' ? l.temperature : 0.2,
        maxTokens: typeof l.maxTokens === 'number' ? l.maxTokens : 800,
        apiKey: '',
        persona: l.persona ?? '',
        scripts: l.scripts ?? '',
        apiKeyConfigured: Boolean(l.apiKeyConfigured),
      });
      setWebhook({ enabled: Boolean(s.webhook?.enabled), url: s.webhook?.url ?? '' });
      setMembers(membersRes.items);
      setCampuses(membersRes.campuses);
      setRoles(rolesRes.roles);
      setPermissions(rolesRes.permissions);
      const first = rolesRes.roles.find((r) => r.code === selectedRole) ?? rolesRes.roles[0];
      if (first) {
        setSelectedRole(first.code);
        setRolePerms(first.permissions);
      }
    } catch (err) {
      notify('error', (err as Error).message || '加载设置失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open) void loadAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const groupedPermissions = useMemo(() => {
    const map = new Map<string, AdminPermission[]>();
    for (const p of permissions) {
      const arr = map.get(p.resource) ?? [];
      arr.push(p);
      map.set(p.resource, arr);
    }
    return [...map.entries()];
  }, [permissions]);

  const saveLlm = async () => {
    setSaving(true);
    try {
      const payload: Record<string, unknown> = {
        provider: llm.provider,
        baseUrl: llm.baseUrl,
        model: llm.model,
        temperature: Number(llm.temperature),
        maxTokens: Number(llm.maxTokens),
        persona: llm.persona,
        scripts: llm.scripts,
      };
      if (llm.apiKey.trim()) payload.apiKey = llm.apiKey.trim();
      await api.adminSaveSettings({ llm: payload });
      notify('ok', '模型配置已保存');
      setLlm((v) => ({ ...v, apiKey: '', apiKeyConfigured: v.apiKeyConfigured || Boolean(llm.apiKey.trim()) }));
    } catch (err) {
      notify('error', (err as Error).message || '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const saveWebhook = async () => {
    setSaving(true);
    try {
      await api.adminSaveSettings({ webhook });
      notify('ok', 'Webhook 配置已保存');
    } catch (err) {
      notify('error', (err as Error).message || '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const saveMember = async (m: AdminMember) => {
    try {
      await api.adminUpdateMember(m.id, { roleCode: m.roleCode, scope: m.scope, status: m.status });
      notify('ok', `${m.name} 的角色/范围已更新`);
    } catch (err) {
      notify('error', (err as Error).message || '更新失败');
    }
  };

  const createMember = async () => {
    if (!newMember.name || !/^1[3-9]\d{9}$/.test(newMember.phone) || newMember.password.length < 8) {
      notify('error', '请填写姓名、11 位手机号，密码至少 8 位');
      return;
    }
    setSaving(true);
    try {
      await api.adminCreateMember(newMember);
      notify('ok', '成员已创建');
      setNewMember({ name: '', phone: '', password: '', roleCode: 'consultant', scope: 'own' });
      const res = await api.adminMembers();
      setMembers(res.items);
    } catch (err) {
      notify('error', (err as Error).message || '创建失败');
    } finally {
      setSaving(false);
    }
  };

  const saveRolePerms = async () => {
    setSaving(true);
    try {
      await api.adminUpdateRole(selectedRole, rolePerms);
      notify('ok', '角色权限已保存，相关账号下次请求即生效');
      const res = await api.adminRoles();
      setRoles(res.roles);
    } catch (err) {
      notify('error', (err as Error).message || '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const updateMemberField = (id: string, patch: Partial<AdminMember>) => {
    setMembers((list) => list.map((m) => (m.id === id ? { ...m, ...patch } : m)));
  };

  if (!open) return null;

  return (
    <>
      <div className="fixed inset-0 z-40 bg-slate-900/25 backdrop-blur-sm" onClick={onClose} />
      <aside className="fixed inset-y-0 right-0 z-50 flex w-full max-w-[640px] flex-col border-l border-white/70 bg-white/95 shadow-soft backdrop-blur-xl">
        <div className="flex items-center gap-2 px-5 pb-3 pt-5">
          <div>
            <h3 className="text-[15px] font-semibold text-slate-800">机构设置</h3>
            <p className="text-[10.5px] text-slate-400">模型与人设、Webhook、成员与角色权限</p>
          </div>
          <button type="button" className="ml-auto rounded-lg p-1.5 text-slate-400 hover:bg-slate-100" onClick={onClose}>
            <Icon name="x" />
          </button>
        </div>
        <div className="flex gap-1 overflow-x-auto border-b border-slate-100 px-4 pb-2">
          {[
            { key: 'llm', label: '模型与话术' },
            { key: 'webhook', label: 'Webhook' },
            { key: 'members', label: '成员' },
            { key: 'roles', label: '角色权限' },
            { key: 'platform', label: '开放与微信' },
          ].map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => setTab(t.key as SettingsTab)}
              className={`shrink-0 rounded-lg px-2.5 py-1.5 text-[11.5px] font-medium transition ${
                tab === t.key ? 'bg-brand-50 text-brand-700' : 'text-slate-500 hover:bg-slate-50'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 text-[12px]">
          {loading ? <div className="py-16 text-center text-slate-400">加载中…</div> : null}

          {!loading && tab === 'llm' ? (
            <div className="space-y-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block">
                  <span className="mb-1 block text-[11px] text-slate-500">Provider</span>
                  <select className="field" value={llm.provider} onChange={(e) => setLlm({ ...llm, provider: e.target.value })}>
                    <option value="rule">规则模式（无需 Key）</option>
                    <option value="openai">OpenAI 兼容</option>
                  </select>
                </label>
                <label className="block">
                  <span className="mb-1 block text-[11px] text-slate-500">模型名称</span>
                  <input className="field" value={llm.model} onChange={(e) => setLlm({ ...llm, model: e.target.value })} placeholder="gpt-4o-mini" />
                </label>
              </div>
              <label className="block">
                <span className="mb-1 block text-[11px] text-slate-500">Base URL</span>
                <input className="field" value={llm.baseUrl} onChange={(e) => setLlm({ ...llm, baseUrl: e.target.value })} placeholder="https://api.openai.com/v1" />
              </label>
              <label className="block">
                <span className="mb-1 block text-[11px] text-slate-500">
                  API Key {llm.apiKeyConfigured ? '（已配置，留空保持不变）' : '（未配置时使用规则模式）'}
                </span>
                <input
                  type="password"
                  className="field"
                  value={llm.apiKey}
                  onChange={(e) => setLlm({ ...llm, apiKey: e.target.value })}
                  placeholder={llm.apiKeyConfigured ? '已配置，留空不修改' : 'sk-...'}
                />
              </label>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block">
                  <span className="mb-1 block text-[11px] text-slate-500">Temperature</span>
                  <input
                    type="number"
                    step="0.1"
                    min="0"
                    max="2"
                    className="field"
                    value={llm.temperature}
                    onChange={(e) => setLlm({ ...llm, temperature: Number(e.target.value) })}
                  />
                </label>
                <label className="block">
                  <span className="mb-1 block text-[11px] text-slate-500">Max Tokens</span>
                  <input
                    type="number"
                    className="field"
                    value={llm.maxTokens}
                    onChange={(e) => setLlm({ ...llm, maxTokens: Number(e.target.value) })}
                  />
                </label>
              </div>
              <label className="block">
                <span className="mb-1 block text-[11px] text-slate-500">人设（System Prompt）</span>
                <textarea
                  className="field min-h-[76px]"
                  value={llm.persona}
                  onChange={(e) => setLlm({ ...llm, persona: e.target.value })}
                  placeholder="你是机构的招生与教学业务助理……"
                />
              </label>
              <label className="block">
                <span className="mb-1 block text-[11px] text-slate-500">话术与口径</span>
                <textarea
                  className="field min-h-[76px]"
                  value={llm.scripts}
                  onChange={(e) => setLlm({ ...llm, scripts: e.target.value })}
                  placeholder="成交话术、报价口径、禁用表达等"
                />
              </label>
              <button type="button" className="btn-primary !px-4 !py-2 !text-[12px]" disabled={saving} onClick={saveLlm}>
                {saving ? '保存中…' : '保存模型配置'}
              </button>
              <p className="text-[10.5px] leading-relaxed text-slate-400">
                未配置 Key 或调用失败时自动降级规则模式；配置后聊天会走 OpenAI 兼容接口的 function calling。
              </p>
            </div>
          ) : null}

          {!loading && tab === 'webhook' ? (
            <div className="space-y-3">
              <label className="flex items-center gap-2 text-[12px] text-slate-600">
                <input
                  type="checkbox"
                  checked={webhook.enabled}
                  onChange={(e) => setWebhook({ ...webhook, enabled: e.target.checked })}
                />
                启用企微群机器人 / Webhook 推送
              </label>
              <label className="block">
                <span className="mb-1 block text-[11px] text-slate-500">Webhook 地址</span>
                <input
                  className="field"
                  value={webhook.url}
                  onChange={(e) => setWebhook({ ...webhook, url: e.target.value })}
                  placeholder="https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=..."
                />
              </label>
              <button type="button" className="btn-primary !px-4 !py-2 !text-[12px]" disabled={saving} onClick={saveWebhook}>
                {saving ? '保存中…' : '保存 Webhook'}
              </button>
              <p className="text-[10.5px] leading-relaxed text-slate-400">
                任务分派、老师点评、每日待办会推送文本消息到该地址；未配置时仅保留站内通知。
              </p>
            </div>
          ) : null}

          {!loading && tab === 'members' ? (
            <div className="space-y-4">
              <div className="rounded-xl border border-slate-100 p-3">
                <div className="mb-2 text-[11.5px] font-medium text-slate-600">新增成员</div>
                <div className="grid gap-2 sm:grid-cols-2">
                  <input className="field" placeholder="姓名" value={newMember.name} onChange={(e) => setNewMember({ ...newMember, name: e.target.value })} />
                  <input className="field" placeholder="手机号" value={newMember.phone} onChange={(e) => setNewMember({ ...newMember, phone: e.target.value })} />
                  <input
                    type="password"
                    className="field"
                    placeholder="初始密码（≥8 位）"
                    value={newMember.password}
                    onChange={(e) => setNewMember({ ...newMember, password: e.target.value })}
                  />
                  <select
                    className="field"
                    value={newMember.roleCode}
                    onChange={(e) => setNewMember({ ...newMember, roleCode: e.target.value as RoleKey })}
                  >
                    {ROLE_OPTIONS.map((r) => (
                      <option key={r} value={r}>
                        {ROLE_LABELS[r]}
                      </option>
                    ))}
                  </select>
                  <select
                    className="field"
                    value={newMember.scope}
                    onChange={(e) => setNewMember({ ...newMember, scope: e.target.value as Scope })}
                  >
                    {SCOPE_OPTIONS.map((s) => (
                      <option key={s} value={s}>
                        {SCOPE_LABELS[s]}
                      </option>
                    ))}
                  </select>
                </div>
                <button type="button" className="btn-primary mt-2 !px-3 !py-1.5 !text-[11.5px]" disabled={saving} onClick={createMember}>
                  创建成员
                </button>
              </div>

              <div className="space-y-2">
                {members.map((m) => (
                  <div key={m.id} className="rounded-xl border border-slate-100 px-3 py-2.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[12.5px] font-medium text-slate-800">{m.name}</span>
                      <span className="text-[11px] text-slate-400">{m.phone ?? '—'}</span>
                      <span className="pill bg-slate-100 text-slate-500">{m.campusNames.join('、') || '全机构'}</span>
                    </div>
                    <div className="mt-2 grid gap-2 sm:grid-cols-4">
                      <select className="field !py-1 !text-[11px]" value={m.roleCode} onChange={(e) => updateMemberField(m.id, { roleCode: e.target.value })}>
                        {ROLE_OPTIONS.map((r) => (
                          <option key={r} value={r}>
                            {ROLE_LABELS[r]}
                          </option>
                        ))}
                      </select>
                      <select className="field !py-1 !text-[11px]" value={m.scope} onChange={(e) => updateMemberField(m.id, { scope: e.target.value })}>
                        {SCOPE_OPTIONS.map((s) => (
                          <option key={s} value={s}>
                            {SCOPE_LABELS[s]}
                          </option>
                        ))}
                      </select>
                      <select className="field !py-1 !text-[11px]" value={m.status} onChange={(e) => updateMemberField(m.id, { status: e.target.value })}>
                        <option value="active">启用</option>
                        <option value="disabled">停用</option>
                      </select>
                      <button type="button" className="btn-ghost !py-1 !text-[11px]" onClick={() => void saveMember(m)}>
                        保存
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          {!loading && tab === 'roles' ? (
            <div className="space-y-3">
              <div className="flex items-center gap-2">
                <select
                  className="field !w-auto"
                  value={selectedRole}
                  onChange={(e) => {
                    const code = e.target.value;
                    setSelectedRole(code);
                    setRolePerms(roles.find((r) => r.code === code)?.permissions ?? []);
                  }}
                >
                  {roles.map((r) => (
                    <option key={r.code} value={r.code}>
                      {r.name}
                    </option>
                  ))}
                </select>
                {selectedRole === 'admin' ? (
                  <span className="text-[10.5px] text-amber-600">内置管理员权限固定，不可修改</span>
                ) : null}
              </div>
              <div className="space-y-3">
                {groupedPermissions.map(([resource, perms]) => (
                  <div key={resource}>
                    <div className="mb-1 text-[10.5px] font-medium uppercase tracking-wide text-slate-400">{resource}</div>
                    <div className="flex flex-wrap gap-1.5">
                      {perms.map((p) => {
                        const checked = rolePerms.includes(p.code);
                        return (
                          <label
                            key={p.code}
                            className={`flex cursor-pointer items-center gap-1 rounded-lg border px-2 py-1 text-[10.5px] ${
                              checked ? 'border-brand-200 bg-brand-50 text-brand-700' : 'border-slate-200 text-slate-500'
                            }`}
                          >
                            <input
                              type="checkbox"
                              className="hidden"
                              checked={checked}
                              disabled={selectedRole === 'admin'}
                              onChange={() =>
                                setRolePerms((list) =>
                                  checked ? list.filter((c) => c !== p.code) : [...list, p.code],
                                )
                              }
                            />
                            {p.code}
                          </label>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
              <button
                type="button"
                className="btn-primary !px-4 !py-2 !text-[12px]"
                disabled={saving || selectedRole === 'admin'}
                onClick={saveRolePerms}
              >
                {saving ? '保存中…' : '保存角色权限'}
              </button>
            </div>
          ) : null}
          {!loading && tab === 'platform' ? <PlatformPanel notify={notify} /> : null}
        </div>
      </aside>
    </>
  );
}
