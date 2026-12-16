import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { query } from '../../db/client';
import { AppError } from '../../shared/errors';
import { formatDateTime } from '../../shared/text';

interface InviteRow {
  id: string;
  student_name: string;
  scheduled_at: string;
  duration_min: number;
  status: string;
  campus_name: string | null;
  campus_address: string | null;
  course_name: string | null;
  teacher_name: string | null;
  org_name: string;
}

async function loadInvite(token: string): Promise<InviteRow | null> {
  const rows = await query<InviteRow>(
    `select t.id, t.student_name, t.scheduled_at, t.duration_min, t.status,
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

export function registerInviteRoutes(app: FastifyInstance) {
  app.get('/api/invite/:token', async (req) => {
    const { token } = z.object({ token: z.string().min(4) }).parse(req.params);
    const row = await loadInvite(token);
    if (!row) throw new AppError('NOT_FOUND', '邀约链接不存在或已失效', 404);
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
      statusLabel: row.status === 'cancelled' ? '已取消' : '已预约',
    };
  });

  app.get('/i/:token', async (req, reply) => {
    const { token } = z.object({ token: z.string().min(4) }).parse(req.params);
    const row = await loadInvite(token);
    if (!row) {
      reply.type('text/html; charset=utf-8').code(404).send(page('邀约链接无效', '<p class="muted">链接不存在或已失效，请联系招生老师重新获取。</p>'));
      return;
    }
    const cancelled = row.status === 'cancelled';
    const body = `
      <div class="badge">${esc(row.org_name)}</div>
      <h1>${esc(row.student_name.slice(0, 1))}** 的试听邀约</h1>
      <p class="muted">${cancelled ? '本次试听已取消' : '请按以下时间到店体验课程'}</p>
      <div class="card ${cancelled ? 'cancelled' : ''}">
        <div class="row"><span>课程</span><strong>${esc(row.course_name ?? '待定')}</strong></div>
        <div class="row"><span>时间</span><strong>${esc(formatDateTime(row.scheduled_at))}</strong></div>
        <div class="row"><span>时长</span><strong>${esc(row.duration_min)} 分钟</strong></div>
        <div class="row"><span>校区</span><strong>${esc(row.campus_name ?? '—')}</strong></div>
        <div class="row"><span>地址</span><strong>${esc(row.campus_address ?? '—')}</strong></div>
        <div class="row"><span>老师</span><strong>${esc(row.teacher_name ?? '到店安排')}</strong></div>
      </div>
      <p class="tip">请提前 10 分钟到店。如需调整时间，请直接联系您的招生顾问。</p>`;
    reply.type('text/html; charset=utf-8').send(page('试听邀约', body));
  });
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
</style></head>
<body><div class="wrap">${body}</div></body></html>`;
}
