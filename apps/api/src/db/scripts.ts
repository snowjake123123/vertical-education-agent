import { query } from './client';
import { applyMigrations, initAll, resetDemo, seedDemo } from './init';

async function main() {
  const cmd = process.argv[2] ?? 'init';
  if (cmd === 'reset') {
    await resetDemo();
    console.log('[db] schema reset + demo seed completed');
  } else if (cmd === 'seed') {
    await seedDemo();
    console.log('[db] demo seed completed (idempotent)');
  } else if (cmd === 'migrate') {
    await applyMigrations();
    console.log('[db] migrations applied (no demo seed)');
  } else {
    await initAll();
    console.log('[db] initialized');
  }
  const counts = await query<{ lead: number; trial: number; audit: number }>(
    'select (select count(*)::int from lead) lead, (select count(*)::int from trial) trial, (select count(*)::int from audit_log) audit',
  );
  console.log('[db] counts', counts[0]);
}

main().catch((err) => {
  console.error('[db] failed', err);
  process.exit(1);
});
