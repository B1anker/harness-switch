import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import {
  ERROR_CODES,
  type FavoritePlan,
  type ModelFavorite,
  type TransferEnvelope,
} from '@seaveyon/harness-switch-shared';
import { IActivationService } from '../src/services/activation';
import { IAdapterRegistry } from '../src/services/adapters';
import { GATEWAY_SCRIPT_SOURCE } from '../src/services/adapters/claude-desktop-gateway-script';
import { ICryptoService } from '../src/services/crypto';
import { IDriftService } from '../src/services/drift';
import { IEnvironmentService } from '../src/services/environment';
import { IFileService } from '../src/services/files';
import { IJournalService } from '../src/services/journal';
import { IModelFavoriteService } from '../src/services/model-favorite';
import { IModelFavoriteApplyService } from '../src/services/model-favorite-apply';
import { IModelFavoriteStore } from '../src/services/model-favorite-store';
import { IProfileService } from '../src/services/profiles';
import { IToolModelsService } from '../src/services/tool-models';
import { ITransferService } from '../src/services/transfer';
import { createSandbox, createTestApp, type Sandbox } from './support';
import { expectResponseError } from './support/http-error';

let sandbox: Sandbox;
beforeEach(() => {
  sandbox = createSandbox('hsw-favorite-api');
});
afterEach(() => sandbox.dispose());

async function setup() {
  const app = await createTestApp();
  const { provider } = await app.postJson<{ provider: { id: string } }>('/api/providers', {
    name: 'channel',
    apiKey: 'test-secret-never-return',
    endpoints: [{ key: 'api', baseUrl: 'https://example.com' }],
  });
  const { data: favorite } = await app.postJson<{ data: ModelFavorite }>('/api/model-favorites', {
    name: 'daily',
    connections: [
      {
        id: randomUUID(),
        label: 'channel',
        providerId: provider.id,
        endpointKey: 'api',
        protocol: 'anthropic-messages',
        requestModelId: 'model',
      },
    ],
  });
  const plan = async (harness = 'pi', existing = false, mode = 'save') =>
    (
      await app.postJson<{ data: FavoritePlan }>('/api/model-favorite-plans', {
        favoriteId: favorite.id,
        expectedRevision: favorite.revision,
        items: [
          { harness, connectionId: favorite.connections[0]!.id, profile: 'daily', existing, mode },
        ],
      })
    ).data;
  return { app, favorite, provider, plan };
}

test('activates non-Claude template models on Desktop through the local gateway', async () => {
  const { app, favorite } = await setup();
  const connection = {
    ...favorite.connections[0]!,
    requestModelId: 'kimi/K3-256k',
  };
  const updated = await app.patch('/api/model-favorites/' + favorite.id, {
    expectedRevision: favorite.revision,
    connections: [connection],
  });
  expect(updated.status).toBe(200);
  const { data: saved } = (await updated.json()) as { data: ModelFavorite };
  expect(saved.connections[0]).toMatchObject(connection);
  const { data: plan } = await app.postJson<{ data: FavoritePlan }>('/api/model-favorite-plans', {
    favoriteId: saved.id,
    expectedRevision: saved.revision,
    items: ['claude', 'claude-desktop'].map((harness) => ({
      harness,
      connectionId: connection.id,
      mode: 'activate',
    })),
  });
  expect(plan.items.map((item) => item.projection.projection.model)).toEqual([
    'kimi/K3-256k',
    'kimi/K3-256k',
  ]);
  const result = await app.postJson<{ data: { items: Array<{ status: string }> } }>(
    '/api/model-favorite-plans/' + plan.id + '/apply',
    { requestId: randomUUID() },
  );
  expect(result.data.items.map((item) => item.status)).toEqual(['applied', 'applied']);
  const active = app.services.get(IActivationService).getActive('claude-desktop');
  expect(active?.model).toBe('kimi/K3-256k');
  // Desktop gets the helper entry plus the gateway files; the preview redacts what they hold,
  // while the untracked runtime script is written directly without appearing in previews or drift.
  const files = plan.items[1]!.nativeFiles;
  const byKey = Object.fromEntries(files.map((file) => [file.key, file]));
  expect(Object.keys(byKey).toSorted()).toEqual([
    'desktopConfig',
    'gatewayConfig',
    'gatewayEntry',
    'libraryMeta',
  ]);
  expect(byKey.gatewayEntry?.after).toContain('"inferenceCredentialKind": "helper-script"');
  expect(byKey.gatewayEntry?.after).toContain('kimi/K3-256k');
  expect(byKey.gatewayConfig?.after).toContain('"upstreamApiKey": "[redacted]"');
  expect(byKey.gatewayConfig?.after).toContain('"token": "[redacted]"');
  expect(JSON.stringify(files)).not.toContain('test-secret-never-return');

  const scriptPath = app.services
    .get(IAdapterRegistry)
    .get('claude-desktop')
    .targets()
    .find((target) => target.key === 'gatewayScript')!.path;
  expect(readFileSync(scriptPath, 'utf8')).toBe(GATEWAY_SCRIPT_SOURCE);
  writeFileSync(scriptPath, '// older gateway script');
  expect(app.services.get(IDriftService).inspect('claude-desktop').status).toBe('in-sync');
}, 15_000);

test('PATCH preserves omitted notes, facts and connections', async () => {
  const { app, favorite } = await setup();
  await app.patch(`/api/model-favorites/${favorite.id}`, {
    expectedRevision: 1,
    notes: 'keep this note',
    defaults: { contextWindow: 123000 },
  });
  const response = await app.patch(`/api/model-favorites/${favorite.id}`, {
    expectedRevision: 2,
    name: 'renamed',
  });
  expect(response.status).toBe(200);
  const { data } = (await response.json()) as { data: ModelFavorite };
  expect(data.connections).toEqual(favorite.connections);
  expect(data.notes).toBe('keep this note');
  expect(data.defaults.contextWindow).toBe(123000);
});

test('ignoring a template revision preserves profiles and resumes reminders for the next revision', async () => {
  const { app, favorite, plan } = await setup();
  const preview = await plan('claude');
  await app.post(`/api/model-favorite-plans/${preview.id}/apply`, { requestId: randomUUID() });
  const profiles = app.services.get(IProfileService);
  const before = profiles.get('claude', 'daily')!;
  const favorites = app.services.get(IModelFavoriteService);
  const apply = app.services.get(IModelFavoriteApplyService);
  const updated = favorites.update(favorite.id, {
    expectedRevision: favorite.revision,
    connections: favorite.connections.map((entry) => ({ ...entry, requestModelId: 'next-model' })),
  });
  expect(apply.state(before).needsUpdate).toBe(true);
  const stale = await app.post(`/api/model-favorites/${favorite.id}/ignore-updates`, {
    expectedRevision: favorite.revision,
  });
  expect(stale.status).toBe(409);
  const response = await app.post(`/api/model-favorites/${favorite.id}/ignore-updates`, {
    expectedRevision: updated.revision,
  });
  expect(response.status).toBe(200);
  const ignored = profiles.get('claude', 'daily')!;
  expect(ignored.model).toBe(before.model);
  expect(ignored.modelFavorite?.baseline).toEqual(before.modelFavorite?.baseline);
  expect(ignored.modelFavorite?.favoriteId).toBe(favorite.id);
  expect(apply.state(ignored).needsUpdate).toBe(false);
  favorites.update(favorite.id, { expectedRevision: updated.revision, notes: 'new revision' });
  expect(apply.state(profiles.get('claude', 'daily')!).needsUpdate).toBe(true);
});

test('removing a protocol copy retargets linked profiles onto the surviving connection', async () => {
  const { app, favorite } = await setup();
  const favorites = app.services.get(IModelFavoriteService);
  const anthropic = favorite.connections[0]!;
  const responsesId = randomUUID();
  const withCopy = favorites.update(favorite.id, {
    expectedRevision: favorite.revision,
    connections: [
      { ...anthropic, protocol: 'anthropic-messages', protocols: ['anthropic-messages'] },
      {
        ...anthropic,
        id: responsesId,
        groupId: responsesId,
        label: `${anthropic.label} · codex`,
        protocol: 'openai-responses',
        protocols: ['openai-responses'],
      },
    ],
  });
  const apply = app.services.get(IModelFavoriteApplyService);
  const prepared = apply.plan(
    {
      favoriteId: withCopy.id,
      expectedRevision: withCopy.revision,
      items: [
        {
          harness: 'codex',
          connectionId: responsesId,
          profile: 'daily',
          existing: false,
          mode: 'save',
          overwriteDiverged: false,
          ignorePreference: false,
        },
      ],
    },
    'session',
  );
  apply.apply(prepared.id, randomUUID(), 'session');
  expect(app.services.get(IProfileService).get('codex', 'daily')!.modelFavorite!.connectionId).toBe(
    responsesId,
  );
  const collapsed = favorites.update(withCopy.id, {
    expectedRevision: withCopy.revision,
    connections: [
      {
        ...anthropic,
        protocol: 'anthropic-messages',
        protocols: ['anthropic-messages'],
      },
    ],
  });
  expect(collapsed.connections).toHaveLength(1);
  expect(collapsed.connections[0]!.protocols).toEqual(['anthropic-messages', 'openai-responses']);
  expect(app.services.get(IProfileService).get('codex', 'daily')!.modelFavorite!.connectionId).toBe(
    anthropic.id,
  );
});

test('removing an unreferenced Responses copy preserves its protocol on the survivor', async () => {
  const { app, favorite } = await setup();
  const favorites = app.services.get(IModelFavoriteService);
  const anthropic = favorite.connections[0]!;
  const responsesId = randomUUID();
  const withCopy = favorites.update(favorite.id, {
    expectedRevision: favorite.revision,
    connections: [
      { ...anthropic, protocol: 'anthropic-messages', protocols: ['anthropic-messages'] },
      {
        ...anthropic,
        id: responsesId,
        groupId: responsesId,
        label: `${anthropic.label} · codex`,
        protocol: 'openai-responses',
        protocols: ['openai-responses'],
      },
    ],
  });
  expect(app.services.get(IToolModelsService).favoriteDraftItems(favorite.id)).toEqual([]);

  const collapsed = favorites.update(withCopy.id, {
    expectedRevision: withCopy.revision,
    connections: [
      {
        ...anthropic,
        protocol: 'anthropic-messages',
        protocols: ['anthropic-messages'],
      },
    ],
  });

  expect(collapsed.connections).toHaveLength(1);
  expect(collapsed.connections[0]!.protocol).toBe('anthropic-messages');
  expect(collapsed.connections[0]!.protocols?.toSorted()).toEqual([
    'anthropic-messages',
    'openai-responses',
  ]);
});

test('removing unreferenced Responses and Chat copies accumulates their protocols', async () => {
  const { app, favorite } = await setup();
  const favorites = app.services.get(IModelFavoriteService);
  const anthropic = favorite.connections[0]!;
  const responsesId = randomUUID();
  const chatId = randomUUID();
  const withCopies = favorites.update(favorite.id, {
    expectedRevision: favorite.revision,
    connections: [
      { ...anthropic, protocol: 'anthropic-messages', protocols: ['anthropic-messages'] },
      {
        ...anthropic,
        id: responsesId,
        groupId: responsesId,
        label: `${anthropic.label} · codex`,
        protocol: 'openai-responses',
        protocols: ['openai-responses'],
      },
      {
        ...anthropic,
        id: chatId,
        groupId: chatId,
        label: `${anthropic.label} · kimi`,
        protocol: 'openai-chat',
        protocols: ['openai-chat'],
      },
    ],
  });
  expect(app.services.get(IToolModelsService).favoriteDraftItems(favorite.id)).toEqual([]);

  const collapsed = favorites.update(withCopies.id, {
    expectedRevision: withCopies.revision,
    connections: [
      {
        ...anthropic,
        protocol: 'anthropic-messages',
        protocols: ['anthropic-messages'],
      },
    ],
  });

  expect(collapsed.connections).toHaveLength(1);
  expect(collapsed.connections[0]!.protocol).toBe('anthropic-messages');
  expect(collapsed.connections[0]!.protocols?.toSorted()).toEqual([
    'anthropic-messages',
    'openai-chat',
    'openai-responses',
  ]);
});
async function applyCodexLoginCache() {
  const { app, provider } = await setup();
  const profiles = app.services.get(IProfileService);
  profiles.upsert(
    'codex',
    {
      name: 'auth-cache',
      providerId: provider.id,
      providerEndpoint: 'api',
      model: 'model',
      extras: { authMode: 'openai_auth' },
    },
    true,
  );
  const favorites = app.services.get(IModelFavoriteService);
  const favorite = favorites.capture({
    harness: 'codex',
    name: 'auth-cache',
    favoriteName: 'auth favorite',
    sourceFingerprint: favorites.sourceFingerprint('codex', 'auth-cache'),
    linkSource: true,
  });
  const apply = app.services.get(IModelFavoriteApplyService);
  const item = {
    harness: 'codex' as const,
    connectionId: favorite.connections[0]!.id,
    profile: 'auth-cache',
    existing: true,
    mode: 'activate' as const,
    overwriteDiverged: false,
    ignorePreference: false,
  };
  const blocked = apply.plan(
    { favoriteId: favorite.id, expectedRevision: 1, items: [item] },
    'session',
  );
  expect(blocked.items[0]!.projection.blockers).toHaveLength(1);
  const approved = apply.plan(
    {
      favoriteId: favorite.id,
      expectedRevision: 1,
      items: [{ ...item, allowAuthOverwrite: true }],
    },
    'session',
  );
  expect(approved.items[0]!.projection.blockers).toEqual([]);
  expect(approved.items[0]!.nativeFiles.some((file) => file.key === 'auth')).toBe(true);
  expect(JSON.stringify(approved)).not.toContain('test-secret-never-return');
  expect(apply.apply(approved.id, randomUUID(), 'session').items[0]!.status).toBe('applied');
}

test.each(['default', 'explicit'] as const)(
  'Codex login-cache approval and redaction (%s sandbox directory)',
  async (mode) => {
    const inheritedAuth = sandbox.home('auth.json');
    const inheritedConfig = sandbox.home('config.toml');
    const authSentinel = Buffer.from('{ "sentinel": "outside" }\n');
    const configSentinel = Buffer.from('# outside Codex config\n');
    writeFileSync(inheritedAuth, authSentinel);
    writeFileSync(inheritedConfig, configSentinel);
    sandbox.setEnv('CODEX_HOME', sandbox.homeDir);

    const explicit = mode === 'explicit';
    const codexSandbox = createSandbox(
      'hsw-favorite-codex',
      explicit ? { env: (home) => ({ CODEX_HOME: home('custom-codex') }) } : undefined,
    );
    try {
      const configDir = explicit ? 'custom-codex' : '.codex';
      const authPath = codexSandbox.home(configDir, 'auth.json');
      if (explicit) {
        mkdirSync(codexSandbox.home(configDir));
        writeFileSync(authPath, '{"sentinel":"inside"}\n');
      }

      await applyCodexLoginCache();

      expect(readFileSync(inheritedAuth).equals(authSentinel)).toBe(true);
      expect(readFileSync(inheritedConfig).equals(configSentinel)).toBe(true);
      expect(readFileSync(codexSandbox.home(configDir, 'config.toml'), 'utf8')).toContain(
        'requires_openai_auth = true',
      );
      const auth = JSON.parse(readFileSync(authPath, 'utf8'));
      expect(auth.OPENAI_API_KEY === 'test-secret-never-return').toBe(true);
      expect(auth.sentinel).toBe(explicit ? 'inside' : undefined);
    } finally {
      codexSandbox.dispose();
    }
    expect(process.env.CODEX_HOME).toBe(sandbox.homeDir);
  },
);

test('save-only generation never writes native files, is idempotent and protects linked fields', async () => {
  const { app, plan } = await setup();
  const prepared = await plan('dsh');
  expect(prepared.items[0]!.nativeFiles).toEqual([]);
  expect(JSON.stringify(prepared)).not.toContain('test-secret-never-return');
  const requestId = randomUUID();
  const result = await app.postJson<Record<string, unknown>>(
    `/api/model-favorite-plans/${prepared.id}/apply`,
    { requestId },
  );
  expect(
    await app.postJson<Record<string, unknown>>(`/api/model-favorite-plans/${prepared.id}/apply`, {
      requestId,
    }),
  ).toEqual(result);
  const files = app.services.get(IFileService);
  expect(files.exists(app.services.get(IEnvironmentService).files.active)).toBe(false);
  expect(files.exists(sandbox.home('.dsh/settings.yaml'))).toBe(false);
  const profile = app.services.get(IProfileService).get('dsh', 'daily')!;
  expect(profile.modelFavorite).toBeDefined();
  await expectResponseError(
    await app.patch('/api/harnesses/dsh/profiles/daily', { model: 'changed' }),
    ERROR_CODES.favoriteProfileDiverged,
  );
  expect((await app.patch('/api/harnesses/dsh/profiles/daily', { notes: 'my notes' })).status).toBe(
    200,
  );
});

test('applying a template reuses and links an unlinked profile with the same name', async () => {
  const { app, favorite, provider, plan } = await setup();
  const profiles = app.services.get(IProfileService);
  profiles.upsert(
    'pi',
    {
      name: 'daily',
      providerId: provider.id,
      providerEndpoint: 'api',
      model: 'previous-model',
      extras: { preserved: 'value' },
    },
    true,
  );

  const prepared = await plan('pi', true);
  expect(prepared.items[0]).toMatchObject({ profile: 'daily', existing: true });
  await app.postJson(`/api/model-favorite-plans/${prepared.id}/apply`, { requestId: randomUUID() });

  expect(profiles.list('pi')).toHaveLength(1);
  expect(profiles.get('pi', 'daily-2')).toBeUndefined();
  expect(profiles.get('pi', 'daily')).toMatchObject({
    model: 'model',
    extras: { preserved: 'value' },
    modelFavorite: { favoriteId: favorite.id },
  });
});

test('applying a template does not take over a same-name profile linked to another template', async () => {
  const { app, favorite, provider } = await setup();
  const profiles = app.services.get(IProfileService);
  profiles.upsert(
    'pi',
    {
      name: 'daily',
      providerId: provider.id,
      providerEndpoint: 'api',
      model: 'previous-model',
    },
    true,
  );
  const favorites = app.services.get(IModelFavoriteService);
  const other = favorites.create({
    name: 'other',
    notes: '',
    defaults: {},
    preferences: {},
    connections: favorite.connections,
  });
  const apply = app.services.get(IModelFavoriteApplyService);
  const otherPlan = apply.plan(
    {
      favoriteId: other.id,
      expectedRevision: other.revision,
      items: [
        {
          harness: 'pi',
          connectionId: other.connections[0]!.id,
          profile: 'daily',
          existing: false,
          mode: 'save',
          overwriteDiverged: false,
          ignorePreference: false,
        },
      ],
    },
    'session',
  );
  apply.apply(otherPlan.id, randomUUID(), 'session');

  await expectResponseError(
    await app.post('/api/model-favorite-plans', {
      favoriteId: favorite.id,
      expectedRevision: favorite.revision,
      items: [
        {
          harness: 'pi',
          connectionId: favorite.connections[0]!.id,
          profile: 'daily',
          existing: false,
          mode: 'save',
        },
      ],
    }),
    ERROR_CODES.favoriteInUse,
  );
  expect(profiles.get('pi', 'daily')?.modelFavorite?.favoriteId).toBe(other.id);
});

test('references prevent deleting unused provider endpoints and linked favorites', async () => {
  const { app, provider, favorite, plan } = await setup();
  await expectResponseError(
    await app.del(`/api/providers/${provider.id}`),
    ERROR_CODES.favoriteInUse,
  );
  await expectResponseError(
    await app.patch(`/api/providers/${provider.id}`, {
      endpoints: [{ key: 'other', baseUrl: 'https://other.example.com' }],
    }),
    ERROR_CODES.favoriteEndpointMissing,
  );
  const prepared = await plan();
  await app.postJson(`/api/model-favorite-plans/${prepared.id}/apply`, { requestId: randomUUID() });
  await expectResponseError(
    await app.request(`/api/model-favorites/${favorite.id}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expectedRevision: 1 }),
    }),
    ERROR_CODES.favoriteInUse,
  );
  // Renaming an endpoint key while keeping its baseUrl automatically migrates template references.
  const renamed = await app.patch(`/api/providers/${provider.id}`, {
    endpoints: [{ key: 'renamed', baseUrl: 'https://example.com' }],
  });
  expect(renamed.status).toBe(200);
  const migratedFavorite = (
    await app.json<{ data: ModelFavorite[] }>('/api/model-favorites')
  ).data.find((entry) => entry.id === favorite.id)!;
  expect(migratedFavorite.connections[0]!.endpointKey).toBe('renamed');
});

test('detaching an active profile preserves its configuration and activation, then allows template deletion', async () => {
  const { app, favorite, plan } = await setup();
  const prepared = await plan('pi', false, 'activate');
  await app.postJson(`/api/model-favorite-plans/${prepared.id}/apply`, { requestId: randomUUID() });
  const profiles = app.services.get(IProfileService);
  const before = profiles.get('pi', 'daily')!;
  expect(before.modelFavorite?.favoriteId).toBe(favorite.id);
  const activeBefore = app.services.get(IActivationService).getActive('pi');
  const files = app.services.get(IFileService);
  const nativeWrites: string[] = [];
  files.writeUserFile = (path) => {
    nativeWrites.push(path);
  };
  files.writeUserSecretFile = (path) => {
    nativeWrites.push(path);
  };
  const { data: source } = await app.json<{ data: { sourceFingerprint: string } }>(
    '/api/model-favorites/source/pi/daily',
  );
  const detached = await app.post('/api/model-favorites/source/pi/daily/detach', source);
  expect(detached.status).toBe(200);
  const after = profiles.get('pi', 'daily')!;
  expect(after.modelFavorite).toBeUndefined();
  expect(after).toEqual({ ...before, updatedAt: after.updatedAt, modelFavorite: undefined });
  expect(app.services.get(IActivationService).getActive('pi')).toEqual(activeBefore);
  expect(nativeWrites).toEqual([]);
  expect(app.services.get(IModelFavoriteService).list()[0]!.references).toEqual([]);
  const removed = await app.request(`/api/model-favorites/${favorite.id}`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ expectedRevision: favorite.revision }),
  });
  expect(removed.status).toBe(200);
  expect(profiles.get('pi', 'daily')).toEqual(after);
  expect(app.services.get(IActivationService).getActive('pi')).toEqual(activeBefore);
  expect(nativeWrites).toEqual([]);
});

test('revision and live changes invalidate plans without writes', async () => {
  const { app, favorite, plan } = await setup();
  const prepared = await plan();
  await app.patch(`/api/model-favorites/${favorite.id}`, { expectedRevision: 1, notes: 'changed' });
  await expectResponseError(
    await app.post(`/api/model-favorite-plans/${prepared.id}/apply`, { requestId: randomUUID() }),
    ERROR_CODES.favoritePlanStale,
  );
  expect(app.services.get(IProfileService).list('pi')).toEqual([]);
});

test('deleting a favorite invalidates its uncommitted plan without creating profiles', async () => {
  const { app, favorite, plan } = await setup();
  const prepared = await plan();
  const removed = await app.request(`/api/model-favorites/${favorite.id}`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ expectedRevision: favorite.revision }),
  });
  expect(removed.status).toBe(200);
  await expectResponseError(
    await app.post(`/api/model-favorite-plans/${prepared.id}/apply`, { requestId: randomUUID() }),
    ERROR_CODES.favoritePlanStale,
  );
  expect(app.services.get(IProfileService).list('pi')).toEqual([]);
});

test('capture failure restores vault, favorites and profiles together', async () => {
  const { app } = await setup();
  const profiles = app.services.get(IProfileService);
  profiles.upsert(
    'pi',
    {
      name: 'inline',
      model: 'model',
      baseUrl: 'https://example.com',
      apiKey: 'inline-test-key',
      extras: { api: 'anthropic-messages' },
    },
    true,
  );
  const favorites = app.services.get(IModelFavoriteService);
  const files = app.services.get(IFileService);
  const environment = app.services.get(IEnvironmentService);
  const before = [
    environment.files.profiles,
    environment.files.vault,
    environment.files.favorites,
  ].map((path) => files.readOptional(path));
  const write = files.writeJson.bind(files);
  let failed = false;
  files.writeJson = (path, value) => {
    if (path === environment.files.favorites && !failed) {
      failed = true;
      throw new Error('injected failure');
    }
    write(path, value);
  };
  expect(() =>
    favorites.capture({
      harness: 'pi',
      name: 'inline',
      sourceFingerprint: favorites.sourceFingerprint('pi', 'inline'),
      favoriteName: 'capture',
      extractCredential: true,
      linkSource: true,
    }),
  ).toThrow();
  expect(
    [environment.files.profiles, environment.files.vault, environment.files.favorites].map((path) =>
      files.readOptional(path),
    ),
  ).toEqual(before);
});

test('undo refuses to discard profiles created after a favorite operation', async () => {
  const { app, plan } = await setup();
  const prepared = await plan();
  await app.postJson(`/api/model-favorite-plans/${prepared.id}/apply`, { requestId: randomUUID() });
  const journal = app.services.get(IJournalService);
  const operation = journal.list()[0]!;
  app.services
    .get(IProfileService)
    .upsert(
      'pi',
      { name: 'later', model: 'model', apiKey: 'test-key', baseUrl: 'https://example.com' },
      true,
    );
  expect(() => journal.undo(operation.id)).toThrow();
  expect(app.services.get(IProfileService).get('pi', 'later')).toBeDefined();
});

type BackupPayload = {
  version: number;
  favorites: Array<{
    id: string;
    name: string;
    connections: Array<{ id: string; providerId: string; endpointKey: string }>;
  }>;
  providers: Array<{ id: string }>;
  profiles: Array<{
    harness: string;
    name: string;
    providerId?: string;
    modelFavorite?: {
      favoriteId: string;
      connectionId: string;
      baseline: { harness: string; providerId: string };
    };
  }>;
  active: Array<{ harness: string; name: string; official: boolean }>;
};

function rewrapBackup(
  app: Awaited<ReturnType<typeof createTestApp>>,
  mutate: (payload: BackupPayload) => void,
): TransferEnvelope {
  const transfer = app.services.get(ITransferService);
  const crypto = app.services.get(ICryptoService);
  const envelope = transfer.exportAll('test-passphrase', false);
  const payload = JSON.parse(
    crypto.open({ salt: envelope.kdf.salt, ...envelope.cipher }, 'test-passphrase'),
  ) as BackupPayload;
  mutate(payload);
  const sealed = crypto.seal(JSON.stringify(payload), 'test-passphrase');
  return {
    format: 'harness-switch-encrypted-export',
    version: 1,
    kdf: { name: 'scrypt', salt: sealed.salt },
    cipher: { name: 'aes-256-gcm', iv: sealed.iv, tag: sealed.tag, data: sealed.data },
  };
}

test('preview names the exact broken favorite reference in a backup', async () => {
  const { app, plan, favorite, provider } = await setup();
  const prepared = await plan();
  await app.postJson(`/api/model-favorite-plans/${prepared.id}/apply`, {
    requestId: randomUUID(),
  });
  const profileLabel = 'pi/daily';
  const original = rewrapBackup(app, () => {});
  const crypto = app.services.get(ICryptoService);
  const originalPayload = JSON.parse(
    crypto.open({ salt: original.kdf.salt, ...original.cipher }, 'test-passphrase'),
  ) as BackupPayload;
  const link = originalPayload.profiles[0]!.modelFavorite!;
  const connectionId = link.connectionId;
  const missingProviderId = randomUUID();
  const cases: Array<{
    label: string;
    code: string;
    mutate: (payload: BackupPayload) => void;
    params: Record<string, string | number>;
  }> = [
    {
      label: 'old payload version',
      code: ERROR_CODES.transferFavoriteVersionConflict,
      mutate: (payload) => {
        payload.version = 1;
      },
      params: { count: 2, sample: favorite.name },
    },
    {
      label: 'duplicate favorite',
      code: ERROR_CODES.transferDuplicateFavorite,
      mutate: (payload) => {
        payload.favorites.push(structuredClone(payload.favorites[0]!));
      },
      params: { favorite: favorite.name, id: favorite.id },
    },
    {
      label: 'missing favorite endpoint',
      code: ERROR_CODES.transferFavoriteEndpointMissing,
      mutate: (payload) => {
        payload.providers = [];
      },
      params: { favorite: favorite.name, provider: provider.id, endpoint: 'api' },
    },
    {
      label: 'missing favorite for profile',
      code: ERROR_CODES.transferFavoriteMissing,
      mutate: (payload) => {
        payload.favorites = [];
      },
      params: { profile: profileLabel, favorite: link.favoriteId },
    },
    {
      label: 'missing favorite connection',
      code: ERROR_CODES.transferFavoriteConnectionMissing,
      mutate: (payload) => {
        payload.favorites[0]!.connections[0]!.id = randomUUID();
      },
      params: { profile: profileLabel, favorite: favorite.name, connection: connectionId },
    },
    {
      label: 'missing baseline provider',
      code: ERROR_CODES.transferFavoriteBaselineProviderMissing,
      mutate: (payload) => {
        payload.profiles[0]!.modelFavorite!.baseline.providerId = missingProviderId;
      },
      params: { profile: profileLabel, favorite: favorite.name, provider: missingProviderId },
    },
    {
      label: 'favorite harness mismatch',
      code: ERROR_CODES.transferFavoriteHarnessMismatch,
      mutate: (payload) => {
        payload.profiles[0]!.modelFavorite!.baseline.harness = 'claude';
      },
      params: { profile: profileLabel, harness: 'pi', baselineHarness: 'claude' },
    },
    {
      label: 'missing profile provider',
      code: ERROR_CODES.transferFavoriteProfileProviderMissing,
      mutate: (payload) => {
        delete payload.profiles[0]!.providerId;
      },
      params: { profile: profileLabel, favorite: favorite.name },
    },
    {
      label: 'unknown profile provider',
      code: ERROR_CODES.transferFavoriteProfileProviderUnknown,
      mutate: (payload) => {
        payload.profiles[0]!.providerId = missingProviderId;
      },
      params: { profile: profileLabel, provider: missingProviderId },
    },
  ];

  for (const item of cases) {
    const envelope = rewrapBackup(app, (payload) => {
      item.mutate(payload);
    });
    const response = await app.post('/api/transfer/preview', {
      envelope,
      passphrase: 'test-passphrase',
    });
    expect(response.status, item.label).toBe(400);
    const body = (await response.json()) as {
      code: string;
      data: Record<string, string | number>;
      msg: string;
    };
    expect(body.code, item.label).toBe(item.code);
    expect(body.data, item.label).toEqual(item.params);
    expect(body.msg, item.label).toContain(String(Object.values(item.params)[0]));
  }

  // The original backup still previews after the failed validation attempts.
  const retry = await app.post('/api/transfer/preview', {
    envelope: original,
    passphrase: 'test-passphrase',
  });
  expect(retry.status).toBe(200);
});

test('export and GitHub push reject a broken favorite reference before sealing', async () => {
  const { app, plan, favorite } = await setup();
  const prepared = await plan();
  await app.postJson(`/api/model-favorite-plans/${prepared.id}/apply`, {
    requestId: randomUUID(),
  });
  const connectionId = favorite.connections[0]!.id;
  const files = app.services.get(IEnvironmentService).files;
  const stored = JSON.parse(readFileSync(files.favorites, 'utf8')) as {
    favorites: Array<{ connections: Array<{ id: string }> }>;
  };
  stored.favorites[0]!.connections[0]!.id = randomUUID();
  writeFileSync(files.favorites, JSON.stringify(stored));

  const exportResponse = await app.post('/api/transfer/export', {
    passphrase: 'test-passphrase',
    includeCodexLoginCache: false,
  });
  expect(exportResponse.status).toBe(400);
  expect(await exportResponse.json()).toMatchObject({
    code: ERROR_CODES.transferFavoriteConnectionMissing,
    data: { profile: 'pi/daily', favorite: favorite.name, connection: connectionId },
  });

  sandbox.stubFetch((url) => {
    if (url.includes('/user')) {
      return Response.json({ login: 'octocat', avatar_url: '' });
    }
    if (url.includes('/gists')) {
      return Response.json([]);
    }
    return new Response('Not found', { status: 404 });
  });
  const auth = await app.post('/api/github/token', { token: 'ghp_fake_token_12345' });
  expect(auth.status).toBe(200);
  const pushResponse = await app.post('/api/github/push', {
    passphrase: 'test-passphrase',
    includeCodexLoginCache: false,
  });
  expect(pushResponse.status).toBe(400);
  expect(await pushResponse.json()).toMatchObject({
    code: ERROR_CODES.transferFavoriteConnectionMissing,
    data: { profile: 'pi/daily', favorite: favorite.name, connection: connectionId },
  });
});

test('broken favorite links can be dropped to import profiles as independent profiles', async () => {
  const { app, plan, favorite } = await setup();
  const prepared = await plan();
  await app.postJson(`/api/model-favorite-plans/${prepared.id}/apply`, {
    requestId: randomUUID(),
  });
  const connectionId = favorite.connections[0]!.id;
  const broken = rewrapBackup(app, (payload) => {
    payload.favorites[0]!.connections[0]!.id = randomUUID();
  });

  const rejected = await app.post('/api/transfer/import', {
    envelope: broken,
    passphrase: 'test-passphrase',
    conflictPolicy: 'overwrite',
  });
  expect(rejected.status).toBe(400);
  expect(await rejected.json()).toMatchObject({
    code: ERROR_CODES.transferFavoriteConnectionMissing,
  });

  const previewResponse = await app.post('/api/transfer/preview', {
    envelope: broken,
    passphrase: 'test-passphrase',
    dropBrokenReferences: true,
  });
  expect(previewResponse.status).toBe(200);
  const preview = (await previewResponse.json()) as {
    dropBrokenReferences?: boolean;
    brokenFavoriteLinks?: Array<{
      harness: string;
      profile: string;
      code: string;
      data: Record<string, string>;
    }>;
    unusedFavorites?: string[];
  };
  expect(preview.dropBrokenReferences).toBe(true);
  expect(preview.brokenFavoriteLinks).toMatchObject([
    {
      harness: 'pi',
      profile: 'daily',
      code: ERROR_CODES.transferFavoriteConnectionMissing,
      data: { profile: 'pi/daily', favorite: favorite.name, connection: connectionId },
    },
  ]);
  expect(preview.unusedFavorites).toContain(favorite.name);

  const imported = await app.post('/api/transfer/import', {
    envelope: broken,
    passphrase: 'test-passphrase',
    conflictPolicy: 'overwrite',
    dropBrokenReferences: true,
  });
  expect(imported.status).toBe(200);
  const profile = app.services.get(IProfileService).get('pi', 'daily')!;
  expect(profile.modelFavorite).toBeUndefined();
  expect(profile.model).toBe('model');
});

test('export rejects a broken active state before sealing', async () => {
  const { app } = await setup();
  const files = app.services.get(IEnvironmentService).files;
  writeFileSync(
    files.active,
    JSON.stringify({
      dsh: {
        name: 'ghost',
        base_url: 'https://api.example.com',
        api_key: '',
        model: 'model',
      },
    }),
  );
  const exportResponse = await app.post('/api/transfer/export', {
    passphrase: 'test-passphrase',
    includeCodexLoginCache: false,
  });
  expect(exportResponse.status).toBe(400);
  expect(await exportResponse.json()).toMatchObject({
    code: ERROR_CODES.transferActiveProfileMissing,
    data: { harness: 'dsh', profile: 'ghost' },
  });
});

test('broken active states can be skipped on import and preview lists them', async () => {
  const { app, plan } = await setup();
  const prepared = await plan();
  await app.postJson(`/api/model-favorite-plans/${prepared.id}/apply`, {
    requestId: randomUUID(),
  });
  const broken = rewrapBackup(app, (payload) => {
    payload.active = [{ harness: 'pi', name: 'ghost', official: false }];
  });

  const rejected = await app.post('/api/transfer/preview', {
    envelope: broken,
    passphrase: 'test-passphrase',
  });
  expect(rejected.status).toBe(400);
  expect(await rejected.json()).toMatchObject({
    code: ERROR_CODES.transferActiveProfileMissing,
    data: { harness: 'pi', profile: 'ghost' },
  });

  const previewResponse = await app.post('/api/transfer/preview', {
    envelope: broken,
    passphrase: 'test-passphrase',
    dropBrokenReferences: true,
  });
  expect(previewResponse.status).toBe(200);
  const preview = (await previewResponse.json()) as {
    dropBrokenReferences?: boolean;
    brokenActiveStates?: Array<{ harness: string; profile: string }>;
    activeCount: number;
  };
  expect(preview.dropBrokenReferences).toBe(true);
  expect(preview.brokenActiveStates).toEqual([{ harness: 'pi', profile: 'ghost' }]);
  expect(preview.activeCount).toBe(0);

  const imported = await app.post('/api/transfer/import', {
    envelope: broken,
    passphrase: 'test-passphrase',
    conflictPolicy: 'overwrite',
    restoreActive: true,
    dropBrokenReferences: true,
  });
  expect(imported.status).toBe(200);
  expect(app.services.get(IActivationService).getActive('pi')).toBeNull();
});

test('v2 preserves remapped relationships, skip keeps target links, and legacy export omits favorites', async () => {
  const { app, plan, favorite } = await setup();
  const prepared = await plan();
  await app.postJson(`/api/model-favorite-plans/${prepared.id}/apply`, { requestId: randomUUID() });
  const transfer = app.services.get(ITransferService);
  const envelope = transfer.exportAll('test-passphrase', false);
  const crypto = app.services.get(ICryptoService);
  const payload = JSON.parse(
    crypto.open({ salt: envelope.kdf.salt, ...envelope.cipher }, 'test-passphrase'),
  );
  expect(payload.version).toBe(2);
  expect(payload.favorites).toHaveLength(1);
  transfer.importAll(envelope, 'test-passphrase', 'skip', false, false);
  expect(app.services.get(IProfileService).get('pi', 'daily')!.modelFavorite!.favoriteId).toBe(
    favorite.id,
  );
  transfer.importAll(envelope, 'test-passphrase', 'overwrite', false, false);
  const imported = app.services.get(IProfileService).get('pi', 'daily')!;
  expect(imported.modelFavorite!.favoriteId).not.toBe(favorite.id);
  const copied = app.services.get(IModelFavoriteStore).get(imported.modelFavorite!.favoriteId);
  expect(copied.connections[0]!.id).toBe(imported.modelFavorite!.connectionId);
  expect(copied.connections[0]!.providerId).toBe(imported.providerId!);
  expect(imported.modelFavorite!.baseline.providerId).toBe(imported.providerId!);
  const legacy = transfer.exportAll('test-passphrase', false, true);
  const old = JSON.parse(
    crypto.open({ salt: legacy.kdf.salt, ...legacy.cipher }, 'test-passphrase'),
  );
  expect(old.version).toBe(1);
  expect(old.favorites).toBeUndefined();
  expect(old.profiles.every((profile: { modelFavorite?: unknown }) => !profile.modelFavorite)).toBe(
    true,
  );
});

test('batch rollback keeps the first item and continues the third, and receipts survive restart', async () => {
  const { app, favorite } = await setup();
  const { data: prepared } = await app.postJson<{ data: FavoritePlan }>(
    '/api/model-favorite-plans',
    {
      favoriteId: favorite.id,
      expectedRevision: favorite.revision,
      items: ['claude', 'pi', 'dsh'].map((harness) => ({
        harness,
        connectionId: favorite.connections[0]!.id,
        profile: 'batch',
      })),
    },
  );
  const profiles = app.services.get(IProfileService);
  const upsert = profiles.upsert.bind(profiles);
  profiles.upsert = (harness, input, create) => {
    if (harness === 'pi') {
      throw new Error('injected item failure');
    }
    return upsert(harness, input, create);
  };
  const requestId = randomUUID();
  const { data: result } = await app.postJson<{
    data: { items: Array<{ harness: string; status: string }> };
  }>(`/api/model-favorite-plans/${prepared.id}/apply`, { requestId });
  expect(result.items.map((item) => [item.harness, item.status])).toEqual([
    ['claude', 'applied'],
    ['pi', 'failed'],
    ['dsh', 'applied'],
  ]);
  expect(profiles.get('claude', 'batch')).toBeDefined();
  expect(profiles.get('pi', 'batch')).toBeUndefined();
  expect(profiles.get('dsh', 'batch')).toBeDefined();
  const restarted = await createTestApp();
  expect(
    restarted.services
      .get(IModelFavoriteApplyService)
      .operation(requestId)
      .items.map((item) => item.status),
  ).toEqual(['applied', 'failed', 'applied']);
});

test('activation rolls back profiles and active when native writing fails', async () => {
  const { app, plan } = await setup();
  const prepared = await plan('pi', false, 'activate');
  const files = app.services.get(IFileService);
  const write = files.writeUserFile.bind(files);
  files.writeUserFile = (path, content) => {
    if (path.endsWith('models.json')) {
      throw new Error('injected native write failure');
    }
    write(path, content);
  };
  await app.postJson(`/api/model-favorite-plans/${prepared.id}/apply`, { requestId: randomUUID() });
  expect(app.services.get(IProfileService).get('pi', 'daily')).toBeUndefined();
  expect(app.services.get(IActivationService).getActive('pi')).toBeNull();
});

test('active save updates are blocked, but a metadata-only favorite revision can be applied without native writes', async () => {
  const { app, plan, favorite } = await setup();
  const active = await plan('pi', false, 'activate');
  await app.postJson(`/api/model-favorite-plans/${active.id}/apply`, { requestId: randomUUID() });
  const favorites = app.services.get(IModelFavoriteStore);
  favorites.update(favorite.id, { ...favorite, notes: 'new note' }, 1);
  const apply = app.services.get(IModelFavoriteApplyService);
  const next = apply.plan(
    {
      favoriteId: favorite.id,
      expectedRevision: 2,
      items: [
        {
          harness: 'pi',
          connectionId: favorite.connections[0]!.id,
          profile: 'daily',
          existing: true,
          mode: 'save',
          ignorePreference: false,
          overwriteDiverged: false,
        },
      ],
    },
    'test-session',
  );
  expect(next.items[0]!.projection.blockers).toEqual([]);
  const result = apply.apply(next.id, randomUUID(), 'test-session');
  expect(result.items[0]!.status).toBe('unchanged');
  expect(app.services.get(IProfileService).get('pi', 'daily')!.modelFavorite!.appliedRevision).toBe(
    2,
  );
  favorites.update(
    favorite.id,
    {
      ...favorite,
      connections: favorite.connections.map((connection) => ({
        ...connection,
        requestModelId: 'other-model',
      })),
    },
    2,
  );
  const blocked = apply.plan(
    {
      favoriteId: favorite.id,
      expectedRevision: 3,
      items: [
        {
          harness: 'pi',
          connectionId: favorite.connections[0]!.id,
          profile: 'daily',
          existing: true,
          mode: 'save',
          ignorePreference: false,
          overwriteDiverged: false,
        },
      ],
    },
    'test-session',
  );
  expect(blocked.items[0]!.projection.blockers.map((item) => item.code)).toContain(
    ERROR_CODES.favoriteActiveUpdateRequiresApply,
  );
});

test('collapsing protocol copies remaps tool-models drafts and bumps their revision', async () => {
  const { app, favorite } = await setup();
  const favorites = app.services.get(IModelFavoriteService);
  const anthropic = favorite.connections[0]!;
  const responsesId = randomUUID();
  const withCopy = favorites.update(favorite.id, {
    expectedRevision: favorite.revision,
    connections: [
      { ...anthropic, protocol: 'anthropic-messages', protocols: ['anthropic-messages'] },
      {
        ...anthropic,
        id: responsesId,
        groupId: responsesId,
        label: `${anthropic.label} · codex`,
        protocol: 'openai-responses',
        protocols: ['openai-responses'],
      },
    ],
  });
  const models = app.services.get(IToolModelsService);
  const itemId = randomUUID();
  models.save('kimi', {
    expectedRevision: 0,
    draft: {
      items: [
        {
          id: itemId,
          source: {
            kind: 'favorite',
            favoriteId: withCopy.id,
            connectionId: responsesId,
          },
          factOverrides: {},
          preferenceOverrides: {},
        },
      ],
      defaultItemId: null,
    },
  });
  expect(models.get('kimi').revision).toBe(1);
  const collapsed = favorites.update(withCopy.id, {
    expectedRevision: withCopy.revision,
    connections: [
      {
        ...anthropic,
        protocol: 'anthropic-messages',
        protocols: ['anthropic-messages'],
      },
    ],
  });
  const state = models.get('kimi');
  expect(state.revision).toBe(2);
  expect(state.draft.items[0]!.source).toMatchObject({
    kind: 'favorite',
    favoriteId: collapsed.id,
    connectionId: anthropic.id,
  });
  expect(state.draft.items[0]!.source).not.toHaveProperty('snapshot');
  const preview = await app.postJson<{ data: unknown }>(`/api/tool-models/kimi/preview`, {
    expectedRevision: state.revision,
    draft: state.draft,
  });
  expect(preview).toBeDefined();
});

test('a failed profile remap rolls back the favorite store via liveWrite.transaction', async () => {
  const { app, favorite } = await setup();
  const favorites = app.services.get(IModelFavoriteService);
  const profiles = app.services.get(IProfileService);
  const anthropic = favorite.connections[0]!;
  const responsesId = randomUUID();
  const withCopy = favorites.update(favorite.id, {
    expectedRevision: favorite.revision,
    connections: [
      { ...anthropic, protocol: 'anthropic-messages', protocols: ['anthropic-messages'] },
      {
        ...anthropic,
        id: responsesId,
        groupId: responsesId,
        label: `${anthropic.label} · codex`,
        protocol: 'openai-responses',
        protocols: ['openai-responses'],
      },
    ],
  });
  const apply = app.services.get(IModelFavoriteApplyService);
  apply.apply(
    apply.plan(
      {
        favoriteId: withCopy.id,
        expectedRevision: withCopy.revision,
        items: [
          {
            harness: 'codex',
            connectionId: responsesId,
            profile: 'daily',
            existing: false,
            mode: 'save',
            overwriteDiverged: false,
            ignorePreference: false,
          },
        ],
      },
      'session',
    ).id,
    randomUUID(),
    'session',
  );
  const before = favorites.list().find((entry) => entry.id === withCopy.id)!;
  const link = spyOn(profiles, 'setFavoriteLink').mockImplementation(() => {
    throw new Error('simulated profile write failure');
  });
  expect(() =>
    favorites.update(withCopy.id, {
      expectedRevision: withCopy.revision,
      connections: [
        {
          ...anthropic,
          protocol: 'anthropic-messages',
          protocols: ['anthropic-messages'],
        },
      ],
    }),
  ).toThrow('simulated profile write failure');
  link.mockRestore();
  const after = favorites.list().find((entry) => entry.id === withCopy.id)!;
  expect(after.revision).toBe(before.revision);
  expect(after.connections.map((entry) => entry.id).sort()).toEqual(
    before.connections.map((entry) => entry.id).sort(),
  );
  expect(profiles.get('codex', 'daily')!.modelFavorite!.connectionId).toBe(responsesId);
});

test('absorbing Responses and Chat copies accumulates protocols onto the survivor', async () => {
  const { app, favorite } = await setup();
  const favorites = app.services.get(IModelFavoriteService);
  const anthropic = favorite.connections[0]!;
  const responsesId = randomUUID();
  const chatId = randomUUID();
  const withCopies = favorites.update(favorite.id, {
    expectedRevision: favorite.revision,
    connections: [
      { ...anthropic, protocol: 'anthropic-messages', protocols: ['anthropic-messages'] },
      {
        ...anthropic,
        id: responsesId,
        groupId: responsesId,
        label: `${anthropic.label} · codex`,
        protocol: 'openai-responses',
        protocols: ['openai-responses'],
      },
      {
        ...anthropic,
        id: chatId,
        groupId: chatId,
        label: `${anthropic.label} · kimi`,
        protocol: 'openai-chat',
        protocols: ['openai-chat'],
      },
    ],
  });
  const apply = app.services.get(IModelFavoriteApplyService);
  for (const [harness, connectionId] of [
    ['codex', responsesId],
    ['kimi', chatId],
  ] as const) {
    apply.apply(
      apply.plan(
        {
          favoriteId: withCopies.id,
          expectedRevision: withCopies.revision,
          items: [
            {
              harness,
              connectionId,
              profile: 'daily',
              existing: false,
              mode: 'save',
              overwriteDiverged: false,
              ignorePreference: false,
            },
          ],
        },
        'session',
      ).id,
      randomUUID(),
      'session',
    );
  }
  const collapsed = favorites.update(withCopies.id, {
    expectedRevision: withCopies.revision,
    connections: [
      {
        ...anthropic,
        protocol: 'anthropic-messages',
        protocols: ['anthropic-messages'],
      },
    ],
  });
  expect(collapsed.connections).toHaveLength(1);
  expect(collapsed.connections[0]!.protocols?.slice().sort()).toEqual([
    'anthropic-messages',
    'openai-chat',
    'openai-responses',
  ]);
  const profiles = app.services.get(IProfileService);
  expect(profiles.get('codex', 'daily')!.modelFavorite!.connectionId).toBe(anthropic.id);
  expect(profiles.get('kimi', 'daily')!.modelFavorite!.connectionId).toBe(anthropic.id);
});
