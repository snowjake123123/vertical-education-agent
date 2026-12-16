import type { FastifyInstance } from 'fastify';
import { parentOverview } from './repository';

export function registerParentRoutes(app: FastifyInstance) {
  app.get('/api/parent/overview', { preHandler: app.authenticate }, async (req) => {
    const data = await parentOverview(req.auth);
    return { ...data, generatedAt: new Date().toISOString() };
  });
}
