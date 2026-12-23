import type {
  ExtractProfileProviderResponse,
  ProbeResponse,
} from '@seaveyon/harness-switch-shared';
import {
  createProfileRequestSchema,
  ERROR_CODES,
  extractProfileProviderRequestSchema,
  FAVORITE_CODES,
  favoriteDetachRequestSchema,
  probeStoredRequestSchema,
  runPlanRequestSchema,
  toolModelItemSchema,
  updateProfileRequestSchema,
} from '@seaveyon/harness-switch-shared';
import { Hono } from 'hono';
import { HttpError } from '../../common/errors';
import type { InstantiationService } from '../../di';
import { IActivationService } from '../../services/activation';
import { AUDIT_EVENTS, IAuditService } from '../../services/audit';
import { IHarnessService } from '../../services/harness';
import { IModelFavoriteService } from '../../services/model-favorite';
import { IProbeProfileService } from '../../services/probe-profile';
import { IProfileService } from '../../services/profiles';
import { IProviderService } from '../../services/provider';
import { IHarnessRegistry } from '../../services/registry';
import { IRunService } from '../../services/run';
import { param } from '../params';
import { readJsonBody, readOptionalJsonBody } from '../validate';

export function createHarnessRoutes(services: InstantiationService): Hono {
  const app = new Hono();
  const registry = services.get(IHarnessRegistry);
  const harnesses = services.get(IHarnessService);
  const profiles = services.get(IProfileService);
  const activation = services.get(IActivationService);
  const profileProbe = services.get(IProbeProfileService);
  const audit = services.get(IAuditService);
  app.post('/:harnessId/profiles/:name/detach-favorite', async (c) => {
    const body = await readJsonBody(c, favoriteDetachRequestSchema);
    services
      .get(IModelFavoriteService)
      .detach(registry.require(param(c, 'harnessId')), param(c, 'name'), body.sourceFingerprint);
    return c.json({ code: FAVORITE_CODES.result, data: { ok: true } });
  });

  app.get('/', (c) => c.json(harnesses.overview()));

  app.get('/:harnessId', (c) =>
    c.json(harnesses.summary(registry.require(c.req.param('harnessId')))),
  );

  app.get('/:harnessId/targets', (c) =>
    c.json({ targets: harnesses.inspectTargets(registry.require(c.req.param('harnessId'))) }),
  );

  app.post('/:harnessId/profiles', async (c) => {
    const harnessId = registry.require(c.req.param('harnessId'));
    const body = await readJsonBody(c, createProfileRequestSchema);
    return c.json(harnesses.createProfile(harnessId, body), 201);
  });

  app.patch('/:harnessId/profiles/:name', async (c) => {
    const harnessId = registry.require(c.req.param('harnessId'));
    const name = param(c, 'name');
    const body = await readJsonBody(c, updateProfileRequestSchema);
    return c.json(harnesses.updateProfile(harnessId, name, body));
  });

  app.delete('/:harnessId/profiles/:name', (c) => {
    harnesses.deleteProfile(registry.require(c.req.param('harnessId')), param(c, 'name'));
    return c.json({ ok: true });
  });

  app.get('/:harnessId/profiles/:name/preview', (c) => {
    const harnessId = registry.require(c.req.param('harnessId'));
    const itemId = modelItemId(c.req.query('itemId'));
    return c.json({ targets: activation.preview(harnessId, param(c, 'name'), itemId) });
  });

  app.get('/:harnessId/official/preview', (c) => {
    const harnessId = registry.require(c.req.param('harnessId'));
    return c.json({ targets: activation.previewOfficial(harnessId) });
  });

  app.post('/:harnessId/profiles/:name/probe', async (c) => {
    const harnessId = registry.require(c.req.param('harnessId'));
    const name = param(c, 'name');
    // An absent body is fine: every completion option is optional.
    const body = await readOptionalJsonBody(c, probeStoredRequestSchema);
    const decrypted = profiles.decrypt(harnessId, name);
    return c.json({
      result: await profileProbe.probe(harnessId, decrypted, body),
    } satisfies ProbeResponse);
  });

  app.post('/:harnessId/profiles/:name/extract-provider', async (c) => {
    const harnessId = registry.require(param(c, 'harnessId'));
    // An absent body is fine: both options fall back to a default.
    const body = await readOptionalJsonBody(c, extractProfileProviderRequestSchema);
    return c.json(
      services
        .get(IProviderService)
        .extractFromProfile(
          harnessId,
          param(c, 'name'),
          body,
        ) satisfies ExtractProfileProviderResponse,
    );
  });

  app.post('/:harnessId/profiles/:name/run', async (c) => {
    const harnessId = registry.require(param(c, 'harnessId'));
    const name = param(c, 'name');
    const body = await readOptionalJsonBody(c, runPlanRequestSchema);
    const plan = services.get(IRunService).plan(harnessId, name, body.sharedSessions, body.itemId);
    audit.record(AUDIT_EVENTS.runPrepared, {
      harness: harnessId,
      profile: name,
      sharedSessions: body.sharedSessions === true,
    });
    c.header('Cache-Control', 'no-store');
    return c.json(plan);
  });

  app.post('/:harnessId/profiles/:name/activate', (c) => {
    const harnessId = registry.require(c.req.param('harnessId'));
    const name = param(c, 'name');
    const itemId = modelItemId(c.req.query('itemId'));
    const result = activation.activate(harnessId, name, itemId);
    audit.record(AUDIT_EVENTS.profileActivated, { harness: harnessId, profile: name });
    return c.json({
      ok: true,
      envFile: result.envFile,
      ...(result.envPsFile ? { envPsFile: result.envPsFile } : {}),
      operationId: result.operationId,
      warnings: result.warnings,
    });
  });

  app.post('/:harnessId/official/activate', (c) => {
    const harnessId = registry.require(c.req.param('harnessId'));
    const result = activation.activateOfficial(harnessId);
    audit.record(AUDIT_EVENTS.officialActivated, { harness: harnessId });
    return c.json({
      ok: true,
      envFile: result.envFile,
      ...(result.envPsFile ? { envPsFile: result.envPsFile } : {}),
      operationId: result.operationId,
      warnings: result.warnings,
    });
  });

  return app;
}

function modelItemId(value: string | undefined): string | undefined {
  const parsed = toolModelItemSchema.shape.id.optional().safeParse(value);
  if (!parsed.success) {
    throw new HttpError(400, ERROR_CODES.invalidRequest, { code: ERROR_CODES.invalidRequest });
  }
  return parsed.data;
}
