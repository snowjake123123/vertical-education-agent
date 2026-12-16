import { env, LLM_ENABLED } from './config/env';
import { buildApp } from './app';
import { initAll } from './db/init';
import { startDigestScheduler, stopDigestScheduler } from './modules/push/routes';
import { tableCounts } from './db/client';
import { closeDb } from './db/client';
import { query } from './db/client';
import { retryDueDeliveries } from './modules/push/webhook';

let retryTimer: NodeJS.Timeout | null = null;

function startWebhookRetryScheduler() {
  retryTimer = setInterval(() => {
    void (async () => {
      try {
        const orgs = await query<{ id: string }>('select id from org');
        for (const org of orgs) await retryDueDeliveries(org.id);
      } catch (err) {
        console.warn('[webhook] retry scheduler failed', (err as Error).message);
      }
    })();
  }, 120_000);
  retryTimer.unref?.();
}

async function main() {
  if (env.DEMO_MODE) {
    await initAll();
  }
  const app = await buildApp();
  const counts = await tableCounts();

  await app.listen({ port: env.PORT, host: '0.0.0.0' });
  app.log.info(
    {
      port: env.PORT,
      llm: LLM_ENABLED ? `openai:${env.LLM_MODEL}` : 'rule',
      demoMode: env.DEMO_MODE,
      counts,
    },
    `vertical-agent api ready at ${env.PUBLIC_BASE_URL}`,
  );
  startDigestScheduler();
  startWebhookRetryScheduler();

  const close = async (signal: string) => {
    app.log.info({ signal }, 'shutting down');
    stopDigestScheduler();
    if (retryTimer) clearInterval(retryTimer);
    await app.close();
    await closeDb();
    process.exit(0);
  };
  process.on('SIGINT', () => void close('SIGINT'));
  process.on('SIGTERM', () => void close('SIGTERM'));
}

main().catch((err) => {
  console.error('[api] failed to start', err);
  process.exit(1);
});
