import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import {
  ERROR_CODES,
  type FavoritePlan,
  type ModelFavorite,
  type OverwritePreview,
} from '@seaveyon/harness-switch-shared';
import { IActivationService } from '../src/services/activation';
import { IEnvironmentService } from '../src/services/environment';
import { IFileService } from '../src/services/files';
import { IJournalService } from '../src/services/journal';
import { IModelFavoriteApplyService } from '../src/services/model-favorite-apply';
import { IProfileService } from '../src/services/profiles';
import { IToolModelsService } from '../src/services/tool-models';
import { asSession, createSandbox, createTestApp, loginAgain, type Sandbox } from './support';
import { expectResponseError } from './support/http-error';

let sandbox: Sandbox;
beforeEach(() => {
  sandbox = createSandbox('hsw-favorite-overwrite');
});
afterEach(() => sandbox.dispose());

async function setup({ extraAccount = false } = {}) {
  const app = await createTestApp();
  const { provider } = await app.postJson<{ provider: { id: string } }>('/api/providers', {
    name: 'channel',
    apiKey: 'first-account-secret',
    endpoints: [{ key: 'api', baseUrl: 'https://example.com' }],
  });
  const extra = extraAccount
    ? await app.postJson<{ provider: { id: string } }>('/api/providers', {
        name: 'another old account',
        apiKey: 'another-old-account-secret',
        endpoints: [{ key: 'api', baseUrl: 'https://example.org' }],
      })
    : null;
  const keepId = randomUUID();
  const removeId = randomUUID();
  const { data: favorite } = await app.postJson<{ data: ModelFavorite }>('/api/model-favorites', {
    name: 'daily',
    defaultConnectionId: keepId,
    connections: [
      {
        id: keepId,
        label: 'keep',
        providerId: provider.id,
        endpointKey: 'api',
        protocol: 'openai-chat',
        requestModelId: 'model-keep',
      },
      {
        id: removeId,
        label: 'old',
        providerId: provider.id,
        endpointKey: 'api',
        protocol: 'anthropic-messages',
        requestModelId: 'model-old',
      },
      ...(extra ? [replacement(randomUUID(), extra.provider.id)] : []),
    ],
  });
  const draft = (connections: unknown[]) => ({
    name: 'daily',
    notes: '',
    defaults: {},
    preferences: {},
    defaultConnectionId: keepId,
    connections,
  });
  const preview = async (connections: unknown[], remaps: unknown[] = []) =>
    (
      await app.postJson<{ data: OverwritePreview }>(
        `/api/model-favorites/${favorite.id}/overwrite-preview`,
        { expectedRevision: favorite.revision, draft: draft(connections), remaps },
      )
    ).data;
  const link = async (
    harness: 'pi' | 'claude' | 'kimi',
    profile: string,
    connectionId: string,
    mode: 'save' | 'activate' = 'save',
  ) => {
    const apply = app.services.get(IModelFavoriteApplyService);
    const prepared = apply.plan(
      {
        favoriteId: favorite.id,
        expectedRevision: favorite.revision,
        items: [
          {
            harness,
            connectionId,
            profile,
            existing: false,
            mode,
            overwriteDiverged: false,
            ignorePreference: false,
          },
        ],
      },
      app.cookie,
    );
    apply.apply(prepared.id, randomUUID(), app.cookie);
    return prepared;
  };
  return { app, favorite, provider, keepId, removeId, draft, preview, link };
}

const replacement = (id: string, providerId: string, overrides: Record<string, unknown> = {}) => ({
  id,
  label: 'new',
  providerId,
  endpointKey: 'api',
  protocol: 'openai-chat',
  requestModelId: 'model-new',
  ...overrides,
});

test('regular save without remaps still refuses when a linked profile loses its channel', async () => {
  const { app, favorite, keepId, removeId, link, draft } = await setup();
  await link('pi', 'daily', removeId);
  await expectResponseError(
    await app.patch(`/api/model-favorites/${favorite.id}`, {
      expectedRevision: favorite.revision,
      ...draft([favorite.connections[0]]),
    }),
    ERROR_CODES.favoriteConnectionInUse,
  );
  // A remap without the preview record behind it is equally refused.
  await expectResponseError(
    await app.patch(`/api/model-favorites/${favorite.id}`, {
      expectedRevision: favorite.revision,
      ...draft([favorite.connections[0]]),
      connectionRemaps: [
        {
          harness: 'pi',
          profile: 'daily',
          fromConnectionId: removeId,
          resolution: 'chosen',
          connectionId: keepId,
          overwriteDiverged: false,
          ignorePreference: false,
        },
      ],
    }),
    ERROR_CODES.favoritePlanStale,
  );
});

test('preview is read-only: stores stay byte-identical, including an unrelated profile with a dead endpoint', async () => {
  const { app, favorite, removeId, link, preview } = await setup();
  const profiles = app.services.get(IProfileService);
  const files = app.services.get(IFileService);
  const environment = app.services.get(IEnvironmentService);
  await link('pi', 'daily', removeId);
  // Plant an unrelated profile whose endpoint the vault no longer knows. list() repairs
  // such a profile as a side effect; the preview must read without that write.
  const stored = JSON.parse(files.readOptional(environment.files.profiles)!);
  const { model_favorite: _link, ...base } = stored.pi.daily;
  stored.pi.bystander = { ...base, provider_endpoint: 'ghost' };
  files.writeJson(environment.files.profiles, stored);
  const before = files.readOptional(environment.files.profiles);
  const result = await preview([favorite.connections[0]]);
  expect(result.affected).toHaveLength(1);
  expect(result.affected[0]).toMatchObject({ harness: 'pi', profile: 'daily', resolution: 'none' });
  expect(result.items).toHaveLength(0);
  expect(files.readOptional(environment.files.profiles)).toBe(before);
  // Premise check: a repairing list would have rewritten the file.
  profiles.list('pi');
  expect(files.readOptional(environment.files.profiles)).not.toBe(before);
});

test('a unique same-account equivalent maps automatically; two candidates require a choice', async () => {
  const { favorite, provider, removeId, link, preview } = await setup();
  await link('pi', 'daily', removeId);
  const equivalent = (protocol: string) =>
    replacement(randomUUID(), provider.id, { protocol, requestModelId: 'model-old' });
  // The removed row's anthropic protocol folds onto the chat survivor, like the
  // equivalent collapse in a regular save.
  const unique = await preview([favorite.connections[0], equivalent('openai-chat')]);
  expect(unique.affected[0]!.resolution).toBe('auto');
  expect(unique.affected[0]!.connectionId).toBe(
    unique.resolvedFavorite.connections.find((entry) => entry.requestModelId === 'model-old')!.id,
  );
  const merged = unique.resolvedFavorite.connections.find(
    (entry) => entry.requestModelId === 'model-old',
  );
  expect(merged!.protocols).toEqual(['openai-chat', 'anthropic-messages']);
  const ambiguous = await preview([
    favorite.connections[0],
    equivalent('anthropic-messages'),
    equivalent('openai-responses'),
  ]);
  expect(ambiguous.affected[0]!.resolution).toBe('none');
  expect(ambiguous.affected[0]!.connectionId).toBeUndefined();
});

test('an explicit cross-account remap applies without absorbing protocols', async () => {
  const { app, favorite, keepId, removeId, link, preview } = await setup();
  await link('pi', 'daily', removeId);
  const { provider: other } = await app.postJson<{ provider: { id: string } }>('/api/providers', {
    name: 'elsewhere',
    apiKey: 'second-account-secret',
    endpoints: [{ key: 'api', baseUrl: 'https://elsewhere.example' }],
  });
  const targetId = randomUUID();
  const result = await preview(
    [favorite.connections[0], replacement(targetId, other.id)],
    [
      {
        harness: 'pi',
        profile: 'daily',
        fromConnectionId: removeId,
        resolution: 'chosen',
        connectionId: targetId,
        overwriteDiverged: false,
        ignorePreference: false,
      },
    ],
  );
  expect(result.affected[0]!.resolution).toBe('chosen');
  expect(result.affected[0]!.connectionId).toBe(targetId);
  const merged = result.resolvedFavorite.connections.find((entry) => entry.id === targetId);
  expect(merged!.protocols).toEqual(['openai-chat']);
  // The keep connection also stays addressable for the remap echo.
  expect(result.resolvedFavorite.connections.some((entry) => entry.id === keepId)).toBe(true);
});

test('an explicit remap onto a protocol the tool cannot consume is refused', async () => {
  const { app, favorite, provider, removeId, link, draft } = await setup();
  await link('claude', 'daily', removeId);
  const chatOnly = randomUUID();
  await expectResponseError(
    await app.post(`/api/model-favorites/${favorite.id}/overwrite-preview`, {
      expectedRevision: favorite.revision,
      draft: draft([favorite.connections[0], replacement(chatOnly, provider.id)]),
      remaps: [
        {
          harness: 'claude',
          profile: 'daily',
          fromConnectionId: removeId,
          resolution: 'chosen',
          connectionId: chatOnly,
          overwriteDiverged: false,
          ignorePreference: false,
        },
      ],
    }),
    ERROR_CODES.favoriteProtocolUnsupported,
  );
});

test('confirm re-checks correspondence: changed decisions or a new stranded reference void the preview', async () => {
  const { app, favorite, provider, removeId, link, preview, draft } = await setup();
  await link('pi', 'daily', removeId);
  const targetId = randomUUID();
  const remaps = [
    {
      harness: 'pi',
      profile: 'daily',
      fromConnectionId: removeId,
      resolution: 'chosen',
      connectionId: targetId,
      overwriteDiverged: false,
      ignorePreference: false,
    },
  ];
  const connections = [favorite.connections[0], replacement(targetId, provider.id)];
  const result = await preview(connections, remaps);
  // A decision aimed at a reference that no longer strands is not one the preview made.
  await expectResponseError(
    await app.patch(`/api/model-favorites/${favorite.id}`, {
      expectedRevision: favorite.revision,
      ...draft([favorite.connections[0]]),
      overwriteApprovalId: result.id,
      connectionRemaps: [{ ...remaps[0]!, fromConnectionId: favorite.connections[0]!.id }],
    }),
    ERROR_CODES.favoritePlanStale,
  );
  // A reference that appeared after the preview must not ride an old approval either.
  await link('pi', 'second', removeId);
  await expectResponseError(
    await app.patch(`/api/model-favorites/${favorite.id}`, {
      expectedRevision: favorite.revision,
      ...draft(connections),
      overwriteApprovalId: result.id,
      connectionRemaps: remaps,
    }),
    ERROR_CODES.favoritePlanStale,
  );
  // A different session cannot consume the record.
  const other = asSession(app, await loginAgain(app));
  await expectResponseError(
    await other.patch(`/api/model-favorites/${favorite.id}`, {
      expectedRevision: favorite.revision,
      ...draft(connections),
      overwriteApprovalId: result.id,
      connectionRemaps: remaps,
    }),
    ERROR_CODES.favoritePlanExpired,
  );
});

test('confirm re-checks state: an active switch or a template edit voids the preview', async () => {
  const { app, favorite, provider, removeId, link, preview, draft } = await setup();
  await link('pi', 'daily', removeId, 'activate');
  await link('pi', 'spare', favorite.connections[0]!.id);
  const targetId = randomUUID();
  const remaps = [
    {
      harness: 'pi',
      profile: 'daily',
      fromConnectionId: removeId,
      resolution: 'chosen',
      connectionId: targetId,
      overwriteDiverged: false,
      ignorePreference: false,
    },
  ];
  const connections = [favorite.connections[0], replacement(targetId, provider.id)];
  const result = await preview(connections, remaps);
  expect(result.affected[0]!.inUse).toBe(true);
  // The active pointer moved after the preview: the record is dead, not replayable.
  app.services.get(IActivationService).activate('pi', 'spare');
  await expectResponseError(
    await app.patch(`/api/model-favorites/${favorite.id}`, {
      expectedRevision: favorite.revision,
      ...draft(connections),
      overwriteApprovalId: result.id,
      connectionRemaps: remaps,
    }),
    ERROR_CODES.favoritePlanStale,
  );
  const retry = await preview(connections, remaps);
  // A different session cannot consume the record.
  const other = asSession(app, await loginAgain(app));
  await expectResponseError(
    await other.patch(`/api/model-favorites/${favorite.id}`, {
      expectedRevision: favorite.revision,
      ...draft(connections),
      overwriteApprovalId: retry.id,
      connectionRemaps: remaps,
    }),
    ERROR_CODES.favoritePlanExpired,
  );
  await app.patch(`/api/model-favorites/${favorite.id}`, {
    expectedRevision: favorite.revision,
    ...draft(connections),
    overwriteApprovalId: retry.id,
    connectionRemaps: remaps,
  });
  // The record was consumed; a replay of the same confirm is refused outright.
  await expectResponseError(
    await app.patch(`/api/model-favorites/${favorite.id}`, {
      expectedRevision: favorite.revision + 1,
      notes: 'replay',
      overwriteApprovalId: retry.id,
      connectionRemaps: remaps,
    }),
    ERROR_CODES.favoritePlanExpired,
  );
});

test('confirm remaps the link and the saved template; the follow-up plan matches the preview', async () => {
  const { app, favorite, provider, removeId, link, preview, draft } = await setup();
  await link('pi', 'daily', removeId, 'activate');
  const targetId = randomUUID();
  const remaps = [
    {
      harness: 'pi',
      profile: 'daily',
      fromConnectionId: removeId,
      resolution: 'chosen',
      connectionId: targetId,
      overwriteDiverged: false,
      ignorePreference: false,
    },
  ];
  const connections = [favorite.connections[0], replacement(targetId, provider.id)];
  const result = await preview(connections, remaps);
  expect(result.affected[0]).toMatchObject({ inUse: true, connectionId: targetId });
  expect(result.items[0]!.mode).toBe('activate');
  expect(result.items[0]!.diff.some((entry) => entry.field === 'model')).toBe(true);
  expect(result.items[0]!.nativeFiles.some((file) => file.changed)).toBe(true);
  expect(result.blockers).toHaveLength(0);
  const saved = (
    await app.patch(`/api/model-favorites/${favorite.id}`, {
      expectedRevision: favorite.revision,
      ...draft(connections),
      overwriteApprovalId: result.id,
      connectionRemaps: remaps,
    })
  ).status;
  expect(saved).toBeLessThan(400);
  const profiles = app.services.get(IProfileService);
  const relinked = profiles.get('pi', 'daily')!;
  expect(relinked.modelFavorite!.connectionId).toBe(targetId);
  expect(relinked.modelFavorite!.baseline.model).toBe('model-old');
  const apply = app.services.get(IModelFavoriteApplyService);
  const plan = apply.plan(
    {
      favoriteId: favorite.id,
      expectedRevision: favorite.revision + 1,
      items: [
        {
          harness: 'pi',
          connectionId: targetId,
          profile: 'daily',
          existing: true,
          mode: 'activate',
          overwriteDiverged: false,
          ignorePreference: false,
        },
      ],
    },
    app.cookie,
  );
  // Same inputs as the preview, so the confirm-time plan is the previewed plan.
  expect(plan.items[0]!.diff).toEqual(result.items[0]!.diff);
  expect(plan.items[0]!.nativeFiles).toEqual(result.items[0]!.nativeFiles);
  apply.apply(plan.id, randomUUID(), app.cookie);
  const applied = profiles.get('pi', 'daily')!;
  expect(applied.model).toBe('model-new');
  expect(apply.state(applied).needsUpdate).toBe(false);
  const receipts = app.services
    .get(IJournalService)
    .list()
    .filter((entry) => entry.kind === 'favorite-apply' && entry.profile === 'daily');
  expect(receipts.length).toBeGreaterThan(0);
});

test('a non-active profile updates as metadata only, without native writes', async () => {
  const { app, favorite, provider, removeId, link, preview, draft } = await setup();
  await link('pi', 'daily', removeId);
  const targetId = randomUUID();
  const remaps = [
    {
      harness: 'pi',
      profile: 'daily',
      fromConnectionId: removeId,
      resolution: 'chosen',
      connectionId: targetId,
      overwriteDiverged: false,
      ignorePreference: false,
    },
  ];
  const connections = [favorite.connections[0], replacement(targetId, provider.id)];
  const result = await preview(connections, remaps);
  expect(result.items[0]!.mode).toBe('save');
  expect(result.items[0]!.nativeFiles).toHaveLength(0);
  await app.patch(`/api/model-favorites/${favorite.id}`, {
    expectedRevision: favorite.revision,
    ...draft(connections),
    overwriteApprovalId: result.id,
    connectionRemaps: remaps,
  });
  const apply = app.services.get(IModelFavoriteApplyService);
  const plan = apply.plan(
    {
      favoriteId: favorite.id,
      expectedRevision: favorite.revision + 1,
      items: [
        {
          harness: 'pi',
          connectionId: targetId,
          profile: 'daily',
          existing: true,
          mode: 'save',
          overwriteDiverged: false,
          ignorePreference: false,
        },
      ],
    },
    app.cookie,
  );
  expect(plan.items[0]!.nativeFiles).toHaveLength(0);
  apply.apply(plan.id, randomUUID(), app.cookie);
  const receipt = app.services
    .get(IJournalService)
    .list()
    .filter((entry) => entry.kind === 'favorite-apply' && entry.profile === 'daily')
    .at(-1)!;
  // Metadata-only: no native files were part of the transaction.
  expect(receipt.files).toHaveLength(0);
  expect(app.services.get(IProfileService).get('pi', 'daily')!.model).toBe('model-new');
});

test('a diverged profile blocks until the overwrite consent is set', async () => {
  const { app, favorite, provider, removeId, link, preview, draft } = await setup();
  await link('pi', 'daily', removeId);
  app.services.get(IProfileService).applyBackfill('pi', 'daily', { model: 'hand-edited' });
  const targetId = randomUUID();
  const remaps = [
    {
      harness: 'pi',
      profile: 'daily',
      fromConnectionId: removeId,
      resolution: 'chosen',
      connectionId: targetId,
      overwriteDiverged: false,
      ignorePreference: false,
    },
  ];
  const connections = [favorite.connections[0], replacement(targetId, provider.id)];
  const blocked = await preview(connections, remaps);
  expect(blocked.items[0]!.projection.blockers[0]!.code).toBe(ERROR_CODES.favoriteProfileDiverged);
  await expectResponseError(
    await app.patch(`/api/model-favorites/${favorite.id}`, {
      expectedRevision: favorite.revision,
      ...draft(connections),
      overwriteApprovalId: blocked.id,
      connectionRemaps: remaps,
    }),
    ERROR_CODES.favoriteProfileDiverged,
  );
  const consented = await preview(connections, [{ ...remaps[0]!, overwriteDiverged: true }]);
  expect(consented.items[0]!.projection.blockers).toHaveLength(0);
  expect(
    (
      await app.patch(`/api/model-favorites/${favorite.id}`, {
        expectedRevision: favorite.revision,
        ...draft(connections),
        overwriteApprovalId: consented.id,
        connectionRemaps: [{ ...remaps[0]!, overwriteDiverged: true }],
      })
    ).status,
  ).toBeLessThan(400);
});

test('an active binding adds and removes options with the template without overwrite decisions', async () => {
  const { app, favorite, provider, keepId, removeId, preview, draft } = await setup();
  const models = app.services.get(IToolModelsService);
  const defaultItemId = randomUUID();
  const removedItemId = randomUUID();
  models.save('kimi', {
    expectedRevision: 0,
    draft: {
      items: [
        { id: defaultItemId, connectionId: keepId },
        { id: removedItemId, connectionId: removeId },
      ].map(({ id, connectionId }) => ({
        id,
        source: { kind: 'favorite' as const, favoriteId: favorite.id, connectionId },
        factOverrides: {},
        preferenceOverrides: {},
      })),
      defaultItemId,
    },
  });
  const plan = models.preview(
    'kimi',
    { expectedRevision: 1, draft: models.get('kimi').draft },
    app.cookie,
  );
  models.apply('kimi', plan.id, app.cookie);
  const targetId = randomUUID();
  const connections = [favorite.connections[0], replacement(targetId, provider.id)];
  const next = {
    ...draft(connections),
    toolBindings: { kimi: { modelIds: [keepId, targetId], defaultModelId: keepId } },
  };
  const result = await preview(connections);
  expect(result.blockers).toEqual([]);
  expect(result.items).toEqual([]);
  expect(result.affected).toEqual([]);
  const nativeBefore = app.services
    .get(IFileService)
    .readOptional(sandbox.home('.kimi-code', 'config.toml'));
  const response = await app.patch(`/api/model-favorites/${favorite.id}`, {
    expectedRevision: favorite.revision,
    ...next,
  });
  expect(response.ok).toBe(true);
  const state = models.get('kimi');
  expect(state.revision).toBe(3);
  expect(state.draft.defaultItemId).toBe(defaultItemId);
  expect(state.draft.items.map((item) => item.id)).toEqual([defaultItemId, expect.any(String)]);
  expect(models.favoriteDraftItems(favorite.id).map((item) => item.connectionId)).toEqual([
    keepId,
    targetId,
  ]);
  expect(state.draft.items[1]!.source).not.toHaveProperty('snapshot');
  expect(models.collectionModelProfiles('kimi').map((model) => model.model)).toEqual([
    'model-keep',
    'model-new',
  ]);
  expect(app.services.get(IActivationService).getActive('kimi')).toMatchObject({
    toolModelId: favorite.id,
    toolModelItemId: defaultItemId,
    model: 'model-keep',
  });
  expect(
    app.services.get(IFileService).readOptional(sandbox.home('.kimi-code', 'config.toml')),
  ).toBe(nativeBefore);
});

test('a removed default falls back to the tool default; a rename does not bump the draft', async () => {
  const { app, favorite, keepId, removeId, preview, draft } = await setup();
  const models = app.services.get(IToolModelsService);
  const keptItemId = randomUUID();
  const removedItemId = randomUUID();
  models.save('kimi', {
    expectedRevision: 0,
    draft: {
      items: [
        { id: keptItemId, connectionId: keepId },
        { id: removedItemId, connectionId: removeId },
      ].map(({ id, connectionId }) => ({
        id,
        source: { kind: 'favorite' as const, favoriteId: favorite.id, connectionId },
        factOverrides: {},
        preferenceOverrides: {},
      })),
      defaultItemId: removedItemId,
    },
  });
  const connections = [favorite.connections[0]];
  const toolBindings = { kimi: { modelIds: [keepId], defaultModelId: keepId } };
  const result = await preview(connections);
  expect(result.affected).toEqual([]);
  expect(result.blockers).toEqual([]);
  const response = await app.patch(`/api/model-favorites/${favorite.id}`, {
    expectedRevision: favorite.revision,
    ...draft(connections),
    toolBindings,
  });
  expect(response.ok).toBe(true);
  expect(models.get('kimi').draft).toMatchObject({
    defaultItemId: keptItemId,
    items: [{ id: keptItemId }],
  });
  const renamed = await app.patch(`/api/model-favorites/${favorite.id}`, {
    expectedRevision: favorite.revision + 1,
    ...draft(connections),
    name: 'renamed',
    toolBindings,
  });
  expect(renamed.ok).toBe(true);
  expect(models.get('kimi').revision).toBe(2);
});

test('a legacy orphaned collection draft inherits its applied profile remap', async () => {
  const { app, favorite, provider, removeId, link, preview, draft } = await setup();
  await link('kimi', 'col', removeId);
  const models = app.services.get(IToolModelsService);
  const profiles = app.services.get(IProfileService);
  profiles.setFavoriteLink('kimi', 'col', {
    ...profiles.get('kimi', 'col')!.modelFavorite!,
    collectionOverrides: { factOverrides: {}, preferenceOverrides: {} },
  });
  // Collection apply originally reused the connection id as the item id. An older
  // overwrite could move the applied profile without moving that original draft source.
  const orphanId = randomUUID();
  app.services.get(IFileService).writeJson(app.services.get(IEnvironmentService).files.toolModels, {
    version: 1,
    collections: {
      kimi: {
        revision: 1,
        draft: {
          items: [
            {
              id: orphanId,
              source: { kind: 'favorite', favoriteId: favorite.id, connectionId: orphanId },
              factOverrides: {},
              preferenceOverrides: {},
            },
          ],
          defaultItemId: null,
        },
        applied: [{ id: orphanId, profile: 'col' }],
      },
    },
  });
  const targetId = randomUUID();
  const remaps = [
    {
      harness: 'kimi',
      profile: 'col',
      fromConnectionId: removeId,
      resolution: 'chosen',
      connectionId: targetId,
      overwriteDiverged: false,
      ignorePreference: false,
    },
  ];
  const connections = [favorite.connections[0], replacement(targetId, provider.id)];
  const result = await preview(connections, remaps);

  expect(result.affected).toHaveLength(1);
  expect(result.affected[0]).toMatchObject({ harness: 'kimi', profile: 'col' });
  expect(result.blockers).toHaveLength(0);
  const response = await app.patch(`/api/model-favorites/${favorite.id}`, {
    expectedRevision: favorite.revision,
    ...draft(connections),
    overwriteApprovalId: result.id,
    connectionRemaps: remaps,
  });
  expect(response.ok).toBe(true);
  expect(profiles.get('kimi', 'col')!.modelFavorite!.connectionId).toBe(targetId);
  const draftItems = models.favoriteDraftItems(favorite.id);
  expect(draftItems).toHaveLength(2);
  expect(draftItems).toContainEqual({
    harness: 'kimi',
    itemId: orphanId,
    favoriteId: favorite.id,
    connectionId: targetId,
    profile: 'col',
  });
});

test('an equivalent protocol copy keeps the existing option identity', async () => {
  const { app, favorite, provider, removeId, preview, draft } = await setup();
  const models = app.services.get(IToolModelsService);
  const itemId = randomUUID();
  models.save('kimi', {
    expectedRevision: 0,
    draft: {
      items: [
        {
          id: itemId,
          source: { kind: 'favorite', favoriteId: favorite.id, connectionId: removeId },
          factOverrides: {},
          preferenceOverrides: {},
        },
      ],
      defaultItemId: itemId,
    },
  });
  const targetId = randomUUID();
  const equivalent = replacement(targetId, provider.id, { requestModelId: 'model-old' });
  const connections = [favorite.connections[0], equivalent];
  const result = await preview(connections);
  expect(result.affected).toEqual([]);
  expect(result.blockers).toEqual([]);
  const response = await app.patch(`/api/model-favorites/${favorite.id}`, {
    expectedRevision: favorite.revision,
    ...draft(connections),
    toolBindings: { kimi: { modelIds: [targetId] } },
  });
  expect(response.ok).toBe(true);
  expect(models.favoriteDraftItems(favorite.id)).toEqual([
    {
      harness: 'kimi',
      itemId,
      favoriteId: favorite.id,
      connectionId: targetId,
      profile: undefined,
    },
  ]);
  expect(models.get('kimi').draft.defaultItemId).toBe(itemId);
  expect(models.collectionModelProfiles('kimi').map((model) => model.model)).toEqual(['model-old']);
});

test('a removed tool-model channel adds no decision beside an ordinary linked profile', async () => {
  const { app, favorite, provider, removeId, link, preview } = await setup();
  await link('pi', 'daily', removeId);
  const models = app.services.get(IToolModelsService);
  const itemId = randomUUID();
  models.save('kimi', {
    expectedRevision: 0,
    draft: {
      items: [
        {
          id: itemId,
          source: { kind: 'favorite', favoriteId: favorite.id, connectionId: removeId },
          factOverrides: {},
          preferenceOverrides: {},
        },
      ],
      defaultItemId: itemId,
    },
  });
  const targetId = randomUUID();
  const result = await preview([favorite.connections[0], replacement(targetId, provider.id)]);
  expect(result.affected).toHaveLength(1);
  expect(result.affected[0]).toMatchObject({
    harness: 'pi',
    profile: 'daily',
    resolution: 'none',
  });
  expect(result.affected.some((row) => row.itemId === itemId)).toBe(false);
  expect(result.blockers).toEqual([
    expect.objectContaining({
      code: ERROR_CODES.favoriteConnectionInUse,
      harness: 'pi',
      profile: 'daily',
    }),
  ]);
});

test('an empty tool selection clears only template options and keeps a raw profile default', async () => {
  const { app, favorite, keepId, removeId, link, preview, draft } = await setup();
  await link('kimi', 'ordinary', keepId);
  const profiles = app.services.get(IProfileService);
  profiles.setFavoriteLink('kimi', 'ordinary', undefined);
  const models = app.services.get(IToolModelsService);
  const profileItemId = randomUUID();
  const favoriteItemId = randomUUID();
  models.save('kimi', {
    expectedRevision: 0,
    draft: {
      items: [
        {
          id: profileItemId,
          source: { kind: 'profile', name: 'ordinary' },
          factOverrides: {},
          preferenceOverrides: {},
        },
        {
          id: favoriteItemId,
          source: { kind: 'favorite', favoriteId: favorite.id, connectionId: removeId },
          factOverrides: {},
          preferenceOverrides: {},
        },
      ],
      defaultItemId: profileItemId,
    },
  });
  const connections = [favorite.connections[0]];
  const result = await preview(connections);
  expect(result.affected).toEqual([]);
  expect(result.blockers).toEqual([]);
  const response = await app.patch(`/api/model-favorites/${favorite.id}`, {
    expectedRevision: favorite.revision,
    ...draft(connections),
    toolBindings: { kimi: { modelIds: [] } },
  });
  expect(response.ok).toBe(true);
  expect(models.get('kimi').draft).toMatchObject({
    defaultItemId: profileItemId,
    items: [{ id: profileItemId, source: { kind: 'profile', name: 'ordinary' } }],
  });
  expect(models.favoriteDraftItems(favorite.id)).toEqual([]);
});

test('a failed binding update restores the whole synchronized draft before retry', async () => {
  const { app, favorite, provider, keepId, removeId, link, preview, draft } = await setup({
    extraAccount: true,
  });
  const secondRemoveId = favorite.connections[2]!.id;
  await link('kimi', 'col-a', removeId);
  await link('kimi', 'col-b', secondRemoveId);
  const profiles = app.services.get(IProfileService);
  for (const profile of ['col-a', 'col-b']) {
    profiles.setFavoriteLink('kimi', profile, {
      ...profiles.get('kimi', profile)!.modelFavorite!,
      collectionOverrides: { factOverrides: {}, preferenceOverrides: {} },
    });
  }
  const firstItem = randomUUID();
  const secondItem = randomUUID();
  const files = app.services.get(IFileService);
  const environment = app.services.get(IEnvironmentService);
  files.writeJson(environment.files.toolModels, {
    version: 1,
    collections: {
      kimi: {
        revision: 1,
        draft: {
          items: [
            { id: firstItem, connectionId: removeId },
            { id: secondItem, connectionId: secondRemoveId },
          ].map(({ id, connectionId }) => ({
            id,
            source: { kind: 'favorite', favoriteId: favorite.id, connectionId },
            factOverrides: {},
            preferenceOverrides: {},
          })),
          defaultItemId: firstItem,
        },
        applied: [
          { id: firstItem, profile: 'col-a' },
          { id: secondItem, profile: 'col-b' },
        ],
      },
    },
  });
  const firstTarget = randomUUID();
  const connections = [
    favorite.connections[0],
    replacement(firstTarget, provider.id, { label: 'new-a', requestModelId: 'model-new-a' }),
  ];
  const result = await preview(connections);
  expect(result.affected).toHaveLength(0);
  expect(result.blockers).toHaveLength(0);

  const paths = [
    environment.files.favorites,
    environment.files.profiles,
    environment.files.toolModels,
  ];
  const before = paths.map((path) => files.readOptional(path));
  const models = app.services.get(IToolModelsService);
  const writeJson = files.writeJson.bind(files);
  const failure = spyOn(files, 'writeJson').mockImplementation((path, value) => {
    if (path === environment.files.toolModels) {
      throw new Error('simulated collection draft failure');
    }
    writeJson(path, value);
  });
  const request = {
    expectedRevision: favorite.revision,
    ...draft(connections),
  };
  await expectResponseError(
    await app.patch(`/api/model-favorites/${favorite.id}`, request),
    ERROR_CODES.internalServerError,
    500,
  );
  failure.mockRestore();
  expect(paths.map((path) => files.readOptional(path))).toEqual(before);

  const retry = await app.patch(`/api/model-favorites/${favorite.id}`, request);
  expect(retry.ok).toBe(true);
  expect(profiles.get('kimi', 'col-a')!.modelFavorite!.connectionId).toBe(removeId);
  expect(profiles.get('kimi', 'col-b')!.modelFavorite!.connectionId).toBe(secondRemoveId);
  expect(models.favoriteDraftItems(favorite.id).map((item) => item.connectionId)).toEqual([
    keepId,
    firstTarget,
  ]);
  expect(models.collectionModelProfiles('kimi').map((model) => model.model)).toEqual([
    'model-keep',
    'model-new-a',
  ]);
});

test('the overwrite and follow-up previews redact all affected accounts and show the same diffs', async () => {
  const { app, favorite, removeId, link, preview, draft } = await setup({ extraAccount: true });
  const extraConnection = favorite.connections[2]!;
  await link('pi', 'secondary', extraConnection.id);
  await link('pi', 'daily', removeId, 'activate');
  const { provider: other } = await app.postJson<{ provider: { id: string } }>('/api/providers', {
    name: 'elsewhere',
    apiKey: 'second-account-secret',
    endpoints: [{ key: 'api', baseUrl: 'https://elsewhere.example' }],
  });
  const targetId = randomUUID();
  const connections = [favorite.connections[0], replacement(targetId, other.id)];
  const remaps = [
    { profile: 'daily', fromConnectionId: removeId },
    { profile: 'secondary', fromConnectionId: extraConnection.id },
  ].map((row) => ({
    ...row,
    harness: 'pi',
    resolution: 'chosen',
    connectionId: targetId,
    overwriteDiverged: false,
    ignorePreference: false,
  }));
  const files = app.services.get(IFileService);
  const environment = app.services.get(IEnvironmentService);
  const nativeModels = sandbox.home('.pi', 'agent', 'models.json');
  files.writeJson(nativeModels, {
    ...JSON.parse(files.readText(nativeModels)),
    // An additive native file can retain credentials from more than the active profile.
    preservedSample: 'first-account-secret',
    anotherSample: 'another-old-account-secret',
  });
  const result = await preview(connections, remaps);
  const serialized = JSON.stringify(result);
  expect(serialized.includes('first-account-secret')).toBe(false);
  expect(serialized.includes('second-account-secret')).toBe(false);
  expect(serialized.includes('another-old-account-secret')).toBe(false);

  const response = await app.patch(`/api/model-favorites/${favorite.id}`, {
    expectedRevision: favorite.revision,
    ...draft(connections),
    overwriteApprovalId: result.id,
    connectionRemaps: remaps,
  });
  expect(response.ok).toBe(true);
  const { data: saved } = (await response.json()) as { data: ModelFavorite };
  const paths = [nativeModels, environment.files.profiles, environment.files.favorites];
  const before = paths.map((path) => files.readText(path));
  const { data: plan } = await app.postJson<{ data: FavoritePlan }>('/api/model-favorite-plans', {
    favoriteId: saved.id,
    expectedRevision: saved.revision,
    items: [
      { harness: 'pi', profile: 'daily', connectionId: targetId, existing: true, mode: 'activate' },
    ],
  });
  const planJson = JSON.stringify(plan);
  expect(planJson.includes('first-account-secret')).toBe(false);
  expect(planJson.includes('second-account-secret')).toBe(false);
  expect(planJson.includes('another-old-account-secret')).toBe(false);
  const shown = result.items.find((item) => item.profile === 'daily')!;
  expect(plan.items[0]!.diff).toEqual(shown.diff);
  expect(JSON.stringify(plan.items[0]!.nativeFiles) === JSON.stringify(shown.nativeFiles)).toBe(
    true,
  );
  const models = plan.items[0]!.nativeFiles.find((file) => file.key === 'models');
  expect(models?.before?.includes('"anotherSample": "[redacted]"')).toBe(true);
  expect(paths.every((path, index) => files.readText(path) === before[index])).toBe(true);
});

test('partial failure keeps applied work and the rest stays resumable per profile', async () => {
  const { app, favorite, provider, removeId, link, preview, draft } = await setup();
  await link('pi', 'daily', removeId, 'activate');
  await link('pi', 'second', removeId);
  const targetId = randomUUID();
  const remaps = [
    {
      harness: 'pi',
      profile: 'daily',
      fromConnectionId: removeId,
      resolution: 'chosen',
      connectionId: targetId,
      overwriteDiverged: false,
      ignorePreference: false,
    },
    {
      harness: 'pi',
      profile: 'second',
      fromConnectionId: removeId,
      resolution: 'chosen',
      connectionId: targetId,
      overwriteDiverged: false,
      ignorePreference: false,
    },
  ];
  const connections = [favorite.connections[0], replacement(targetId, provider.id)];
  const result = await preview(connections, remaps);
  expect(result.items).toHaveLength(2);
  await app.patch(`/api/model-favorites/${favorite.id}`, {
    expectedRevision: favorite.revision,
    ...draft(connections),
    overwriteApprovalId: result.id,
    connectionRemaps: remaps,
  });
  const profiles = app.services.get(IProfileService);
  expect(profiles.get('pi', 'daily')!.modelFavorite!.connectionId).toBe(targetId);
  expect(profiles.get('pi', 'second')!.modelFavorite!.connectionId).toBe(targetId);
  const apply = app.services.get(IModelFavoriteApplyService);
  const item = (profile: string, mode: 'save' | 'activate') => ({
    harness: 'pi' as const,
    connectionId: targetId,
    profile,
    existing: true,
    mode,
    overwriteDiverged: false,
    ignorePreference: false,
  });
  const firstPlan = apply.plan(
    {
      favoriteId: favorite.id,
      expectedRevision: favorite.revision + 1,
      items: [item('daily', 'activate')],
    },
    app.cookie,
  );
  apply.apply(firstPlan.id, randomUUID(), app.cookie);
  const upsert = spyOn(profiles, 'upsert').mockImplementation(() => {
    throw new Error('simulated profile write failure');
  });
  const secondPlan = apply.plan(
    {
      favoriteId: favorite.id,
      expectedRevision: favorite.revision + 1,
      items: [item('second', 'save')],
    },
    app.cookie,
  );
  const operation = apply.apply(secondPlan.id, randomUUID(), app.cookie);
  upsert.mockRestore();
  expect(operation.items[0]!.status).toBe('failed');
  expect(profiles.get('pi', 'daily')!.model).toBe('model-new');
  expect(profiles.get('pi', 'second')!.model).toBe('model-old');
  const state = (profile: string) => apply.state(profiles.get('pi', profile)!);
  expect(state('daily').needsUpdate).toBe(false);
  expect(state('second').needsUpdate).toBe(true);
  // Resume: only the pending profile, and the completed one is not touched again.
  const resume = apply.plan(
    {
      favoriteId: favorite.id,
      expectedRevision: favorite.revision + 1,
      items: [item('second', 'save')],
    },
    app.cookie,
  );
  apply.apply(resume.id, randomUUID(), app.cookie);
  expect(profiles.get('pi', 'second')!.model).toBe('model-new');
  expect(state('second').needsUpdate).toBe(false);
  expect(profiles.get('pi', 'daily')!.model).toBe('model-new');
});
