import type { Card } from '@va/shared';

export interface DemoUser {
  id: string;
  name: string;
  roleKey: string;
  roleName: string;
  scope: string;
  campusIds: string[];
}

export interface AuthInfo {
  token: string;
  user: DemoUser;
  org: { id: string; name: string; code?: string };
  permissions?: string[];
  demo?: boolean;
}

export interface NotificationItem {
  id: string;
  kind: string;
  title: string;
  body: string;
  payload: Record<string, any>;
  channel: string;
  status: string;
  readAt: string | null;
  createdAt: string;
}

export interface AdminMember {
  id: string;
  name: string;
  phone: string | null;
  status: string;
  roleCode: string;
  roleName: string;
  scope: string;
  campusIds: string[];
  campusNames: string[];
  lastLoginAt: string | null;
}

export interface AdminRole {
  code: string;
  name: string;
  description: string;
  is_system: boolean;
  permissions: string[];
}

export interface AdminPermission {
  code: string;
  resource: string;
  action: string;
  description: string;
}

export interface SessionSummary {
  id: string;
  kind: 'inbox' | 'task' | 'adhoc';
  title: string;
  taskId: string | null;
  lastMessageAt: string;
  unread: number;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  cards: Card[];
  toolCalls: Array<{ name: string; status: string }>;
  createdAt: string;
  clientMsgId?: string | null;
}

export interface ViewData {
  view: string;
  columns: Array<{ key: string; label: string }>;
  rows: Array<Record<string, any>>;
  total: number;
  page: number;
  pageSize: number;
}

export interface SseEvent {
  event: string;
  data: any;
}

export interface ParentOverview {
  children: Array<{
    id: string;
    name: string;
    class_name: string | null;
    course_name: string | null;
    campus_name: string | null;
    status: string;
  }>;
  schedules: Array<{ id: string; start_at: string; end_at: string; room: string | null; class_name: string; course_name: string; teacher_name: string | null }>;
  attendance: Array<{ id: string; class_date: string; status: string; lesson_units: number; note: string | null; student_name: string; class_name: string; course_name: string }>;
  lessons: Array<{ id: string; course_name: string; class_name: string | null; total_lessons: number; used_lessons: number; remaining_lessons: number; expires_at: string | null; status: string; student_name: string }>;
  comments: Array<{ id: string; kind: string; score: number | null; content: string; created_at: string; student_name: string; teacher_name: string | null }>;
  notifications: Array<{ id: string; kind: string; title: string; body: string; status: string; created_at: string }>;
  bills: Array<{ id: string; title: string; amount_due: number; amount_paid: number; status: string; due_date: string | null; student_name: string }>;
  payments: Array<{ id: string; direction: string; amount: number; method: string; paid_at: string; note: string | null; bill_title: string | null; student_name: string }>;
  contracts: Array<{ id: string; title: string; total_amount: number; total_lessons: number; start_date: string; end_date: string; status: string; signed_at: string | null; signed_by: string | null; student_name: string }>;
  homework: Array<{ id: string; title: string; content: string; due_at: string | null; status: string; created_at: string; submission: { status: string; score: number | null; feedback: string | null; submitted_at: string | null } | null }>;
  messages: Array<{ id: string; direction: string; content: string; status: string; created_at: string; student_name: string }>;
  leaves: Array<{ id: string; reason: string | null; status: string; created_at: string; decided_at: string | null; student_name: string }>;
  arrivals: Array<{ id: string; event: string; source: string; occurred_at: string; student_name: string }>;
  assessments: Array<{ id: string; title: string; score: number; full_score: number; weak_points: string | null; report: string | null; created_at: string; student_name: string }>;
  reminders: Array<{ kind: string; title: string; detail: string }>;
  generatedAt: string;
}

const TOKEN_KEY = 'va_token';
const AUTH_KEY = 'va_auth';

/** /m、/offline、/h5 使用独立会话，避免家长/老师在同一浏览器串号 */
function surfacePrefix(): string {
  const path = window.location.pathname;
  if (path.startsWith('/h5')) return 'h5_';
  if (path.startsWith('/mp')) return 'mp_';
  if (path.startsWith('/m') || path.startsWith('/offline')) return 'm_';
  return '';
}
function tokenKey() {
  return `${surfacePrefix()}${TOKEN_KEY}`;
}
function authKey() {
  return `${surfacePrefix()}${AUTH_KEY}`;
}

export function saveAuth(auth: AuthInfo | null) {
  if (!auth) {
    localStorage.removeItem(tokenKey());
    localStorage.removeItem(authKey());
    return;
  }
  localStorage.setItem(tokenKey(), auth.token);
  localStorage.setItem(authKey(), JSON.stringify(auth));
}

export function loadAuth(): AuthInfo | null {
  const token = localStorage.getItem(tokenKey());
  const raw = localStorage.getItem(authKey());
  if (!token || !raw) return null;
  try {
    const parsed = JSON.parse(raw) as AuthInfo;
    return { ...parsed, token };
  } catch {
    return null;
  }
}

export function getToken(): string | null {
  return localStorage.getItem(tokenKey());
}

export class ApiError extends Error {
  constructor(
    public code: string,
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

async function request<T>(path: string, opts: RequestInit = {}): Promise<T> {
  const token = getToken();
  const headers: Record<string, string> = { ...(opts.headers as Record<string, string>) };
  if (opts.body) headers['content-type'] = 'application/json';
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(path, { ...opts, headers });
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) {
    const err = data?.error;
    throw new ApiError(err?.code ?? 'HTTP_ERROR', err?.message ?? `请求失败（${res.status}）`, res.status);
  }
  return data as T;
}

export const api = {
  login: (phone: string, password: string, orgCode?: string) =>
    request<AuthInfo>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ phone, password, ...(orgCode ? { orgCode } : {}) }),
    }),
  register: (input: { orgName: string; name: string; phone: string; password: string; orgCode?: string }) =>
    request<AuthInfo>('/api/auth/register', { method: 'POST', body: JSON.stringify(input) }),
  demoLogin: (roleKey: string, userId?: string) =>
    request<AuthInfo>('/api/auth/demo-login', {
      method: 'POST',
      body: JSON.stringify({ roleKey, ...(userId ? { userId } : {}) }),
    }),
  me: () => request<any>('/api/me'),
  ready: () => request<any>('/readyz'),
  sessions: () => request<{ items: SessionSummary[]; total: number }>('/api/sessions'),
  createSession: (title = '临时查询') =>
    request<SessionSummary>('/api/sessions', { method: 'POST', body: JSON.stringify({ kind: 'adhoc', title }) }),
  messages: (sessionId: string, cursor?: string | null) =>
    request<{ items: ChatMessage[]; nextCursor: string | null }>(
      `/api/sessions/${sessionId}/messages${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`,
    ),
  confirm: (actionId: string) =>
    request<{ status: string; messageId?: string; replay?: boolean }>(`/api/actions/${actionId}/confirm`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  cancel: (actionId: string) =>
    request<{ status: string }>(`/api/actions/${actionId}/cancel`, { method: 'POST', body: JSON.stringify({}) }),
  digest: () => request<any>('/api/digest/run', { method: 'POST', body: JSON.stringify({}) }),
  view: (name: string, params: Record<string, string | number> = {}) => {
    const qs = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])).toString();
    return request<ViewData>(`/api/views/${name}${qs ? `?${qs}` : ''}`);
  },
  opsGet: <T = any>(path: string, params: Record<string, string | number> = {}) => {
    const qs = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])).toString();
    return request<T>(`/api/ops/${path}${qs ? `?${qs}` : ''}`);
  },
  opsPost: <T = any>(path: string, body: Record<string, unknown> = {}) =>
    request<T>(`/api/ops/${path}`, { method: 'POST', body: JSON.stringify(body) }),
  adminGet: <T = any>(path: string) => request<T>(`/api/admin/${path}`),
  adminPost: <T = any>(path: string, body: Record<string, unknown> = {}) =>
    request<T>(`/api/admin/${path}`, { method: 'POST', body: JSON.stringify(body) }),
  adminPut: <T = any>(path: string, body: Record<string, unknown> = {}) =>
    request<T>(`/api/admin/${path}`, { method: 'PUT', body: JSON.stringify(body) }),
  parentGet: <T = any>(path: string) => request<T>(`/api/parent/${path}`),
  parentPost: <T = any>(path: string, body: Record<string, unknown> = {}) =>
    request<T>(`/api/parent/${path}`, { method: 'POST', body: JSON.stringify(body) }),
  publicGet: <T = any>(path: string) => request<T>(`/api/public/${path}`),
  publicPost: <T = any>(path: string, body: Record<string, unknown> = {}) =>
    request<T>(`/api/public/${path}`, { method: 'POST', body: JSON.stringify(body) }),
  demoState: () => request<{ ok: boolean; counts: Record<string, number> }>('/api/demo/state'),
  reset: () => request<{ ok: boolean; counts: Record<string, number> }>('/api/demo/reset', {
    method: 'POST',
    body: JSON.stringify({ confirm: true }),
  }),
  notifications: (status?: string) =>
    request<{ items: NotificationItem[]; unread: number }>(
      `/api/notifications${status ? `?status=${status}` : ''}`,
    ),
  readNotification: (id: string) =>
    request<{ ok: boolean }>(`/api/notifications/${id}/read`, { method: 'POST', body: JSON.stringify({}) }),
  readAllNotifications: () =>
    request<{ ok: boolean }>('/api/notifications/read-all', { method: 'POST', body: JSON.stringify({}) }),
  reportSummary: (period: string, campusId?: string) =>
    request<any>(`/api/reports/summary?period=${encodeURIComponent(period)}${campusId ? `&campusId=${campusId}` : ''}`),
  parentOverview: () => request<ParentOverview>('/api/parent/overview'),
  adminMembers: () =>
    request<{ items: AdminMember[]; campuses: Array<{ id: string; name: string }> }>('/api/admin/members'),
  adminCreateMember: (input: {
    name: string;
    phone: string;
    password: string;
    roleCode: string;
    scope: string;
    campusIds?: string[];
  }) => request<{ id: string; ok: boolean }>('/api/admin/members', { method: 'POST', body: JSON.stringify(input) }),
  adminUpdateMember: (id: string, input: Record<string, unknown>) =>
    request<{ ok: boolean }>(`/api/admin/members/${id}`, { method: 'PATCH', body: JSON.stringify(input) }),
  adminRoles: () => request<{ roles: AdminRole[]; permissions: AdminPermission[] }>('/api/admin/roles'),
  adminUpdateRole: (code: string, permissionCodes: string[]) =>
    request<{ ok: boolean; permissions: string[] }>(`/api/admin/roles/${code}`, {
      method: 'PATCH',
      body: JSON.stringify({ permissionCodes }),
    }),
  adminSettings: () => request<{ org: { name: string; code: string }; settings: any }>('/api/admin/settings'),
  adminSaveSettings: (input: Record<string, unknown>) =>
    request<{ ok: boolean; settings: any }>('/api/admin/settings', { method: 'PUT', body: JSON.stringify(input) }),
  download: async (path: string, filename: string) => {
    const token = getToken();
    const res = await fetch(path, { headers: token ? { authorization: `Bearer ${token}` } : {} });
    if (!res.ok) throw new ApiError('HTTP_ERROR', `导出失败（${res.status}）`, res.status);
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  },
};

/** POST SSE：逐事件回调，返回完整事件列表（便于调试） */
export async function streamMessage(
  sessionId: string,
  text: string,
  clientMsgId: string,
  onEvent: (ev: SseEvent) => void,
): Promise<void> {
  const token = getToken();
  const res = await fetch(`/api/sessions/${sessionId}/messages`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      accept: 'text/event-stream',
    },
    body: JSON.stringify({ clientMsgId, text }),
  });
  if (!res.ok) {
    const body = await res.text();
    let code = 'HTTP_ERROR';
    let message = `请求失败（${res.status}）`;
    try {
      const parsed = JSON.parse(body)?.error;
      if (parsed) {
        code = parsed.code;
        message = parsed.message;
      }
    } catch {
      /* ignore */
    }
    throw new ApiError(code, message, res.status);
  }
  if (!res.body) throw new ApiError('STREAM_ERROR', '浏览器不支持流式响应', 500);

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx = buffer.indexOf('\n\n');
    while (idx >= 0) {
      const chunk = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      let event = 'message';
      const dataLines: string[] = [];
      for (const line of chunk.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
      }
      if (dataLines.length) {
        try {
          onEvent({ event, data: JSON.parse(dataLines.join('\n')) });
        } catch {
          /* ignore malformed frame */
        }
      }
      idx = buffer.indexOf('\n\n');
    }
  }
}
