import crypto from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { query } from '../../db/client';
import { ConflictError, ForbiddenError, NotFoundError } from '../../shared/errors';
import { auditRest, requirePermission } from '../ops/service';

interface AdapterDef {
  provider: string;
  name: string;
  kind: 'channel' | 'insurance' | 'competition' | 'live';
  required: string[];
  boundary: string;
}

export const ADAPTERS: AdapterDef[] = [
  {
    provider: 'meituan',
    name: '美团到店',
    kind: 'channel',
    required: ['appKey', 'appSecret'],
    boundary: '美团开放平台未授权（unconfigured）：仅保留配置位与回调协议，不拉取真实订单',
  },
  {
    provider: 'douyin',
    name: '抖音来客',
    kind: 'channel',
    required: ['clientKey', 'clientSecret'],
    boundary: '抖音来客未授权（unconfigured）：仅保留配置位与回调协议，不拉取真实订单',
  },
  {
    provider: 'insurance',
    name: '保险投保',
    kind: 'insurance',
    required: ['partnerId', 'partnerSecret'],
    boundary: '保险经纪资质与投保接口未接入（unconfigured）：仅本地草稿登记',
  },
  {
    provider: 'competition',
    name: '赛事/考级',
    kind: 'competition',
    required: ['partnerId', 'partnerSecret'],
    boundary: '赛事/考级主办方接口未接入（unconfigured）：仅本地证书登记',
  },
  {
    provider: 'live',
    name: 'ClassIn / 小鹅通直播',
    kind: 'live',
    required: ['appId', 'appSecret'],
    boundary: '直播平台未接入（unconfigured）：不返回真实房间与回放地址',
  },
];

const MASK_KEY = /(secret|key|token|password)/i;

function maskConfig(config: Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(config)) {
    out[k] = MASK_KEY.test(k) ? (typeof v === 'string' && v.length > 4 ? `****${v.slice(-4)}` : '****') : v;
  }
  return out;
}

function signature(secret: string, provider: string, eventId: string, event: string) {
  return crypto.createHmac('sha256', secret).update(`${provider}:${eventId}:${event}`).digest('hex');
}

async function configOf(orgId: string, provider: string) {
  return (await query<any>(`select * from ecosystem_config where org_id=$1 and provider=$2`, [orgId, provider]))[0] ?? null;
}

async function log(req: FastifyRequest, action: string, resourceType: string, resourceId: string | null, after: Record<string, unknown>) {
  await auditRest({
    auth: req.auth,
    requestId: String(req.id),
    action,
    resourceType,
    resourceId,
    after,
    ip: req.ip,
    userAgent: req.headers['user-agent'] ?? null,
  });
}

export function registerEcosystemRoutes(app: FastifyInstance) {
  app.get('/api/ops/ecosystem/adapters', { preHandler: app.authenticate }, async (req) => {
    requirePermission(req.auth, 'org:manage');
    const rows = await query<any>(`select * from ecosystem_config where org_id=$1`, [req.auth.orgId]);
    const map = new Map(rows.map((r) => [r.provider, r]));
    return {
      items: ADAPTERS.map((def) => {
        const row = map.get(def.provider);
        const configured = row?.status === 'configured';
        return {
          provider: def.provider,
          name: def.name,
          kind: def.kind,
          status: configured ? 'configured' : row?.status === 'disabled' ? 'disabled' : 'unconfigured',
          requiredKeys: def.required,
          config: configured ? maskConfig(row.config ?? {}) : {},
          boundary: configured ? `${def.name}：凭据已配置，外部接口调用仍需联调（sandbox）` : def.boundary,
          updatedAt: row?.updated_at ?? null,
        };
      }),
      boundary: '外部生态统一采用可配置适配器：无凭据返回 unconfigured，不伪造已完成',
    };
  });

  app.put('/api/ops/ecosystem/adapters/:provider', { preHandler: app.authenticate }, async (req) => {
    requirePermission(req.auth, 'org:manage');
    const { provider } = z.object({ provider: z.string().min(2).max(30) }).parse(req.params);
    const def = ADAPTERS.find((a) => a.provider === provider);
    if (!def) throw new NotFoundError('未知的生态适配器');
    const body = z
      .object({ config: z.record(z.string(), z.unknown()), secret: z.string().min(8).max(200).optional(), enabled: z.boolean().default(true) })
      .parse(req.body ?? {});
    const missing = def.required.filter((k) => !String(body.config[k] ?? '').trim());
    if (body.enabled && missing.length) throw new ConflictError(`缺少必填配置：${missing.join('、')}`);
    const status = body.enabled ? 'configured' : 'disabled';
    const row = (
      await query<any>(
        `insert into ecosystem_config (org_id, provider, kind, status, config, secret, updated_at)
         values ($1,$2,$3,$4,$5,$6,now())
         on conflict (org_id, provider) do update set status=$4, config=$5, secret=coalesce($6, ecosystem_config.secret), updated_at=now()
         returning id, provider, status, config, updated_at`,
        [req.auth.orgId, provider, def.kind, status, JSON.stringify(body.config), body.secret ?? null],
      )
    )[0];
    await log(req, 'ops.ecosystem.config', 'ecosystem_config', row.id, { provider, status });
    return {
      ok: true,
      provider,
      status,
      config: maskConfig(row.config ?? {}),
      boundary: status === 'configured' ? `${def.name}：配置已保存，回调签名可用；订单同步接口仍需联调` : def.boundary,
    };
  });

  app.post('/api/ops/ecosystem/:provider/sync', { preHandler: app.authenticate }, async (req) => {
    requirePermission(req.auth, 'org:manage');
    const { provider } = z.object({ provider: z.string().min(2).max(30) }).parse(req.params);
    const def = ADAPTERS.find((a) => a.provider === provider);
    if (!def) throw new NotFoundError('未知的生态适配器');
    const cfg = await configOf(req.auth.orgId, provider);
    const configured = cfg?.status === 'configured';
    const status = configured ? 'not_implemented' : 'unconfigured';
    const run = (
      await query<any>(
        `insert into ecosystem_sync_run (org_id, provider, status, detail, created_by)
         values ($1,$2,$3,$4,$5) returning id, created_at`,
        [req.auth.orgId, provider, status, JSON.stringify({ reason: status }), req.auth.userId],
      )
    )[0];
    await log(req, 'ops.ecosystem.sync', 'ecosystem_sync_run', run.id, { provider, status });
    return {
      ok: true,
      runId: run.id,
      provider,
      status,
      fetched: 0,
      created: 0,
      updated: 0,
      boundary:
        status === 'unconfigured'
          ? def.boundary
          : `${def.name}：凭据已配置，但外部接口调用尚未实现（not_implemented），本轮未拉取任何外部数据`,
    };
  });

  app.get('/api/ops/ecosystem/events', { preHandler: app.authenticate }, async (req) => {
    requirePermission(req.auth, 'org:manage');
    const rows = await query<any>(
      `select id, provider, event_id, event, status, error, created_at from ecosystem_event
       where org_id=$1 order by created_at desc limit 50`,
      [req.auth.orgId],
    );
    return { items: rows };
  });

  // 回调：无凭据时明确返回 unconfigured；有凭据时校验 HMAC 并按 event_id 幂等
  app.post('/api/public/ecosystem/:provider/callback', async (req) => {
    const { provider } = z.object({ provider: z.string().min(2).max(30) }).parse(req.params);
    const body = z
      .object({ eventId: z.string().min(2).max(80), event: z.string().min(2).max(60), data: z.record(z.string(), z.unknown()).optional() })
      .parse(req.body ?? {});
    const rows = await query<any>(`select * from ecosystem_config where provider=$1 and status='configured' order by updated_at desc limit 1`, [provider]);
    const cfg = rows[0];
    if (!cfg || !cfg.secret) {
      return {
        ok: true,
        provider,
        status: 'unconfigured',
        boundary: '该生态适配器未配置凭据，回调已登记为 unconfigured，未做任何业务处理',
      };
    }
    const provided = String(req.headers['x-ecosystem-signature'] ?? '');
    const expected = signature(String(cfg.secret), provider, body.eventId, body.event);
    const ok =
      provided.length === expected.length &&
      crypto.timingSafeEqual(Buffer.from(provided), Buffer.from(expected));
    if (!ok) throw new ForbiddenError('PERM_DENIED', '生态回调签名校验失败');
    const existed = (await query<any>(`select id, status from ecosystem_event where provider=$1 and event_id=$2`, [provider, body.eventId]))[0];
    if (existed) {
      return { ok: true, provider, status: 'duplicate', eventId: body.eventId, eventRowId: existed.id };
    }
    const row = (
      await query<any>(
        `insert into ecosystem_event (org_id, provider, event_id, event, payload, status)
         values ($1,$2,$3,$4,$5,'accepted') returning id`,
        [cfg.org_id, provider, body.eventId, body.event, JSON.stringify(body.data ?? {})],
      )
    )[0];
    return {
      ok: true,
      provider,
      status: 'accepted',
      eventId: body.eventId,
      eventRowId: row.id,
      boundary: '回调已验签并幂等落库；具体业务执行（订单入账/投保/证书/直播）待外部接口联调',
    };
  });

  app.post('/api/ops/ecosystem/insurance/policies', { preHandler: app.authenticate }, async (req) => {
    requirePermission(req.auth, 'finance:create');
    const body = z
      .object({ studentId: z.string().uuid(), plan: z.string().min(2).max(60), amount: z.number().min(0).default(0) })
      .parse(req.body ?? {});
    const cfg = await configOf(req.auth.orgId, 'insurance');
    if (cfg?.status !== 'configured') {
      return { ok: true, status: 'unconfigured', policy: null, boundary: ADAPTERS.find((a) => a.provider === 'insurance')!.boundary };
    }
    const student = (await query<any>(`select id, name from student where org_id=$1 and id=$2`, [req.auth.orgId, body.studentId]))[0];
    if (!student) throw new NotFoundError('学员不存在');
    const policy = (
      await query<any>(
        `insert into insurance_policy (org_id, student_id, provider, plan, amount, status, created_by)
         values ($1,$2,'insurance',$3,$4,'draft',$5) returning *`,
        [req.auth.orgId, body.studentId, body.plan, body.amount, req.auth.userId],
      )
    )[0];
    await log(req, 'ops.ecosystem.insurance_policy', 'insurance_policy', policy.id, { studentId: body.studentId, plan: body.plan });
    return {
      ok: true,
      status: 'draft',
      policy: { ...policy, amount: Number(policy.amount) },
      boundary: '投保接口未实现（not_implemented）：已生成本地草稿，未向保险公司提交',
    };
  });

  app.post('/api/ops/ecosystem/competition/certificates', { preHandler: app.authenticate }, async (req) => {
    requirePermission(req.auth, 'student:update');
    const body = z
      .object({
        studentId: z.string().uuid(),
        competition: z.string().min(2).max(60),
        level: z.string().max(30).optional(),
        rank: z.string().max(30).optional(),
      })
      .parse(req.body ?? {});
    const cfg = await configOf(req.auth.orgId, 'competition');
    if (cfg?.status !== 'configured') {
      return { ok: true, status: 'unconfigured', certificate: null, boundary: ADAPTERS.find((a) => a.provider === 'competition')!.boundary };
    }
    const student = (await query<any>(`select id, name from student where org_id=$1 and id=$2`, [req.auth.orgId, body.studentId]))[0];
    if (!student) throw new NotFoundError('学员不存在');
    const count = (await query<any>(`select count(*)::int as c from competition_certificate where org_id=$1`, [req.auth.orgId]))[0].c;
    const certificateNo = `CERT-${new Date().getFullYear()}-${String(Number(count) + 1).padStart(4, '0')}`;
    const cert = (
      await query<any>(
        `insert into competition_certificate (org_id, student_id, competition, level, rank, certificate_no, created_by)
         values ($1,$2,$3,$4,$5,$6,$7) returning *`,
        [req.auth.orgId, body.studentId, body.competition, body.level ?? null, body.rank ?? null, certificateNo, req.auth.userId],
      )
    )[0];
    await log(req, 'ops.ecosystem.certificate', 'competition_certificate', cert.id, { certificateNo, competition: body.competition });
    return {
      ok: true,
      status: 'issued',
      certificate: cert,
      boundary: '赛事/考级主办方接口未实现（not_implemented）：证书为机构本地登记编号，非主办方签发',
    };
  });

  app.get('/api/ops/ecosystem/live/rooms', { preHandler: app.authenticate }, async (req) => {
    requirePermission(req.auth, 'course:read');
    const cfg = await configOf(req.auth.orgId, 'live');
    if (cfg?.status !== 'configured') {
      return { ok: true, status: 'unconfigured', rooms: [], boundary: ADAPTERS.find((a) => a.provider === 'live')!.boundary };
    }
    return {
      ok: true,
      status: 'not_implemented',
      rooms: [],
      boundary: '直播平台凭据已配置，但房间/回放接口尚未实现（not_implemented），未返回任何真实房间',
    };
  });
}
