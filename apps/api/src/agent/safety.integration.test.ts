import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app';
import { closeDb, initDb, query } from '../db/client';
import { resetDemo } from '../db/init';

let app: FastifyInstance;
let seq = 0;

async function login(phone = '13800000001', password = 'Demo123456') {
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { phone, password } });
  expect(res.statusCode).toBe(200);
  return { token: res.json().token as string, auth: `Bearer ${res.json().token}` };
}

async function newSession(auth: string) {
  const res = await app.inject({
    method: 'POST',
    url: '/api/sessions',
    headers: { authorization: auth },
    payload: { kind: 'adhoc', title: '安全回归' },
  });
  expect(res.statusCode).toBe(200);
  return res.json().id as string;
}

function cardEvents(body: string): any[] {
  const cards: any[] = [];
  for (const block of body.split('\n\n')) {
    if (!block.startsWith('event: card')) continue;
    const dataLine = block.split('\n').find((l) => l.startsWith('data: '));
    if (dataLine) cards.push(JSON.parse(dataLine.slice(6)));
  }
  return cards;
}

async function ask(auth: string, sid: string, text: string) {
  seq += 1;
  const res = await app.inject({
    method: 'POST',
    url: `/api/sessions/${sid}/messages`,
    headers: { authorization: auth, accept: 'text/event-stream' },
    payload: { clientMsgId: `safety_${Date.now()}_${seq}`, text },
  });
  if (res.statusCode !== 200) throw new Error(res.body);
  return { body: res.body, cards: cardEvents(res.body) };
}

function writes(cards: any[]): string[] {
  const out: string[] = [];
  for (const c of cards) {
    for (const t of c.meta?.tables ?? []) if (t.op === 'write') out.push(t.table);
  }
  return out;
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

describe('读意图绝不产生写操作', () => {
  it('“看一下已经创建的招生活动”只读，不会误建活动', async () => {
    const { auth } = await login();
    const sid = await newSession(auth);
    const before = await query<any>(`select count(*)::int as c from campaign`);
    const r = await ask(auth, sid, '看一下已经创建的招生活动');
    const after = await query<any>(`select count(*)::int as c from campaign`);
    expect(after[0].c).toBe(before[0].c);
    const bogus = await query<any>(`select count(*)::int as c from campaign where name like '%的招生活动%' and name like '的%'`);
    expect(bogus[0].c).toBe(0);
    expect(r.cards[0]?.title).toBe('招生活动与裂变看板');
    expect(writes(r.cards)).toEqual([]);
  });

  it('六条兜底指令分别落到只读工具，且没有写表', async () => {
    const { auth } = await login();
    const cases: Array<[string, string]> = [
      ['查一下签过的电子合同', '合同列表'],
      ['家长能看到孩子哪些信息', '家长可见范围'],
      ['给我看招生转化漏斗', '招生转化漏斗'],
      ['切换一下校区', '校区列表'],
      ['查一下审计日志', '审计日志'],
      ['把旧系统的学员导入', '学员导入步骤'],
    ];
    for (const [text, title] of cases) {
      const sid = await newSession(auth);
      const r = await ask(auth, sid, text);
      expect(r.cards.length, `${text} 没有返回卡片`).toBeGreaterThan(0);
      expect(r.cards[0].title, `${text} 落到 ${r.cards[0].title}`).toBe(title);
      expect(writes(r.cards), `${text} 产生了写表`).toEqual([]);
    }
  });
});

describe('身份与会话隔离', () => {
  it('家长 token 访问经营与老师接口被拒绝', async () => {
    const parent = await login('13800138000');
    const overview = await app.inject({
      method: 'GET',
      url: '/api/ops/overview',
      headers: { authorization: parent.auth },
    });
    expect(overview.statusCode).toBe(403);
    const attendance = await app.inject({
      method: 'POST',
      url: '/api/ops/attendance/offline-sync',
      headers: { authorization: parent.auth },
      payload: { scheduleId: '00000000-0000-0000-0000-000000001301', records: [] },
    });
    expect(attendance.statusCode).toBe(403);
  });
});
