import crypto from 'node:crypto';
import { env } from '../../config/env';
import { query } from '../../db/client';
import type { CardTableMeta } from '@va/shared';

export interface WebhookResult {
  skipped: boolean;
  ok: boolean;
  error?: string;
}

const SELF_ECHO_PREFIX = 'self://webhook-echo';
export const EVENT_CATALOG = [
  { event: 'lead.created', label: '线索创建（含渠道/活动报名）' },
  { event: 'trial.created', label: '试听预约' },
  { event: 'attendance.marked', label: '考勤点名' },
  { event: 'comment.created', label: '老师点评' },
  { event: 'homework.created', label: '布置作业' },
  { event: 'payment.received', label: '收款到账' },
  { event: 'contract.signed', label: '合同签署' },
  { event: 'schedule.rescheduled', label: '调课' },
  { event: 'schedule.cancelled', label: '停课' },
  { event: 'schedule.campus_changed', label: '跨校区调课' },
  { event: 'task.created', label: '任务分派' },
  { event: 'referral.created', label: '转介绍推荐' },
  { event: 'student.converted', label: '试听转学员' },
];

function expandUrl(url: string): string {
  if (url.startsWith(SELF_ECHO_PREFIX)) {
    return `${env.PUBLIC_BASE_URL.replace(/\/$/, '')}/api/public/webhook-echo`;
  }
  return url;
}

/** 企微群机器人/通用 Webhook：未配置时静默跳过，失败只记录不阻塞业务 */
export async function sendWebhook(orgId: string, content: string): Promise<WebhookResult> {
  let settings: any = {};
  try {
    const rows = await query<{ settings: any }>(`select settings from org where id=$1`, [orgId]);
    settings = rows[0]?.settings ?? {};
  } catch {
    return { skipped: true, ok: false, error: '读取机构配置失败' };
  }
  const hook = settings.webhook ?? {};
  if (!hook.enabled || !hook.url) return { skipped: true, ok: false };
  try {
    const res = await fetch(String(hook.url), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ msgtype: 'text', text: { content } }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return { skipped: false, ok: false, error: `HTTP ${res.status}` };
    return { skipped: false, ok: true };
  } catch (err) {
    return { skipped: false, ok: false, error: err instanceof Error ? err.message : 'webhook 调用失败' };
  }
}

/** 业务事务内不等待外部请求：异步推送，失败不影响主流程 */
export function notifyWebhook(orgId: string, content: string): void {
  void sendWebhook(orgId, content)
    .then((r) => {
      if (!r.skipped && !r.ok) console.warn('[webhook] failed', r.error);
    })
    .catch(() => undefined);
}

async function postOnce(target: {
  id: string;
  org_id: string;
  url: string;
  secret: string | null;
}, event: string, payload: Record<string, unknown>) {
  const url = expandUrl(target.url);
  const body = JSON.stringify({ event, id: crypto.randomUUID(), occurredAt: new Date().toISOString(), data: payload });
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'x-va-event': event,
    'x-va-delivery': crypto.randomUUID(),
  };
  if (target.secret) {
    headers['x-va-signature'] = `sha256=${crypto.createHmac('sha256', target.secret).update(body).digest('hex')}`;
  }
  try {
    const res = await fetch(url, { method: 'POST', headers, body, signal: AbortSignal.timeout(3000) });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    return { ok: true, error: '' };
  } catch (err) {
    return { ok: false, error: (err instanceof Error ? err.message : '投递失败').slice(0, 180) };
  }
}

export interface DeliveryRow {
  id: string;
  event: string;
  status: string;
  attempts: number;
  last_error: string | null;
  subscription_id: string;
}

/** 真实 HTTP 投递：先落 pending 记录，再请求，最后回写 success/failed 与重试时间 */
export async function dispatchEvent(
  orgId: string,
  event: string,
  payload: Record<string, unknown>,
): Promise<{ event: string; subscriptions: number; deliveries: DeliveryRow[] }> {
  const subs = await query<any>(
    `select id, org_id, url, secret from webhook_subscription
     where org_id=$1 and status='active' and $2 = any(events)`,
    [orgId, event],
  );
  const deliveries: DeliveryRow[] = [];
  for (const sub of subs) {
    const inserted = await query<{ id: string }>(
      `insert into webhook_delivery (org_id, subscription_id, event, payload, status, attempts)
       values ($1,$2,$3,$4,'pending',1) returning id`,
      [orgId, sub.id, event, JSON.stringify(payload)],
    );
    const deliveryId = inserted[0].id;
    const result = await postOnce(sub, event, payload);
    await query(
      `update webhook_delivery set status=$1, last_error=$2,
         next_retry_at=case when $1='failed' then now() + interval '5 minutes' else null end
       where id=$3`,
      [result.ok ? 'success' : 'failed', result.ok ? null : result.error, deliveryId],
    );
    deliveries.push({
      id: deliveryId,
      event,
      status: result.ok ? 'success' : 'failed',
      attempts: 1,
      last_error: result.ok ? null : result.error,
      subscription_id: sub.id,
    });
  }
  return { event, subscriptions: subs.length, deliveries };
}

/** 手动重试单条投递 */
export async function retryDelivery(orgId: string, id: string) {
  const rows = await query<any>(
    `select d.*, s.url, s.secret, s.org_id as sub_org from webhook_delivery d
     join webhook_subscription s on s.id=d.subscription_id
     where d.org_id=$1 and d.id=$2`,
    [orgId, id],
  );
  const d = rows[0];
  if (!d) return null;
  const result = await postOnce(
    { id: d.subscription_id, org_id: orgId, url: d.url, secret: d.secret },
    d.event,
    d.payload ?? {},
  );
  const attempts = Number(d.attempts ?? 0) + 1;
  await query(
    `update webhook_delivery set status=$1, attempts=$2, last_error=$3,
       next_retry_at=case when $1='failed' and $2 < 5 then now() + interval '5 minutes' else null end
     where id=$4`,
    [result.ok ? 'success' : 'failed', attempts, result.ok ? null : result.error, id],
  );
  return { ok: result.ok, status: result.ok ? 'success' : 'failed', attempts, error: result.error || null };
}

/** 扫描到期失败投递并自动重试（最多 5 次） */
export async function retryDueDeliveries(orgId: string, limit = 20) {
  const rows = await query<any>(
    `select id from webhook_delivery
     where org_id=$1 and status='failed' and attempts < 5
       and (next_retry_at is null or next_retry_at <= now())
     order by created_at asc limit $2`,
    [orgId, limit],
  );
  const results: Array<Record<string, unknown>> = [];
  for (const row of rows) {
    const r = await retryDelivery(orgId, row.id);
    if (r) results.push({ id: row.id, ...r });
  }
  return { scanned: rows.length, retried: results.length, results };
}

const EVENT_BY_TOOL: Record<string, string> = {
  'lead.create': 'lead.created',
  'lead.assign': 'lead.created',
  'lead.claim': 'lead.created',
  'trial.create': 'trial.created',
  'attendance.mark': 'attendance.marked',
  'comment.create': 'comment.created',
  'homework.create': 'homework.created',
  'finance.payment.receive': 'payment.received',
  'contract.sign': 'contract.signed',
  'schedule.reschedule': 'schedule.rescheduled',
  'schedule.cancel': 'schedule.cancelled',
  'schedule.transfer_campus': 'schedule.campus_changed',
  'task.create': 'task.created',
  'referral.create': 'referral.created',
  'student.convert': 'student.converted',
};

/** Agent 工具执行成功后触发订阅投递；只对真实业务写生效，缓存写不触发 */
export async function emitToolEvent(input: {
  orgId: string;
  toolName: string;
  tables: CardTableMeta[];
  resourceId?: string | null;
  after?: Record<string, unknown> | null;
}): Promise<void> {
  const event = EVENT_BY_TOOL[input.toolName];
  if (!event) return;
  const businessWrite = input.tables.some((t) => t.op === 'write' && t.rows > 0);
  if (!businessWrite) return;
  try {
    await dispatchEvent(input.orgId, event, {
      tool: input.toolName,
      resourceId: input.resourceId ?? null,
      ...(input.after ?? {}),
    });
  } catch (err) {
    console.warn('[webhook] dispatch failed', (err as Error).message);
  }
}
