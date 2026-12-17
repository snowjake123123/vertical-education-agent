import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { query } from '../../db/client';
import { AppError } from '../../shared/errors';
import { formatDateTime } from '../../shared/text';

interface InviteRow {
  id: string;
  org_id: string;
  student_name: string;
  scheduled_at: string;
  duration_min: number;
  status: string;
  feedback: Record<string, any>;
  campus_name: string | null;
  campus_address: string | null;
  course_name: string | null;
  teacher_name: string | null;
  org_name: string;
}

function expired(row: InviteRow) {
  const end = new Date(row.scheduled_at).getTime() + Number(row.duration_min) * 60_000;
  return end < Date.now() && ['booked', 'confirmed'].includes(row.status);
}

function statusLabel(row: InviteRow) {
  if (row.status === 'cancelled') return '已取消';
  if (row.status === 'converted') return '已报名';
  if (row.status === 'attended') return '已到访';
  if (row.status === 'no_show') return '未到访';
  if (expired(row)) return '已过期';
  if (row.status === 'confirmed') return '已确认';
  return '已预约';
}

async function loadInvite(token: string): Promise<InviteRow | null> {
  const rows = await query<InviteRow>(
    `select t.id, t.org_id, t.student_name, t.scheduled_at, t.duration_min, t.status, t.feedback,
            ca.name as campus_name, ca.address as campus_address,
            co.name as course_name, te.name as teacher_name, o.name as org_name
     from trial t
     join org o on o.id=t.org_id
     left join campus ca on ca.id=t.campus_id
     left join course co on co.id=t.course_id
     left join app_user te on te.id=t.teacher_id
     where t.invite_token=$1 limit 1`,
    [token],
  );
  return rows[0] ?? null;
}

function esc(v: unknown): string {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function confirmInvite(token: string) {
  const row = await loadInvite(token);
  if (!row) throw new AppError('NOT_FOUND', '邀约链接不存在或已失效', 404);
  if (expired(row)) throw new AppError('CONFLICT', '邀约已过期，请联系招生老师重新安排', 410);
  if (!['booked', 'confirmed'].includes(row.status)) {
    throw new AppError('CONFLICT', `当前邀约状态为「${statusLabel(row)}」，无法确认`, 409);
  }
  await query(
    `update trial set status='confirmed',
       feedback=jsonb_set(coalesce(feedback,'{}'::jsonb),'{confirmedAt}',to_jsonb(now()),true),
       updated_at=now() where id=$1 and org_id=$2`,
    [row.id, row.org_id],
  );
  return { ...row, status: 'confirmed' };
}

async function rescheduleInvite(token: string, scheduledAt: string, reason?: string) {
  const row = await loadInvite(token);
  if (!row) throw new AppError('NOT_FOUND', '邀约链接不存在或已失效', 404);
  if (expired(row)) throw new AppError('CONFLICT', '邀约已过期，请联系招生老师重新安排', 410);
  if (!['booked', 'confirmed'].includes(row.status)) {
    throw new AppError('CONFLICT', `当前邀约状态为「${statusLabel(row)}」，无法改期`, 409);
  }
  const next = new Date(scheduledAt);
  if (Number.isNaN(next.getTime()) || next.getTime() <= Date.now()) throw new AppError('VALIDATION_FAILED', '请选择未来的时间', 400);
  await query(
    `update trial set scheduled_at=$1::timestamptz, status='confirmed',
       feedback=jsonb_set(
         jsonb_set(coalesce(feedback,'{}'::jsonb),'{rescheduledAt}',to_jsonb(now()),true),
         '{rescheduleHistory}',
         coalesce(feedback->'rescheduleHistory','[]'::jsonb) || jsonb_build_array(jsonb_build_object('from', scheduled_at, 'to', $1::timestamptz, 'reason', $2::text)),
         true),
       updated_at=now() where id=$3 and org_id=$4`,
    [next.toISOString(), reason ?? null, row.id, row.org_id],
  );
  return { ...row, scheduled_at: next.toISOString(), status: 'confirmed' };
}

export function registerInviteRoutes(app: FastifyInstance) {
  app.get('/api/invite/:token', async (req) => {
    const { token } = z.object({ token: z.string().min(4) }).parse(req.params);
    const row = await loadInvite(token);
    if (!row) throw new AppError('NOT_FOUND', '邀约链接不存在或已失效', 404);
    const isExpired = expired(row);
    return {
      trialId: row.id,
      childLabel: `${row.student_name.slice(0, 1)}**`,
      scheduledAt: row.scheduled_at,
      durationMin: row.duration_min,
      courseName: row.course_name,
      teacherName: row.teacher_name,
      campusName: row.campus_name,
      campusAddress: row.campus_address,
      orgName: row.org_name,
      status: row.status,
      statusLabel: statusLabel(row),
      expired: isExpired,
      canConfirm: !isExpired && ['booked', 'confirmed'].includes(row.status),
      canReschedule: !isExpired && ['booked', 'confirmed'].includes(row.status),
      confirmedAt: row.feedback?.confirmedAt ?? null,
      rescheduledAt: row.feedback?.rescheduledAt ?? null,
    };
  });

  app.post('/api/invite/:token/confirm', async (req) => {
    const { token } = z.object({ token: z.string().min(4) }).parse(req.params);
    const row = await confirmInvite(token);
    return { ok: true, trialId: row.id, status: 'confirmed', scheduledAt: row.scheduled_at };
  });

  app.post('/api/invite/:token/reschedule', async (req) => {
    const { token } = z.object({ token: z.string().min(4) }).parse(req.params);
    const body = z.object({ scheduledAt: z.string().min(10), reason: z.string().max(100).optional() }).parse(req.body ?? {});
    const row = await rescheduleInvite(token, body.scheduledAt, body.reason);
    return { ok: true, trialId: row.id, status: 'confirmed', scheduledAt: row.scheduled_at };
  });

  const renderPage = async (token: string) => {
    const row = await loadInvite(token);
    if (!row) return { code: 404, html: page('邀约链接无效', '<p class="muted">链接不存在或已失效，请联系招生老师重新获取。</p>') };
    const closed = !['booked', 'confirmed'].includes(row.status) || expired(row);
    const actionBlock = closed
      ? `<p class="tip">${expired(row) ? '本次邀约已过期' : `当前状态：${esc(statusLabel(row))}`}，请联系招生老师重新安排。</p>`
      : `<div class="actions">
           <button id="confirm" class="primary">确认到场</button>
           <div class="resched">
             <input id="at" type="datetime-local" />
             <button id="reschedule" class="ghost">改期</button>
           </div>
         </div>
         <p id="msg" class="tip"></p>
         <script>
           const token = ${JSON.stringify(token)};
           const msg = document.getElementById('msg');
           async function call(path, body){
             msg.textContent = '提交中…';
             const r = await fetch(path, {method:'POST', headers:{'content-type':'application/json'}, body: JSON.stringify(body||{})});
             const d = await r.json().catch(()=>({}));
             msg.textContent = r.ok ? '已提交：' + (d.scheduledAt ? new Date(d.scheduledAt).toLocaleString('zh-CN') : '确认成功') : ((d.error&&d.error.message)||'提交失败');
             if (r.ok) setTimeout(()=>location.reload(), 800);
           }
           document.getElementById('confirm').onclick = () => call('/api/invite/'+token+'/confirm');
           document.getElementById('reschedule').onclick = () => {
             const v = document.getElementById('at').value;
             if (!v) { msg.textContent = '请选择新的时间'; return; }
             call('/api/invite/'+token+'/reschedule', {scheduledAt: new Date(v).toISOString()});
           };
         </script>`;
    const body = `
      <div class="badge">${esc(row.org_name)}</div>
      <h1>${esc(row.student_name.slice(0, 1))}** 的试听邀约</h1>
      <p class="muted">${esc(statusLabel(row))}${closed ? '' : ' · 可确认或改期'}</p>
      <div class="card ${closed ? 'cancelled' : ''}">
        <div class="row"><span>课程</span><strong>${esc(row.course_name ?? '待定')}</strong></div>
        <div class="row"><span>时间</span><strong>${esc(formatDateTime(row.scheduled_at))}</strong></div>
        <div class="row"><span>时长</span><strong>${esc(row.duration_min)} 分钟</strong></div>
        <div class="row"><span>校区</span><strong>${esc(row.campus_name ?? '—')}</strong></div>
        <div class="row"><span>地址</span><strong>${esc(row.campus_address ?? '—')}</strong></div>
        <div class="row"><span>老师</span><strong>${esc(row.teacher_name ?? '到店安排')}</strong></div>
      </div>
      ${actionBlock}
      <p class="tip">请提前 10 分钟到店。如需帮助，请联系您的招生顾问。</p>`;
    return { code: 200, html: page('试听邀约', body) };
  };

  for (const path of ['/i/:token', '/t/:token']) {
    app.get(path, async (req, reply) => {
      const { token } = z.object({ token: z.string().min(4) }).parse(req.params);
      const { code, html } = await renderPage(token);
      reply.type('text/html; charset=utf-8').code(code).send(html);
    });
  }
}

function page(title: string, body: string): string {
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>${esc(title)}</title>
<style>
  :root{color-scheme:light}
  *{box-sizing:border-box}
  body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;
       background:linear-gradient(160deg,#eef4ff,#f8fbff 45%,#eefaf5);font-family:-apple-system,
       "PingFang SC","Microsoft YaHei",system-ui,sans-serif;color:#16233a;padding:24px}
  .wrap{width:100%;max-width:440px;background:#fff;border-radius:22px;padding:28px 24px;
        box-shadow:0 24px 60px rgba(30,64,175,.12);border:1px solid #e8eefb}
  .badge{display:inline-block;font-size:12px;color:#2563eb;background:#eff6ff;border:1px solid #dbeafe;
         padding:5px 10px;border-radius:999px;margin-bottom:14px}
  h1{font-size:21px;margin:0 0 6px}
  .muted{color:#64748b;font-size:13px;margin:0 0 18px}
  .card{background:#f8fafc;border:1px solid #eef2f7;border-radius:16px;padding:8px 16px}
  .card.cancelled{opacity:.55;text-decoration:line-through}
  .row{display:flex;justify-content:space-between;gap:16px;padding:11px 0;border-bottom:1px dashed #e2e8f0;font-size:14px}
  .row:last-child{border-bottom:none}
  .row span{color:#64748b}
  .row strong{text-align:right;font-weight:600}
  .tip{font-size:12px;color:#94a3b8;line-height:1.7;margin:18px 0 0}
  p{line-height:1.6}
  .actions{margin-top:18px;display:grid;gap:10px}
  .actions button{border:none;border-radius:12px;padding:12px 16px;font-size:14px;font-weight:600;cursor:pointer}
  .actions .primary{background:#2563eb;color:#fff}
  .actions .ghost{background:#eff6ff;color:#1d4ed8;border:1px solid #dbeafe}
  .resched{display:flex;gap:8px}
  .resched input{flex:1;min-width:0;border:1px solid #dbeafe;border-radius:12px;padding:10px;font-size:13px}
</style></head>
<body><div class="wrap">${body}</div></body></html>`;
}
