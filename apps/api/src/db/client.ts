import { PGlite } from '@electric-sql/pglite';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import fs from 'node:fs';
import { DB_DIR } from '../config/env';

export type Row = Record<string, any>;

export interface Queryable {
  query<T = Row>(sql: string, params?: unknown[]): Promise<T[]>;
}

export interface Tx extends Queryable {
  one<T = Row>(sql: string, params?: unknown[]): Promise<T | null>;
  none(sql: string, params?: unknown[]): Promise<void>;
}

let client: PGlite | null = null;
let chain: Promise<unknown> = Promise.resolve();

/** 所有访问串行化：PGlite 单连接，事务期间必须独占连接 */
function enqueue<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn);
  chain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

export function getClient(): PGlite {
  if (!client) throw new Error('database not initialized');
  return client;
}

export async function initDb(dataDir: string = DB_DIR): Promise<PGlite> {
  if (client) return client;
  if (dataDir !== 'memory://' && !dataDir.startsWith('idb://')) {
    fs.mkdirSync(dataDir, { recursive: true });
  }
  client = new PGlite(dataDir, { extensions: { pg_trgm } });
  await client.waitReady;
  // 与业务时区一致：seed 中 current_date + time '15:00' 按东八区解释
  await client.exec("set timezone = 'Asia/Shanghai'");
  return client;
}

export function closeDb(): Promise<void> {
  if (!client) return Promise.resolve();
  const c = client;
  client = null;
  return c.close();
}

export function query<T = Row>(sql: string, params: unknown[] = []): Promise<T[]> {
  return enqueue(async () => {
    const res = await getClient().query(sql, params);
    return res.rows as T[];
  });
}

export const plain: Queryable = { query };

export function exec(sql: string): Promise<void> {
  return enqueue(async () => {
    await getClient().exec(sql);
  });
}

export function withTx<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  return enqueue(async () => {
    const c = getClient();
    await c.exec('begin');
    const tx: Tx = {
      async query<R = Row>(sql: string, params: unknown[] = []) {
        const res = await c.query(sql, params);
        return res.rows as R[];
      },
      async one<R = Row>(sql: string, params: unknown[] = []) {
        const res = await c.query(sql, params);
        return (res.rows[0] as R) ?? null;
      },
      async none(sql: string, params: unknown[] = []) {
        await c.query(sql, params);
      },
    };
    try {
      const result = await fn(tx);
      await c.exec('commit');
      return result;
    } catch (err) {
      await c.exec('rollback');
      throw err;
    }
  });
}

export async function tableCounts(): Promise<Record<string, number>> {
  const tables = [
    'lead',
    'trial',
    'student',
    'task',
    'task_event',
    'agent_session',
    'agent_message',
    'agent_pending_action',
    'agent_tool_call',
    'audit_log',
    'notification',
    'report_snapshot',
    'app_user',
  ];
  const out: Record<string, number> = {};
  for (const t of tables) {
    const rows = await query<{ c: number }>(`select count(*)::int as c from ${t}`);
    out[t] = rows[0].c;
  }
  return out;
}
