import { ERROR_CODES, HARNESS_IDS } from '@seaveyon/harness-switch-shared';
import { Hono } from 'hono';
import { z } from 'zod';
import { HttpError } from '../../common/errors';
import type { InstantiationService } from '../../di';
import { ISessionInsightsService } from '../../services/session-insights';
import { param } from '../params';

const usageQuerySchema = z.object({
  days: z.coerce.number().int().min(1).max(90).default(30),
});

const sessionQuerySchema = z.object({
  query: z.string().max(500).optional(),
  harness: z.enum(HARNESS_IDS).optional(),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

const detailQuerySchema = z.object({
  offset: z.coerce.number().int().min(0).max(10_000_000).default(0),
  limit: z.coerce.number().int().min(1).max(500).default(200),
});

export function createInsightRoutes(services: InstantiationService): Hono {
  const app = new Hono();
  const insights = services.get(ISessionInsightsService);

  app.get('/usage', async (c) => {
    const query = parse(usageQuerySchema, c.req.query());
    return c.json(await insights.usage(query.days));
  });

  app.get('/sessions', async (c) => {
    const query = parse(sessionQuerySchema, c.req.query());
    return c.json(await insights.sessions(query));
  });

  app.get('/sessions/:id', async (c) => {
    const query = parse(detailQuerySchema, c.req.query());
    return c.json(await insights.detail(param(c, 'id'), query.offset, query.limit));
  });

  app.post('/refresh', async (c) => {
    await insights.refresh();
    return c.json({ ok: true });
  });

  return app;
}

function parse<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new HttpError(400, ERROR_CODES.invalidRequest, { code: ERROR_CODES.invalidRequest });
  }
  return result.data;
}
