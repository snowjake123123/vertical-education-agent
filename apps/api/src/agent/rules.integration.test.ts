import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AuthContext } from '../shared/permissions';
import { closeDb, initDb, query } from '../db/client';
import { resetDemo } from '../db/init';
import { getOwnedSession, ensureInbox } from '../modules/sessions/service';
import { runAgentTurn } from './runtime';
import type { SessionRow } from '../modules/sessions/service';

let seq = 0;

async function authFor(roleKey: string, name?: string): Promise<AuthContext> {
  const rows = await query<any>(
    `select u.id, u.name, u.org_id, r.code as role_key, r.name as role_name, ur.scope, ur.campus_ids
     from app_user u
     join user_role ur on ur.user_id=u.id
     join app_role r on r.id=ur.role_id
     where r.code=$1 ${name ? 'and u.name=$2' : ''}
     order by u.id limit 1`,
    name ? [roleKey, name] : [roleKey],
  );
  const row = rows[0];
  if (!row) throw new Error(`demo user not found: ${roleKey}/${name}`);
  const perms = await query<{ code: string }>(
    `select p.code from role_permission rp join permission p on p.id=rp.permission_id
     join app_role r on r.id=rp.role_id where r.code=$1`,
    [roleKey],
  );
  return {
    userId: row.id,
    name: row.name,
    orgId: row.org_id,
    roleKey: row.role_key,
    roleName: row.role_name,
    scope: row.scope,
    campusIds: row.campus_ids ?? [],
    permissions: new Set(perms.map((p) => p.code)),
  };
}

async function turn(auth: AuthContext, sessionId: string, text: string) {
  const session = (await getOwnedSession(auth, sessionId)) as SessionRow;
  seq += 1;
  return runAgentTurn({
    auth,
    session,
    text,
    clientMsgId: `test_client_${Date.now()}_${seq}`,
    requestId: `test_req_${seq}`,
  });
}

beforeAll(async () => {
  await initDb('memory://');
  await resetDemo();
}, 120000);

afterAll(async () => {
  await closeDb();
});

describe('规则模式核心场景（真实数据库）', () => {
  it('顾问：试听缺课程时逐项反问，补全后写入试听并生成邀约链接，同日重复预约自动复用', async () => {
    const auth = await authFor('consultant', '张三');
    const session = await ensureInbox(auth);

    const first = await turn(auth, session.id, '明天上午10点给测试小雨安排试听，电话13500135005');
    expect(first.cards[0]?.cardType).toBe('slot_fill');
    expect((first.cards[0]?.data as any).slots[0].key).toBe('courseId');

    const second = await turn(auth, session.id, '趣味数学');
    const types = second.cards.map((c) => c.cardType);
    expect(types).toContain('trial_created');
    expect(types).toContain('invite_link');
    const created = second.cards.find((c) => c.cardType === 'trial_created')!;
    expect(created.meta?.audited).toBe(true);
    expect(created.meta?.tables.some((t) => t.table === 'trial' && t.op === 'write' && t.rows === 1)).toBe(true);
    const invite = second.cards.find((c) => c.cardType === 'invite_link')!;
    expect(String((invite.data as any).url)).toMatch(/\/i\/inv_/);

    const trials = await query<any>(
      `select id, invite_token from trial where org_id=$1 and student_name='测试小雨'`,
      [auth.orgId],
    );
    expect(trials.length).toBe(1);
    expect(trials[0].invite_token).toBeTruthy();

    const again = await turn(auth, session.id, '明天上午10点给测试小雨安排趣味数学试听，电话13500135005');
    expect(again.cards[0]?.cardType).toBe('trial_list');
    expect(again.cards[0]?.title).toContain('复用');
    expect(again.cards[1]?.cardType).toBe('invite_link');
    const after = await query<any>(
      `select count(*)::int as c from trial where org_id=$1 and student_name='测试小雨'`,
      [auth.orgId],
    );
    expect(after[0].c).toBe(1);
  }, 60000);

  it('校长：经营报表数字来自真实数据并落报告快照', async () => {
    const auth = await authFor('principal', '王校长');
    const session = await ensureInbox(auth);

    const r = await turn(auth, session.id, '出一下12月招生报表，含试听到访和签约');
    const card = r.cards.find((c) => c.cardType === 'report_business');
    expect(card).toBeTruthy();
    expect(card!.meta?.audited).toBe(true);

    const data = card!.data as any;
    const dbLeads = await query<{ c: number }>(
      `select count(*)::int as c from lead where org_id=$1 and created_at >= $2::date and created_at < ($3::date + interval '1 day')
         and campus_id = any($4::uuid[])`,
      [auth.orgId, data.period.start, data.period.end, `{${auth.campusIds.join(',')}}`],
    );
    expect(data.metrics.leads).toBe(dbLeads[0].c);
    expect(data.kpi.find((k: any) => k.key === 'leads').value).toBe(dbLeads[0].c);
    expect(data.snapshotId).toBeTruthy();
  }, 60000);

  it('校长：任务分派走准备→确认两阶段，确认后写任务/任务事件/通知', async () => {
    const auth = await authFor('principal', '王校长');
    const session = await ensureInbox(auth);

    const prepared = await turn(auth, session.id, '让张三今天跟进5条新线索');
    const confirm = prepared.cards.find((c) => c.cardType === 'confirm');
    expect(confirm).toBeTruthy();
    expect((confirm!.data as any).actionId).toBeTruthy();
    const pendingRows = await query<any>(`select id from task where org_id=$1`, [auth.orgId]);

    const confirmed = await turn(auth, session.id, '确认');
    const created = confirmed.cards.find((c) => c.cardType === 'task_created');
    expect(created).toBeTruthy();
    expect(created!.meta?.tables.some((t) => t.table === 'notification' && t.op === 'write')).toBe(true);

    const afterRows = await query<any>(`select id, status from task where org_id=$1`, [auth.orgId]);
    expect(afterRows.length).toBe(pendingRows.length + 1);
    const assignee = await authFor('consultant', '张三');
    const task = await query<any>(
      `select t.id, t.status from task t where t.org_id=$1 and t.assignee_user_id=$2 and t.title like '%跟进%' order by t.created_at desc limit 1`,
      [auth.orgId, assignee.userId],
    );
    expect(task[0]?.status).toBe('pending');
  }, 60000);

  it('老师：查家长电话被拦截并写入 deny 审计', async () => {
    const auth = await authFor('teacher', '陈老师');
    const session = await ensureInbox(auth);

    const r = await turn(auth, session.id, '查一下李朵朵家长电话');
    const denied = r.cards.find((c) => c.cardType === 'permission_denied');
    expect(denied).toBeTruthy();
    expect(denied!.meta?.audited).toBe(true);

    const audit = await query<any>(
      `select action, decision, reason from audit_log where org_id=$1 and actor_user_id=$2 and decision='deny' order by id desc limit 1`,
      [auth.orgId, auth.userId],
    );
    expect(audit[0]?.decision).toBe('deny');
  }, 60000);

  it('老师：完成任务自动匹配唯一待办并回写', async () => {
    const auth = await authFor('teacher', '陈老师');
    const session = await ensureInbox(auth);

    const r = await turn(auth, session.id, '任务完成了，本周反馈已提交');
    const card = r.cards.find((c) => c.cardType === 'task_completed');
    expect(card).toBeTruthy();
    const rows = await query<any>(
      `select status, result_note from task where org_id=$1 and assignee_user_id=$2 order by updated_at desc limit 1`,
      [auth.orgId, auth.userId],
    );
    expect(rows[0]?.status).toBe('done');
    expect(rows[0]?.result_note).toContain('反馈');
  }, 60000);

  it('家长：只能看到本人子女，机构数据越权被拒绝', async () => {
    const auth = await authFor('parent', '王女士');
    const session = await ensureInbox(auth);

    const mine = await turn(auth, session.id, '查一下我孩子的信息');
    const card = mine.cards.find((c) => c.cardType === 'student_list');
    expect(card).toBeTruthy();
    const items = (card!.data as any).items as any[];
    expect(items.length).toBeGreaterThan(0);
    expect(items.every((i) => i.name === '王小明')).toBe(true);

    const denied = await turn(auth, session.id, '这个月机构收入多少');
    expect(denied.cards.some((c) => c.cardType === 'permission_denied')).toBe(true);
  }, 60000);

  it('管理员：数据视图权限矩阵与审计只读可见', async () => {
    const admin = await authFor('admin');
    expect(admin.permissions.has('audit:read')).toBe(true);
    expect(admin.permissions.has('lead:assign')).toBe(true);

    const consultant = await authFor('consultant', '张三');
    expect(consultant.permissions.has('report:read')).toBe(false);
    expect(consultant.permissions.has('task:create')).toBe(false);
  }, 30000);
});
