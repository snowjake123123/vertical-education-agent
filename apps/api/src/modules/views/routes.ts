import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { loadView } from './repository';

export function registerViewRoutes(app: FastifyInstance) {
  app.get('/api/views/:name', { preHandler: app.authenticate }, async (req) => {
    const params = z
      .object({
        name: z.enum([
          'leads',
          'trials',
          'students',
          'tasks',
          'audit',
          'permissions',
          'courses',
          'schedules',
          'comments',
          'members',
          'notifications',
          'reports',
          'attendance',
          'lessons',
          'finance_bills',
          'payments',
          'contracts',
        ]),
      })
      .parse(req.params);
    return loadView(req.auth, params.name, (req.query ?? {}) as Record<string, any>);
  });
}
