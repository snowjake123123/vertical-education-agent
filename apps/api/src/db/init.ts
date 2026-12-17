import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initDb, exec, query } from './client';

const here = path.dirname(fileURLToPath(import.meta.url));
export const SCHEMA_FILE = path.resolve(here, '../../../../db/schema.sql');
export const SEED_FILE = path.resolve(here, '../../../../db/seed.sql');
export const UPGRADE_FILE = path.resolve(here, '../../../../db/upgrade.sql');

export async function resetSchema(): Promise<void> {
  await initDb();
  await exec('drop schema if exists public cascade; create schema public;');
  await exec(fs.readFileSync(SCHEMA_FILE, 'utf8'));
}

export async function seedDemo(): Promise<void> {
  await initDb();
  await exec(fs.readFileSync(SEED_FILE, 'utf8'));
}

async function postSeedBackfill(): Promise<void> {
  // 演示/存量数据补齐：收款班级快照与当前班级归属（幂等）
  await exec(`
    update payment p set class_group_id = s.class_group_id
      from student s
      where p.student_id = s.id and p.class_group_id is null and s.class_group_id is not null;

    insert into student_class_history (org_id, student_id, class_group_id, started_at)
    select s.org_id, s.id, s.class_group_id, coalesce(s.enrolled_at::timestamptz, s.created_at)
    from student s
    where s.class_group_id is not null
      and not exists (
        select 1 from student_class_history h where h.student_id = s.id and h.ended_at is null
      );
  `);
}

export async function initAll(): Promise<void> {
  await initDb();
  const rows = await query<{ exists: boolean }>(
    `select exists (select 1 from information_schema.tables where table_schema='public' and table_name='lead') as exists`,
  );
  if (!rows[0]?.exists) await resetSchema();
  await exec(fs.readFileSync(UPGRADE_FILE, 'utf8'));
  await seedDemo();
  await postSeedBackfill();
}

/** 私有化部署迁移：建表 + 幂等升级，不写入演示数据 */
export async function applyMigrations(): Promise<void> {
  await initDb();
  const rows = await query<{ exists: boolean }>(
    `select exists (select 1 from information_schema.tables where table_schema='public' and table_name='lead') as exists`,
  );
  if (!rows[0]?.exists) await resetSchema();
  await exec(fs.readFileSync(UPGRADE_FILE, 'utf8'));
  await postSeedBackfill();
}

export async function resetDemo(): Promise<void> {
  await resetSchema();
  await exec(fs.readFileSync(UPGRADE_FILE, 'utf8'));
  await seedDemo();
  await postSeedBackfill();
}
