import { closeDb, initDb, query, tableCounts } from './client';
import { LLM_ENABLED } from '../config/env';

/** 演示数据自检：确认表结构与种子数据可用，输出各表行数 */
async function main() {
  await initDb();
  const counts = await tableCounts();
  const org = await query<{ name: string }>(`select name from org order by created_at limit 1`);
  const trials = await query<any>(
    `select student_name, scheduled_at, invite_token from trial order by scheduled_at asc limit 5`,
  );
  const audit = await query<{ decision: string; count: number }>(
    `select decision, count(*)::int as count from audit_log group by decision order by decision`,
  );

  console.log('=== 演示数据自检 ===');
  console.log('机构：', org[0]?.name ?? '未初始化');
  console.log('模式：', LLM_ENABLED ? 'LLM（OpenAI 兼容）' : '规则模式');
  console.log('表行数：', JSON.stringify(counts, null, 2));
  console.log('近期试听：');
  for (const t of trials) console.log(`  - ${t.student_name} ${t.scheduled_at} ${t.invite_token ?? ''}`);
  console.log('审计分布：', audit.map((a) => `${a.decision}=${a.count}`).join(' / ') || '暂无');
  await closeDb();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
