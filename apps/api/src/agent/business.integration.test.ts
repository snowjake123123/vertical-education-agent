import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { AuthContext } from '../shared/permissions';
import { buildApp } from '../app';
import { closeDb, initDb, query } from '../db/client';
import { resetDemo } from '../db/init';
import { ensureInbox, getOwnedSession, type SessionRow } from '../modules/sessions/service';
import { runAgentTurn } from './runtime';

let app: FastifyInstance;
let seq = 0;

async function authFor(roleKey: string, name?: string): Promise<AuthContext> {
  const rows = await query<any>(
    `select u.id, u.name, u.org_id, r.code as role_key, r.name as role_name, ur.scope, ur.campus_ids
     from app_user u join user_role ur on ur.user_id=u.id join app_role r on r.id=ur.role_id
     where r.code=$1 ${name ? 'and u.name=$2' : ''} order by u.id limit 1`,
    name ? [roleKey, name] : [roleKey],
  );
  const row = rows[0];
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
    clientMsgId: `biz_${Date.now()}_${seq}`,
    requestId: `biz_req_${seq}`,
  });
}

async function tokenFor(phone: string) {
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { phone, password: 'Demo123456' },
  });
  return res.json().token as string;
}

beforeAll(async () => {
  await initDb('memory://');
  await resetDemo();
  app = await buildApp({ logger: false });
}, 120000);

afterAll(async () => {
  await app.close();
  await closeDb();
});

describe('真实招生闭环（规则模式 + 真实数据库）', () => {
  it('顾问：认领公海线索并写入跟进记录', async () => {
    const auth = await authFor('consultant', '张三');
    const session = await ensureInbox(auth);
    const r = await turn(auth, session.id, '帮我认领 1 条公海线索');
    const card = r.cards.find((c) => c.cardType === 'lead_list');
    expect(card).toBeTruthy();
    expect(card!.meta?.tables.some((t) => t.table === 'lead' && t.op === 'write')).toBe(true);

    const rows = await query<any>(
      `select id, student_name, owner_user_id from lead where org_id=$1 and student_name='周糖'`,
      [auth.orgId],
    );
    expect(rows[0].owner_user_id).toBe(auth.userId);
    const follows = await query<any>(
      `select count(*)::int as c from lead_followup where lead_id=$1`,
      [rows[0].id],
    );
    expect(follows[0].c).toBeGreaterThan(0);
  });

  it('顾问：记录跟进并更新下次跟进动作', async () => {
    const auth = await authFor('consultant', '张三');
    const session = await ensureInbox(auth);
    const r = await turn(auth, session.id, '记录一下李朵朵的跟进：已电话沟通，明天来试听');
    expect(r.cards[0]?.cardType).toBe('lead_profile');

    const rows = await query<any>(
      `select f.content from lead_followup f join lead l on l.id=f.lead_id
       where l.org_id=$1 and l.student_name='李朵朵' order by f.created_at desc limit 1`,
      [auth.orgId],
    );
    expect(rows[0]?.content).toContain('已电话沟通');
    const lead = await query<any>(
      `select status from lead where org_id=$1 and student_name='李朵朵'`,
      [auth.orgId],
    );
    expect(lead[0].status).toBe('trial_booked');
  });

  it('校长：学员分班并同步班级人数', async () => {
    const auth = await authFor('principal', '王校长');
    const session = await ensureInbox(auth);
    const before = await query<any>(
      `select enrolled_count from class_group where id='00000000-0000-0000-0000-000000000701'`,
    );
    const r = await turn(auth, session.id, '把孙可分到趣味数学A班');
    expect(r.cards[0]?.cardType).toBe('student_list');

    const stu = await query<any>(
      `select class_group_id from student where org_id=$1 and name='孙可'`,
      [auth.orgId],
    );
    expect(stu[0].class_group_id).toBe('00000000-0000-0000-0000-000000000701');
    const after = await query<any>(
      `select enrolled_count from class_group where id='00000000-0000-0000-0000-000000000701'`,
    );
    expect(after[0].enrolled_count).toBe(before[0].enrolled_count + 1);
  });

  it('管理员：新建课程并给班级排课，课表可查询', async () => {
    const auth = await authFor('admin');
    const session = await ensureInbox(auth);
    const created = await turn(auth, session.id, '新建课程：硬笔书法，价格 3600，90 分钟');
    expect(created.cards[0]?.cardType).toBe('course_list');
    const course = await query<any>(`select id, price from course where org_id=$1 and name='硬笔书法'`, [auth.orgId]);
    expect(course.length).toBe(1);

    const scheduled = await turn(auth, session.id, '给趣味数学A班明天下午4点排课，教室 A101');
    const card = scheduled.cards.find((c) => c.cardType === 'schedule_list');
    expect(card).toBeTruthy();
    const rows = await query<any>(
      `select s.id, s.room from class_schedule s join class_group cg on cg.id=s.class_group_id
       where s.org_id=$1 and cg.name='趣味数学 A 班' and s.room='A101'`,
      [auth.orgId],
    );
    expect(rows.length).toBe(1);

    const list = await turn(auth, session.id, '今天的课表');
    expect(list.cards.some((c) => c.cardType === 'schedule_list')).toBe(true);
  });

  it('老师：为本人班级学员写点评，家长只能看到自己孩子的可见点评', async () => {
    const teacher = await authFor('teacher', '陈老师');
    const session = await ensureInbox(teacher);
    const r = await turn(teacher, session.id, '给王小明写点评：本周表现很好，5 分');
    expect(r.cards[0]?.cardType).toBe('comment_list');
    const comment = await query<any>(
      `select c.id, c.visible_to_parent from student_comment c join student s on s.id=c.student_id
       where c.org_id=$1 and s.name='王小明' order by c.created_at desc limit 1`,
      [teacher.orgId],
    );
    expect(comment[0].visible_to_parent).toBe(true);

    const parent = await authFor('parent', '王女士');
    const ps = await ensureInbox(parent);
    const list = await turn(parent, ps.id, '看下王小明最近的点评');
    const card = list.cards.find((c) => c.cardType === 'comment_list');
    expect(card).toBeTruthy();
    const items = (card!.data as any).items as any[];
    expect(items.every((i) => i.studentName === '王小明' && i.visibleToParent)).toBe(true);

    const denied = await turn(parent, ps.id, '查一下机构里所有学员名单');
    // 家长可以查自己孩子，但不会拿到其他学员
    const studentCard = denied.cards.find((c) => c.cardType === 'student_list');
    if (studentCard) {
      expect(((studentCard.data as any).items as any[]).every((i) => i.name === '王小明')).toBe(true);
    }
  });

  it('通知中心：日报生成通知并可标记已读', async () => {
    const token = await tokenFor('13800000003');
    const digest = await app.inject({
      method: 'POST',
      url: '/api/digest/run',
      headers: { authorization: `Bearer ${token}` },
      payload: {},
    });
    expect(digest.statusCode).toBe(200);

    const list = await app.inject({ method: 'GET', url: '/api/notifications', headers: { authorization: `Bearer ${token}` } });
    expect(list.statusCode).toBe(200);
    const body = list.json();
    expect(body.items.length).toBeGreaterThan(0);
    expect(body.unread).toBeGreaterThan(0);

    const first = body.items[0];
    const read = await app.inject({
      method: 'POST',
      url: `/api/notifications/${first.id}/read`,
      headers: { authorization: `Bearer ${token}` },
      payload: {},
    });
    expect(read.statusCode).toBe(200);

    const all = await app.inject({
      method: 'POST',
      url: '/api/notifications/read-all',
      headers: { authorization: `Bearer ${token}` },
      payload: {},
    });
    expect(all.statusCode).toBe(200);
  });

  it('报表 API：日/周/月聚合与 CSV 导出', async () => {
    const token = await tokenFor('13800000002');
    const month = await app.inject({
      method: 'GET',
      url: '/api/reports/summary?period=month',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(month.statusCode).toBe(200);
    const body = month.json();
    expect(body.metrics.period.start).toMatch(/^\d{4}-\d{2}-01$/);
    expect(typeof body.metrics.leads).toBe('number');

    const csv = await app.inject({
      method: 'GET',
      url: '/api/reports/export.csv?period=week',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(csv.statusCode).toBe(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.body).toContain('新增线索');

    const week = await app.inject({
      method: 'GET',
      url: '/api/reports/summary?period=day',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(week.statusCode).toBe(200);
    expect(week.json().metrics.period.start).toBe(week.json().metrics.period.end);
  });

  it('审计导出：管理员可导出 CSV，顾问被拒绝', async () => {
    const admin = await tokenFor('13800000001');
    const ok = await app.inject({
      method: 'GET',
      url: '/api/audit/export.csv',
      headers: { authorization: `Bearer ${admin}` },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.body).toContain('动作');

    const consultant = await tokenFor('13800000003');
    const denied = await app.inject({
      method: 'GET',
      url: '/api/audit/export.csv',
      headers: { authorization: `Bearer ${consultant}` },
    });
    expect(denied.statusCode).toBe(403);
  });

  it('管理设置：读取/保存模型参数、成员与角色矩阵', async () => {
    const admin = await tokenFor('13800000001');
    const settings = await app.inject({
      method: 'GET',
      url: '/api/admin/settings',
      headers: { authorization: `Bearer ${admin}` },
    });
    expect(settings.statusCode).toBe(200);
    expect(settings.json().settings.llm).toBeTruthy();

    const save = await app.inject({
      method: 'PUT',
      url: '/api/admin/settings',
      headers: { authorization: `Bearer ${admin}` },
      payload: { llm: { persona: '测试人设：专业、简洁', temperature: 0.3 } },
    });
    expect(save.statusCode).toBe(200);
    const org = await query<any>(`select settings from org where code='demo-edu'`);
    expect(org[0].settings.llm.persona).toContain('测试人设');

    const members = await app.inject({
      method: 'GET',
      url: '/api/admin/members',
      headers: { authorization: `Bearer ${admin}` },
    });
    expect(members.statusCode).toBe(200);
    expect(members.json().items.length).toBeGreaterThanOrEqual(6);

    const roles = await app.inject({
      method: 'GET',
      url: '/api/admin/roles',
      headers: { authorization: `Bearer ${admin}` },
    });
    expect(roles.statusCode).toBe(200);
    expect(roles.json().roles.length).toBe(5);

    const create = await app.inject({
      method: 'POST',
      url: '/api/admin/members',
      headers: { authorization: `Bearer ${admin}` },
      payload: {
        name: '测试顾问',
        phone: '13700009999',
        password: 'TestPass123',
        roleCode: 'consultant',
        scope: 'own',
      },
    });
    expect(create.statusCode).toBe(200);
    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { phone: '13700009999', password: 'TestPass123' },
    });
    expect(login.statusCode).toBe(200);

    const consultant = await tokenFor('13800000003');
    const forbidden = await app.inject({
      method: 'GET',
      url: '/api/admin/members',
      headers: { authorization: `Bearer ${consultant}` },
    });
    expect(forbidden.statusCode).toBe(403);
  });
});
