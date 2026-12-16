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

export async function initAll(): Promise<void> {
  await initDb();
  const rows = await query<{ exists: boolean }>(
    `select exists (select 1 from information_schema.tables where table_schema='public' and table_name='lead') as exists`,
  );
  if (!rows[0]?.exists) await resetSchema();
  await exec(fs.readFileSync(UPGRADE_FILE, 'utf8'));
  await seedDemo();
}

export async function resetDemo(): Promise<void> {
  await resetSchema();
  await exec(fs.readFileSync(UPGRADE_FILE, 'utf8'));
  await seedDemo();
}
