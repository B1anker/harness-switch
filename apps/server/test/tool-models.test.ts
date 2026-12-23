import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import {
  ERROR_CODES,
  type ModelFavorite,
  type ProfilePublic,
  SCAN_NOTE_CODES,
  type ScanHarnessResult,
  type ToolModelsHarness,
  type ToolModelsPreview,
  type ToolModelsRequest,
  type ToolModelsState,
} from '@seaveyon/harness-switch-shared';
import { IActivationService } from '../src/services/activation';
import { IActivationStore } from '../src/services/activation-store';
import { IAdapterRegistry } from '../src/services/adapters';
import { parseTomlObject, parseYamlDocument } from '../src/services/adapters/serialize';
import { IDriftService } from '../src/services/drift';
import { IEnvironmentService } from '../src/services/environment';
import { IFavoriteBackupService } from '../src/services/favorite-backup';
import { IFileService } from '../src/services/files';
import { IJournalService } from '../src/services/journal';
import { IModelFavoriteService } from '../src/services/model-favorite';
import { IProfileService } from '../src/services/profiles';
import { IToolModelsService } from '../src/services/tool-models';
import { asSession, createSandbox, createTestApp, loginAgain, type Sandbox } from './support';
import { expectResponseError } from './support/http-error';

let sandbox: Sandbox;
beforeEach(() => {
  sandbox = createSandbox('hsw-tool-models');
});
afterEach(() => sandbox.dispose());

async function setup(harness: ToolModelsHarness) {
  const app = await createTestApp();
  const { provider } = await app.postJson<{ provider: { id: string } }>('/api/providers', {
    name: 'shared',
    apiKey: 'collection-test-secret',
    endpoints: [{ key: 'api', baseUrl: 'https://example.com/v1' }],
  });
  const favorites: ModelFavorite[] = [];
  for (const [index, contextWindow] of [128000, 262144].entries()) {
    favorites.push(
      (
        await app.postJson<{ data: ModelFavorite }>('/api/model-favorites', {
          name: `model-${index}`,
          defaults: {
            contextWindow,
            maxOutputTokens: 8000 + index,
            reasoningSupported: true,
            supportedReasoningEfforts: ['low', 'high'],
          },
          connections: [
            {
              id: randomUUID(),
              label: 'shared',
              providerId: provider.id,
              endpointKey: 'api',
              protocol: 'openai-chat',
              requestModelId: `request-${index}`,
            },
          ],
        })
      ).data,
    );
  }
  const request: ToolModelsRequest = {
    expectedRevision: 0,
    draft: {
      items: favorites.map((favorite) => ({
        id: randomUUID(),
        source: {
          kind: 'favorite',
          favoriteId: favorite.id,
          connectionId: favorite.connections[0]!.id,
        },
        factOverrides: {},
        preferenceOverrides: {},
      })),
      defaultItemId: null,
    },
  };
  const path = `/api/tool-models/${harness}`;
  const models = app.services.get(IToolModelsService);
  const files = app.services.get(IFileService);
  const adapter = app.services.get(IAdapterRegistry).get(harness);
  const current = () =>
    Object.fromEntries(
      adapter.targets().map((target) => [target.key, files.readOptional(target.path)]),
    );
  const plan = async (input = request) =>
    (await app.postJson<{ data: ToolModelsPreview }>(`${path}/preview`, input)).data;
  const apply = async (input = request) => {
    const preview = await plan(input);
    return (await app.postJson<{ data: ToolModelsState }>(`${path}/apply`, { planId: preview.id }))
      .data;
  };
  return { app, path, request, plan, apply, models, files, adapter, current, favorites };
}

for (const harness of ['kimi', 'dsh'] as const) {
  test(`${harness}: save is metadata-only; apply shares credentials, keeps independent facts and default`, async () => {
    const { app, path, request, plan, files, adapter, current } = await setup(harness);
    const saved = await app.request(path, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
    });
    expect(saved.status).toBe(200);
    expect(Object.values(current()).every((value) => value === undefined)).toBe(true);
    expect(app.services.get(IProfileService).list(harness)).toHaveLength(0);
    request.expectedRevision = 1;
    request.draft.defaultItemId = request.draft.items[1]!.id;
    request.draft.items[0]!.factOverrides.contextWindow = 99000;
    const preview = await plan();
    expect(JSON.stringify(preview)).not.toContain('collection-test-secret');
    const applied = await app.postJson<{ data: ToolModelsState }>(`${path}/apply`, {
      planId: preview.id,
    });
    expect(applied.data.applied).toHaveLength(2);
    expect(applied.data.nativeStatus).toBe('in-sync');
    expect(app.services.get(IActivationService).getActive(harness)?.model).toBe('request-1');
    const detected = adapter.detect!(current());
    expect(detected.map((item) => item.model).toSorted()).toEqual(['request-0', 'request-1']);
    expect(detected.find((item) => item.active)?.model).toBe('request-1');
    if (harness === 'kimi') {
      const config = parseTomlObject(current().config);
      expect(Object.keys(config.providers as object)).toHaveLength(1);
      expect(
        Object.values(config.models as Record<string, { max_context_size: number }>)
          .map((model) => model.max_context_size)
          .toSorted(),
      ).toEqual([99000, 262144].toSorted());
    } else {
      const doc = parseYamlDocument(current().settings);
      const providers = doc.toJSON()['llm-pi-ai'].providers;
      expect(Object.keys(providers)).toHaveLength(1);
      const models = Object.values(providers)[0] as {
        models: Array<{ id: string; contextWindow: number; maxTokens: number }>;
      };
      expect(models.models.find((item) => item.id === 'request-0')?.contextWindow).toBe(99000);
      expect(models.models.find((item) => item.id === 'request-1')?.maxTokens).toBe(8001);
    }
    const before = current();
    await app.postJson(`${path}/apply`, { planId: preview.id });
    expect(current()).toEqual(before);
    const activeItem = applied.data.applied[1]!.id;
    const other = applied.data.applied[0]!.id;
    const otherProfile = app.services
      .get(IToolModelsService)
      .collectionProfile(harness, { itemId: other })!;
    const revoked = adapter.revoke!(otherProfile, current());
    for (const target of adapter.targets()) {
      if (revoked[target.key]) {
        files.writeUserFile(target.path, revoked[target.key]!);
      }
    }
    expect(app.services.get(IDriftService).inspect(harness).status).not.toBe('in-sync');
    expect(app.services.get(IToolModelsService).get(harness).nativeStatus).toBe('drifted');
    const activeProfile = app.services
      .get(IToolModelsService)
      .collectionProfile(harness, { itemId: activeItem })!;
    app.services.get(IActivationService).activate(harness, activeProfile.name);
    expect(
      adapter.detect!(current())
        .map((item) => item.model)
        .toSorted(),
    ).toEqual(['request-0', 'request-1']);
  });

  test(`${harness}: removing one model retains sibling credential and keeps the default`, async () => {
    const { app, request, apply, current, adapter, path } = await setup(harness);
    request.draft.defaultItemId = request.draft.items[1]!.id;
    const state = await apply();
    const next = {
      expectedRevision: state.revision,
      draft: { items: [request.draft.items[1]!], defaultItemId: null },
    };
    await apply(next);
    const models = adapter.detect!(current());
    expect(models).toHaveLength(1);
    expect(models[0]!.model).toBe('request-1');
    expect(models[0]!.apiKey).toBe('collection-test-secret');
    expect(models[0]!.active).toBe(true);
    expect(app.services.get(IProfileService).list(harness)).toHaveLength(0);
    await expectResponseError(
      await app.post(`${path}/preview`, {
        expectedRevision: 2,
        draft: { items: [], defaultItemId: null },
      }),
      ERROR_CODES.toolModelsDefaultRequired,
    );
  });

  test(`${harness}: registration preserves external defaults and unrelated configuration`, async () => {
    const { request, apply, files, current, adapter } = await setup(harness);
    const original = adapter.render(
      {
        name: 'external',
        model: 'external-model',
        baseUrl: 'https://elsewhere.example',
        apiKey: 'external-secret',
        extras: {},
      },
      {},
    );
    for (const target of adapter.targets()) {
      files.writeUserFile(target.path, original[target.key]!);
    }
    await apply(request);
    const detected = adapter.detect!(current());
    expect(detected).toHaveLength(3);
    expect(detected.find((item) => item.active)?.model).toBe('external-model');
  });
}

test('generated profile names include the model and use readable collision suffixes', async () => {
  const { app, favorites, request, apply } = await setup('dsh');
  const favorite = favorites[0]!;
  const first = favorite.connections[0]!;
  const second = { ...first, id: randomUUID(), requestModelId: 'request-second' };
  await app.patch(`/api/model-favorites/${favorite.id}`, {
    expectedRevision: favorite.revision,
    connections: [first, second],
  });
  app.services.get(IProfileService).upsert(
    'dsh',
    {
      name: 'model-0 · shared · request-0',
      model: 'external-model',
      baseUrl: 'https://elsewhere.example',
      apiKey: 'external-secret',
    },
    true,
  );
  request.draft.items = [
    request.draft.items[0]!,
    {
      ...request.draft.items[0]!,
      id: randomUUID(),
      source: { kind: 'favorite', favoriteId: favorite.id, connectionId: second.id },
    },
  ];

  const state = await apply();

  expect(state.applied.map((entry) => entry.profile)).toEqual([
    'model-0 · shared · request-0 · 2',
    'model-0 · shared · request-second',
  ]);
  expect(state.applied.some((entry) => entry.profile.includes(entry.id.slice(0, 8)))).toBe(false);
});

test('previews are session-bound and reject changed native files', async () => {
  const { app, path, plan, files, adapter } = await setup('kimi');
  const preview = await plan();
  const second = asSession(app, await loginAgain(app));
  await expectResponseError(
    await second.post(`${path}/apply`, { planId: preview.id }),
    ERROR_CODES.favoritePlanExpired,
  );
  files.writeUserFile(adapter.targets()[0]!.path, 'default_model = "external"\n');
  await expectResponseError(
    await app.post(`${path}/apply`, { planId: preview.id }),
    ERROR_CODES.favoritePlanStale,
  );
});

test('transaction failure rolls back native files, profiles, active pointer and collection together', async () => {
  const { app, request, plan, path, files, current } = await setup('dsh');
  request.draft.defaultItemId = request.draft.items[0]!.id;
  const preview = await plan();
  const environment = app.services.get(IEnvironmentService);
  const write = files.writeJson.bind(files);
  const failing = spyOn(files, 'writeJson').mockImplementation((filePath, value) => {
    if (filePath === environment.files.toolModels) {
      throw new Error('injected collection write failure');
    }
    write(filePath, value);
  });
  try {
    expect((await app.post(`${path}/apply`, { planId: preview.id })).status).toBe(500);
  } finally {
    failing.mockRestore();
  }
  expect(Object.values(current()).every((value) => value === undefined)).toBe(true);
  expect(app.services.get(IProfileService).list('dsh')).toHaveLength(0);
  expect(app.services.get(IActivationService).getActive('dsh')).toBeNull();
  expect(files.readOptional(environment.files.toolModels)).toBeUndefined();
  expect(
    app.services
      .get(IJournalService)
      .list()
      .some((entry) => entry.state === 'rolled-back'),
  ).toBe(true);
});

test('unknown collection versions remain untouched and stale drafts cannot overwrite saves', async () => {
  const { app, models, request, files } = await setup('kimi');
  models.save('kimi', request);
  expect(() => models.save('kimi', request)).toThrow();
  const path = app.services.get(IEnvironmentService).files.toolModels;
  files.writeJson(path, { version: 100, collections: {} });
  const before = files.readOptional(path);
  expect(() => models.get('kimi')).toThrow();
  expect(files.readOptional(path)).toBe(before);
});

test('all credential file values are redacted, including unrelated reference names', async () => {
  const { plan, files, adapter } = await setup('dsh');
  files.writeUserFile(
    adapter.targets().find((target) => target.key === 'credentials')!.path,
    'version: 1\nrefs:\n  custom: unrelated-secret\n',
  );
  expect(JSON.stringify(await plan())).not.toContain('unrelated-secret');
});

test('legacy active profiles start as a singleton and adding models does not change their default', async () => {
  const { app, models, request, apply, adapter, current } = await setup('kimi');
  app.services.get(IProfileService).upsert(
    'kimi',
    {
      name: 'legacy',
      model: 'legacy-model',
      baseUrl: 'https://legacy.example',
      apiKey: 'legacy-key',
    },
    true,
  );
  app.services.get(IActivationService).activate('kimi', 'legacy');
  const initial = models.get('kimi');
  expect(initial.draft.items).toHaveLength(1);
  expect(initial.draft.items[0]!.source).toEqual({ kind: 'profile', name: 'legacy' });
  request.draft.items.unshift(initial.draft.items[0]!);
  await apply();
  expect(adapter.detect!(current()).find((item) => item.active)?.model).toBe('legacy-model');
  expect(app.services.get(IActivationService).getActive('kimi')?.name).toBe('legacy');
});

test('changing a template model removes its previous native slot without deleting siblings', async () => {
  const { app, favorites, request, apply, models, adapter, current } = await setup('dsh');
  request.draft.defaultItemId = request.draft.items[0]!.id;
  await apply();
  const favorite = favorites[0]!;
  await app.patch(`/api/model-favorites/${favorite.id}`, {
    expectedRevision: 1,
    connections: [{ ...favorite.connections[0], requestModelId: 'replacement-model' }],
  });
  request.expectedRevision = models.get('dsh').revision;
  await apply();
  expect(
    adapter.detect!(current())
      .map((item) => item.model)
      .toSorted(),
  ).toEqual(['replacement-model', 'request-1']);
  expect(adapter.detect!(current()).find((item) => item.active)?.model).toBe('replacement-model');
});

test('full backups restore the collection, its profiles and native model slots together', async () => {
  const { app, models, request, apply, adapter, current } = await setup('dsh');
  request.draft.defaultItemId = request.draft.items[1]!.id;
  await apply();
  const backups = app.services.get(IFavoriteBackupService);
  const checkpoint = backups.create();
  await apply({
    expectedRevision: 1,
    draft: { items: [request.draft.items[1]!], defaultItemId: null },
  });
  expect(adapter.detect!(current())).toHaveLength(1);
  backups.restore(checkpoint.id, backups.preview(checkpoint.id).fingerprint);
  expect(models.get('dsh').applied).toHaveLength(2);
  expect(models.get('dsh').nativeStatus).toBe('in-sync');
  expect(adapter.detect!(current())).toHaveLength(2);
});

test('duplicate native model routes and inconsistent per-tool reasoning settings are rejected before saving', async () => {
  const { app, favorites, path, request, models } = await setup('dsh');
  const duplicate = {
    ...request,
    draft: {
      ...request.draft,
      items: [request.draft.items[0]!, { ...request.draft.items[0]!, id: randomUUID() }],
    },
  };
  expect((await app.post(`${path}/preview`, duplicate)).status).toBe(400);
  request.draft.items[0]!.factOverrides = { reasoningSupported: false };
  expect((await app.post(`${path}/preview`, request)).status).toBe(400);
  expect(models.get('dsh').revision).toBe(0);
  expect(favorites[0]!.defaults.contextWindow).toBe(128000);
});

for (const harness of ['kimi', 'dsh'] as const) {
  test(`${harness}: legacy internal profiles are cleaned and active pointers migrate to binding ids`, async () => {
    const { app, request, apply, models, files } = await setup(harness);
    request.draft.defaultItemId = request.draft.items[0]!.id;
    const state = await apply();
    const itemId = request.draft.items[0]!.id;
    const virtual = models.collectionProfile(harness, { itemId })!;
    const profiles = app.services.get(IProfileService);
    profiles.upsert(
      harness,
      {
        name: virtual.name,
        baseUrl: virtual.baseUrl,
        model: virtual.model,
        extras: virtual.extras,
        providerId: virtual.providerId,
        providerEndpoint: virtual.providerEndpoint,
      },
      true,
    );
    profiles.setFavoriteLink(harness, virtual.name, virtual.modelFavorite);
    expect(profiles.get(harness, virtual.name)?.modelFavorite?.collectionOverrides).toBeDefined();

    await apply({ expectedRevision: state.revision, draft: request.draft });

    expect(profiles.get(harness, virtual.name)).toBeUndefined();
    const environment = app.services.get(IEnvironmentService);
    const serialized = files.readOptional(environment.files.toolModels)!;
    expect(serialized).not.toContain('collection-test-secret');
    const activeStore = JSON.parse(files.readOptional(environment.files.active)!);
    activeStore[harness].tool_model_id = itemId;
    delete activeStore[harness].tool_model_item_id;
    files.writeJson(environment.files.active, activeStore);

    expect(app.services.get(IActivationService).getActive(harness)).toMatchObject({
      toolModelId: virtual.toolModelId,
      toolModelItemId: itemId,
      name: virtual.name,
    });
    const migrated = JSON.parse(files.readOptional(environment.files.active)!);
    expect(migrated[harness].tool_model_id).toBe(virtual.toolModelId);
    expect(migrated[harness].tool_model_item_id).toBe(itemId);

    delete migrated[harness].tool_model_id;
    delete migrated[harness].tool_model_item_id;
    files.writeJson(environment.files.active, migrated);
    expect(app.services.get(IActivationService).getActive(harness)).toMatchObject({
      toolModelId: virtual.toolModelId,
      toolModelItemId: itemId,
      name: virtual.name,
    });
  });
}

test('template rename keeps stable activation and leaves every native model group untouched', async () => {
  const { app, favorites, request, apply, models, files, current, adapter } = await setup('dsh');
  request.draft.defaultItemId = request.draft.items[0]!.id;
  const state = await apply();
  expect(models.get('dsh').nativeStatus).toBe('in-sync');
  const itemId = request.draft.items[0]!.id;
  const before = current();
  const favorite = favorites[0]!;
  await app.patch(`/api/model-favorites/${favorite.id}`, {
    expectedRevision: favorite.revision,
    name: 'renamed-template',
  });

  const active = app.services.get(IActivationService).getActive('dsh')!;
  expect(active.toolModelId).toBe(favorite.id);
  expect(active.toolModelItemId).toBe(itemId);
  expect(active.name).toBe('renamed-template');
  expect(active.model).toBe('request-0');
  expect(models.collectionProfiles('dsh')).toHaveLength(2);
  expect(models.get('dsh').nativeStatus).toBe('in-sync');
  expect(models.get('dsh').revision).toBe(state.revision);
  expect(current()).toEqual(before);

  app.services.get(IActivationService).activate('dsh', active.name);
  expect(adapter.detect!(current())).toHaveLength(2);
  expect(app.services.get(IActivationService).getActive('dsh')).toMatchObject({
    toolModelId: favorite.id,
    toolModelItemId: itemId,
  });
  expect(app.services.get(IProfileService).list('dsh')).toHaveLength(0);
  const environment = app.services.get(IEnvironmentService);
  const storedActive = JSON.parse(files.readOptional(environment.files.active)!);
  expect(storedActive.dsh.tool_model_id).toBe(favorite.id);
  expect(storedActive.dsh.tool_model_item_id).toBe(itemId);
});

test('one template binding activates another model without changing configuration identity', async () => {
  const { app, favorites, request, apply, models, files, current, adapter } = await setup('dsh');
  const favorite = favorites[0]!;
  const first = favorite.connections[0]!;
  const second = { ...first, id: randomUUID(), requestModelId: 'request-second' };
  await app.patch(`/api/model-favorites/${favorite.id}`, {
    expectedRevision: favorite.revision,
    connections: [first, second],
  });
  const firstItem = request.draft.items[0]!;
  const secondItem = {
    ...firstItem,
    id: randomUUID(),
    source: { kind: 'favorite' as const, favoriteId: favorite.id, connectionId: second.id },
  };
  request.draft.items = [firstItem, secondItem];
  request.draft.defaultItemId = firstItem.id;
  await apply();

  const bindings = models.collectionProfiles('dsh');
  expect(bindings).toHaveLength(1);
  const binding = bindings[0]!;
  expect(binding).toMatchObject({
    name: 'model-0',
    toolModelId: favorite.id,
    toolModelItemId: firstItem.id,
  });
  expect(binding.toolModelOptions.map((option) => option.model)).toEqual([
    'request-0',
    'request-second',
  ]);
  expect(models.collectionModelProfiles('dsh')).toHaveLength(2);

  const path = `/api/harnesses/dsh/profiles/${encodeURIComponent(binding.name)}/activate`;
  const response = await app.post(`${path}?itemId=${secondItem.id}`, {});
  expect(response.ok).toBe(true);
  const activation = app.services.get(IActivationService);
  expect(activation.getActive('dsh')).toMatchObject({
    name: 'model-0',
    toolModelId: favorite.id,
    toolModelItemId: secondItem.id,
    model: 'request-second',
  });
  const environment = app.services.get(IEnvironmentService);
  const legacy = JSON.parse(files.readOptional(environment.files.active)!);
  legacy.dsh.tool_model_id = secondItem.id;
  delete legacy.dsh.tool_model_item_id;
  files.writeJson(environment.files.active, legacy);
  expect(activation.getActive('dsh')).toMatchObject({
    toolModelId: favorite.id,
    toolModelItemId: secondItem.id,
    model: 'request-second',
  });
  expect(activation.decryptActive('dsh')?.model).toBe('request-second');
  expect(models.collectionProfiles('dsh')[0]).toMatchObject({
    toolModelId: favorite.id,
    toolModelItemId: secondItem.id,
    model: 'request-second',
  });
  expect(adapter.detect!(current())).toHaveLength(2);
  expect(adapter.detect!(current()).find((item) => item.active)?.model).toBe('request-second');
  expect(activation.expectedWrites('dsh').map(({ key, content }) => ({ key, content }))).toEqual(
    adapter.targets().map((target) => ({ key: target.key, content: current()[target.key]! })),
  );
  const overview = await app.json<{ items: Array<{ id: string; profiles: unknown[] }> }>(
    '/api/harnesses',
  );
  expect(overview.items.find((item) => item.id === 'dsh')?.profiles).toHaveLength(1);
  expect((await app.post(`${path}?itemId=not-a-uuid`, {})).status).toBe(400);
});

test('ordinary profiles and template bindings can share a name without activation ambiguity', async () => {
  const { app, favorites, request, apply, models, adapter } = await setup('dsh');
  const itemId = request.draft.items[0]!.id;
  request.draft.defaultItemId = itemId;
  await apply();
  const profiles = app.services.get(IProfileService);
  profiles.upsert(
    'dsh',
    {
      name: 'model-0',
      model: 'external-model',
      baseUrl: 'https://elsewhere.example',
      apiKey: 'external-secret',
    },
    true,
  );

  expect(models.collectionProfiles('dsh').map((profile) => profile.name)).toEqual([
    'model-0',
    'model-1',
  ]);
  const overview = await app.json<{
    items: Array<{ id: string; profiles: Array<{ name: string; toolModelItemId?: string }> }>;
  }>('/api/harnesses');
  const listed = overview.items.find((item) => item.id === 'dsh')?.profiles;
  expect(listed).toHaveLength(3);
  expect(listed?.filter((profile) => profile.name === 'model-0')).toHaveLength(2);

  const activation = app.services.get(IActivationService);
  const activeModel = (targets: Array<{ key: string; content: string }>) =>
    adapter.detect!(Object.fromEntries(targets.map((target) => [target.key, target.content]))).find(
      (profile) => profile.active,
    )?.model;
  expect(activeModel(activation.preview('dsh', 'model-0'))).toBe('external-model');
  expect(activeModel(activation.preview('dsh', 'model-0', itemId))).toBe('request-0');

  activation.activate('dsh', 'model-0');
  expect(activation.getActive('dsh')).toMatchObject({
    name: 'model-0',
    model: 'external-model',
  });
  expect(activation.getActive('dsh')?.toolModelId).toBeUndefined();
  expect(activation.decryptActive('dsh')?.model).toBe('external-model');

  activation.activate('dsh', 'model-0', itemId);
  expect(activation.getActive('dsh')).toMatchObject({
    name: 'model-0',
    model: 'request-0',
    toolModelId: favorites[0]!.id,
    toolModelItemId: itemId,
  });
  expect(activation.decryptActive('dsh')?.model).toBe('request-0');
});

test('virtual template references report their own state and never modify a same-name profile', async () => {
  const { app, favorites, request, apply } = await setup('dsh');
  const itemId = request.draft.items[0]!.id;
  request.draft.defaultItemId = itemId;
  await apply();
  const profiles = app.services.get(IProfileService);
  profiles.upsert(
    'dsh',
    {
      name: 'model-0',
      model: 'external-model',
      baseUrl: 'https://elsewhere.example',
      apiKey: 'external-secret',
    },
    true,
  );
  const favorite = favorites[0]!;
  const favoriteService = app.services.get(IModelFavoriteService);
  expect(favoriteService.references(favorite.id)).toContainEqual(
    expect.objectContaining({
      name: 'model-0',
      itemId: favorite.id,
      modelItemId: itemId,
    }),
  );
  const updated = favoriteService.update(favorite.id, {
    expectedRevision: favorite.revision,
    connections: [{ ...favorite.connections[0]!, requestModelId: 'request-next' }],
  });

  const getProfile = spyOn(profiles, 'get');
  const { data } = await app.json<{
    data: Array<
      ModelFavorite & {
        references: Array<{ itemId?: string; modelItemId?: string; needsUpdate: boolean }>;
      }
    >;
  }>('/api/model-favorites');
  expect(getProfile).not.toHaveBeenCalledWith('dsh', 'model-0');
  expect(
    data
      .find((entry) => entry.id === favorite.id)
      ?.references.find((reference) => reference.itemId === favorite.id),
  ).toMatchObject({ modelItemId: itemId, needsUpdate: false });

  const before = profiles.get('dsh', 'model-0');
  favoriteService.ignoreUpdates(favorite.id, updated.revision);
  expect(profiles.get('dsh', 'model-0')).toEqual(before);
  expect(profiles.get('dsh', 'model-0')?.modelFavorite).toBeUndefined();
});

test('only colliding virtual template bindings receive a readable suffix', async () => {
  const { app, favorites, apply, models } = await setup('dsh');
  await apply();
  const second = favorites[1]!;
  await app.patch(`/api/model-favorites/${second.id}`, {
    expectedRevision: second.revision,
    name: favorites[0]!.name,
  });

  expect(models.collectionProfiles('dsh').map((profile) => profile.name)).toEqual([
    'model-0',
    'model-0 · 2',
  ]);
});

test('a stale raw profile entry does not block virtual models or the harness overview', async () => {
  const { app, request, apply, files } = await setup('dsh');
  request.draft.defaultItemId = request.draft.items[0]!.id;
  await apply();
  const environment = app.services.get(IEnvironmentService);
  const stored = JSON.parse(files.readOptional(environment.files.toolModels)!);
  const staleId = randomUUID();
  stored.collections.dsh.draft.items.push({
    id: staleId,
    source: { kind: 'profile', name: 'gpt' },
    factOverrides: {},
    preferenceOverrides: {},
  });
  stored.collections.dsh.applied.push({ id: staleId, profile: 'gpt' });
  files.writeJson(environment.files.toolModels, stored);

  const overview = await app.json<{ items: Array<{ id: string; profiles: unknown[] }> }>(
    '/api/harnesses',
  );
  expect(overview.items.find((item) => item.id === 'dsh')?.profiles).toHaveLength(2);
  expect(app.services.get(IToolModelsService).collectionItemId('dsh', 'gpt')).toBeUndefined();
});

test('pi: applies same-account models together and revokes by the last applied native keys', async () => {
  const { app, request, apply, models, files, adapter, current } = await setup('pi');
  request.draft.defaultItemId = request.draft.items[0]!.id;
  const authPath = adapter.targets().find((target) => target.key === 'auth')!.path;
  files.writeUserFile(authPath, '{"openai":{"type":"oauth"}}\n');
  const state = await apply();
  const native = JSON.parse(current().models!);
  const providers = Object.values(native.providers) as Array<{
    models: Array<{ id: string; contextWindow: number }>;
  }>;
  expect(providers).toHaveLength(1);
  expect(providers[0]!.models.map((model) => model.id)).toEqual(['request-0', 'request-1']);
  expect(providers[0]!.models[0]!.contextWindow).toBe(128000);
  expect(JSON.parse(current().settings!)).toMatchObject({
    defaultProvider: Object.keys(native.providers)[0],
    defaultModel: 'request-0',
  });
  expect(state).toMatchObject({
    appliedDefaultItemId: request.draft.items[0]!.id,
    currentDefault: { kind: 'collection', itemId: request.draft.items[0]!.id },
    nativeStatus: 'in-sync',
  });
  expect(files.readOptional(authPath)).toBe('{"openai":{"type":"oauth"}}\n');

  await expectResponseError(
    await app.post('/api/tool-models/pi/preview', {
      expectedRevision: state.revision,
      draft: { items: [request.draft.items[1]!], defaultItemId: null },
    }),
    ERROR_CODES.toolModelsDefaultRequired,
  );
  const cleared = await apply({
    expectedRevision: state.revision,
    draft: { items: [], defaultItemId: null },
  });
  expect(cleared.applied).toEqual([]);
  expect(cleared.currentDefault).toEqual({ kind: 'none' });
  expect(JSON.parse(current().models!).providers).toEqual({});
  expect(JSON.parse(current().settings!)).toEqual({});
  expect(app.services.get(IActivationService).getActive('pi')).toBeNull();
  expect(files.readOptional(authPath)).toBe('{"openai":{"type":"oauth"}}\n');
  expect(models.get('pi').nativeStatus).toBe('unknown');
});

test('pi: identical model ids on different accounts stay in independent providers', async () => {
  const { app, request, apply, current } = await setup('pi');
  const { provider: otherProvider } = await app.postJson<{ provider: { id: string } }>(
    '/api/providers',
    {
      name: 'other-account',
      apiKey: 'other-secret',
      endpoints: [{ key: 'api', baseUrl: 'https://example.com/v1' }],
    },
  );
  const favorite = (
    await app.postJson<{ data: ModelFavorite }>('/api/model-favorites', {
      name: 'same-model-other-account',
      connections: [
        {
          id: randomUUID(),
          label: 'other',
          providerId: otherProvider.id,
          endpointKey: 'api',
          protocol: 'openai-chat',
          requestModelId: 'request-0',
        },
      ],
    })
  ).data;
  request.draft.items.push({
    id: randomUUID(),
    source: {
      kind: 'favorite',
      favoriteId: favorite.id,
      connectionId: favorite.connections[0]!.id,
    },
    factOverrides: {},
    preferenceOverrides: {},
  });
  request.draft.defaultItemId = request.draft.items[0]!.id;
  await apply(request);
  const providers = Object.values(JSON.parse(current().models!).providers) as Array<{
    apiKey: string;
    models: Array<{ id: string }>;
  }>;
  expect(providers).toHaveLength(2);
  expect(providers.map((provider) => provider.apiKey).toSorted()).toEqual([
    'collection-test-secret',
    'other-secret',
  ]);
  expect(providers.flatMap((provider) => provider.models.map((model) => model.id))).toContain(
    'request-0',
  );
});

test('pi: saving a draft does not affect activation and manual siblings survive collection cleanup', async () => {
  const { app, request, apply, models, files, adapter, current } = await setup('pi');
  request.draft.defaultItemId = request.draft.items[0]!.id;
  const state = await apply();
  const nativePath = adapter.targets().find((target) => target.key === 'models')!.path;
  const native = JSON.parse(current().models!);
  const managedId = Object.keys(native.providers)[0]!;
  native.providers[managedId].models.push({ id: 'manual-sibling', name: 'manual-sibling' });
  native.providers.unmanaged = {
    baseUrl: 'https://unmanaged.example',
    apiKey: 'unmanaged-secret',
    models: [{ id: 'external-model' }],
    custom: { retained: true },
  };
  native.unrelatedRoot = { retained: true };
  files.writeUserFile(nativePath, JSON.stringify(native));

  const saved = await app.json<{ data: ToolModelsState }>('/api/tool-models/pi', {
    method: 'PUT',
    body: JSON.stringify({
      expectedRevision: state.revision,
      draft: { items: [request.draft.items[1]!], defaultItemId: request.draft.items[1]!.id },
    }),
  });
  expect(saved.data.draft.items).toHaveLength(1);
  expect(models.collectionNativeProfiles('pi')).toHaveLength(2);

  await apply({
    expectedRevision: saved.data.revision,
    draft: { items: [], defaultItemId: null },
  });
  const cleaned = JSON.parse(current().models!);
  expect(cleaned.providers[managedId].models).toEqual([
    { id: 'manual-sibling', name: 'manual-sibling' },
  ]);
  expect(cleaned.providers.unmanaged.custom).toEqual({ retained: true });
  expect(cleaned.unrelatedRoot).toEqual({ retained: true });
  expect(JSON.parse(current().settings!)).toEqual({});
});

test('pi: activation, drift repair and isolated runs use applied items rather than a saved draft', async () => {
  const { app, request, apply, models, files, adapter, current } = await setup('pi');
  request.draft.defaultItemId = request.draft.items[0]!.id;
  const state = await apply();
  const first = request.draft.items[0]!;
  const second = request.draft.items[1]!;
  await app.json('/api/tool-models/pi', {
    method: 'PUT',
    body: JSON.stringify({
      expectedRevision: state.revision,
      draft: { items: [first], defaultItemId: first.id },
    }),
  });
  const binding = models.collectionProfile('pi', { itemId: second.id })!;
  app.services.get(IActivationService).activate('pi', binding.name, second.id);
  expect(models.get('pi').appliedDefaultItemId).toBe(second.id);
  expect(models.get('pi').draft.items).toEqual([first]);
  expect(
    adapter.detect!(current())
      .map((entry) => entry.model)
      .toSorted(),
  ).toEqual(['request-0', 'request-1']);
  expect(adapter.detect!(current()).find((entry) => entry.active)?.model).toBe('request-1');
  expect(app.services.get(IDriftService).inspect('pi').status).toBe('in-sync');

  const liveBefore = current();
  const run = await app.postJson<{
    files: Array<{ relativePath: string; content: string }>;
    env: Record<string, string>;
  }>(`/api/harnesses/pi/profiles/${encodeURIComponent(binding.name)}/run`, {
    itemId: second.id,
  });
  const runModels = JSON.parse(
    run.files.find((file) => file.relativePath === 'models.json')!.content,
  );
  const runSettings = JSON.parse(
    run.files.find((file) => file.relativePath === 'settings.json')!.content,
  );
  expect(
    Object.values(runModels.providers).flatMap((provider) =>
      (provider as { models: Array<{ id: string }> }).models.map((model) => model.id),
    ),
  ).toEqual(['request-0', 'request-1']);
  expect(runSettings.defaultModel).toBe('request-1');
  expect(run.env.PI_CODING_AGENT_DIR).toBeDefined();
  expect(current()).toEqual(liveBefore);

  const nativePath = adapter.targets().find((target) => target.key === 'models')!.path;
  const truncated = JSON.parse(current().models!);
  (Object.values(truncated.providers)[0] as { models: unknown[] }).models = [];
  files.writeUserFile(nativePath, JSON.stringify(truncated));
  expect(models.get('pi').nativeStatus).toBe('drifted');
  expect(app.services.get(IDriftService).inspect('pi').status).not.toBe('in-sync');
  await app.postJson('/api/drift/pi/reapply', {});
  expect(adapter.detect!(current())).toHaveLength(2);
  expect(models.get('pi').nativeStatus).toBe('in-sync');
});

test('pi: transaction failure rolls back native files and collection metadata', async () => {
  const { app, request, plan, path, files, current } = await setup('pi');
  request.draft.defaultItemId = request.draft.items[0]!.id;
  const preview = await plan();
  const environment = app.services.get(IEnvironmentService);
  const write = files.writeJson.bind(files);
  const failing = spyOn(files, 'writeJson').mockImplementation((filePath, value) => {
    if (filePath === environment.files.toolModels) {
      throw new Error('injected Pi collection failure');
    }
    write(filePath, value);
  });
  try {
    expect((await app.post(`${path}/apply`, { planId: preview.id })).status).toBe(500);
  } finally {
    failing.mockRestore();
  }
  expect(Object.values(current()).every((value) => value === undefined)).toBe(true);
  expect(app.services.get(IActivationService).getActive('pi')).toBeNull();
  expect(files.readOptional(environment.files.toolModels)).toBeUndefined();
});

test('pi: full backups restore the collection, its default and the native models together', async () => {
  const { app, request, apply, models, adapter, current } = await setup('pi');
  const second = request.draft.items[1]!;
  request.draft.defaultItemId = second.id;
  await apply();
  const backups = app.services.get(IFavoriteBackupService);
  const checkpoint = backups.create();
  await apply({ expectedRevision: 1, draft: { items: [], defaultItemId: null } });
  expect(adapter.detect!(current())).toHaveLength(0);
  backups.restore(checkpoint.id, backups.preview(checkpoint.id).fingerprint);
  expect(models.get('pi').applied).toHaveLength(2);
  expect(models.get('pi').appliedDefaultItemId).toBe(second.id);
  expect(models.get('pi').nativeStatus).toBe('in-sync');
  expect(adapter.detect!(current())).toHaveLength(2);
});

test('pi: the official login and an ordinary profile coexist with an applied collection', async () => {
  const { app, request, apply, models, files, adapter, current } = await setup('pi');
  const first = request.draft.items[0]!;
  request.draft.defaultItemId = first.id;
  const authPath = adapter.targets().find((target) => target.key === 'auth')!.path;
  files.writeUserFile(authPath, '{"openai":{"type":"oauth"}}\n');
  await apply();
  const activation = app.services.get(IActivationService);

  await app.postJson('/api/harnesses/pi/official/activate', {});
  expect(activation.getActive('pi')).toMatchObject({ official: true });
  expect(Object.keys(JSON.parse(current().models!).providers)).toHaveLength(1);
  expect(JSON.parse(current().settings!)).toEqual({});
  expect(files.readOptional(authPath)).toBe('{"openai":{"type":"oauth"}}\n');
  expect(models.get('pi').currentDefault).toEqual({ kind: 'none' });
  expect(models.get('pi').nativeStatus).toBe('in-sync');

  app.services.get(IProfileService).upsert(
    'pi',
    {
      name: 'beside-collection',
      model: 'ordinary-model',
      baseUrl: 'https://ordinary.example/v1',
      apiKey: 'ordinary-placeholder',
    },
    true,
  );
  activation.activate('pi', 'beside-collection');
  expect(Object.keys(JSON.parse(current().models!).providers)).toHaveLength(2);
  expect(JSON.parse(current().settings!)).toMatchObject({
    defaultProvider: 'beside-collection',
    defaultModel: 'ordinary-model',
  });

  const binding = models.collectionProfile('pi', { itemId: first.id })!;
  activation.activate('pi', binding.name, first.id);
  expect(Object.keys(JSON.parse(current().models!).providers)).toHaveLength(2);
  expect(adapter.detect!(current()).find((entry) => entry.active)?.model).toBe('request-0');
  expect(models.get('pi').appliedDefaultItemId).toBe(first.id);
  expect(models.get('pi').currentDefault).toEqual({
    kind: 'collection',
    itemId: first.id,
    providerId: expect.stringMatching(/^hsw-pi-mc-/),
    modelId: 'request-0',
  });
});

test('pi: scan treats applied collection models as managed and offers none for import', async () => {
  const { app, request, apply } = await setup('pi');
  request.draft.defaultItemId = request.draft.items[0]!.id;
  await apply();
  const scan = await app.json<{ items: ScanHarnessResult[] }>('/api/scan');
  const pi = scan.items.find((entry) => entry.harness === 'pi')!;
  expect(pi.candidates).toEqual([]);
  expect(pi.noteCode).toBe(SCAN_NOTE_CODES.allManaged);
  expect(JSON.stringify(scan)).not.toContain('collection-test-secret');
});

test('pi: standalone collection items keep item identity, forbid adopt and clear only collection active state', async () => {
  const { app, request, apply, files, adapter, current } = await setup('pi');
  app.services.get(IProfileService).upsert(
    'pi',
    {
      name: 'standalone',
      model: 'raw-model',
      baseUrl: 'https://raw.example/v1',
      apiKey: 'raw-secret',
    },
    true,
  );
  const item = {
    id: randomUUID(),
    source: { kind: 'profile' as const, name: 'standalone' },
    factOverrides: {},
    preferenceOverrides: {},
  };
  const state = await apply({
    expectedRevision: 0,
    draft: { items: [item], defaultItemId: item.id },
  });
  expect(app.services.get(IActivationService).getActive('pi')).toMatchObject({
    name: 'standalone',
    model: 'raw-model',
    toolModelItemId: item.id,
  });
  const run = await app.postJson<{
    files: Array<{ relativePath: string; content: string }>;
  }>('/api/harnesses/pi/profiles/standalone/run', { itemId: item.id });
  const runModels = JSON.parse(
    run.files.find((file) => file.relativePath === 'models.json')!.content,
  );
  const runProviderId = Object.keys(runModels.providers).find((id) => id.startsWith('hsw-pi-mc-'));
  expect(runProviderId).toBeDefined();
  expect(
    JSON.parse(run.files.find((file) => file.relativePath === 'settings.json')!.content),
  ).toMatchObject({ defaultProvider: runProviderId, defaultModel: 'raw-model' });
  await expectResponseError(
    await app.post('/api/drift/pi/adopt', {}),
    ERROR_CODES.toolModelsConflict,
  );

  const settingsPath = adapter.targets().find((target) => target.key === 'settings')!.path;
  files.writeUserFile(
    settingsPath,
    JSON.stringify({ defaultProvider: 'external', defaultModel: 'external-model' }),
  );
  const cleared = await apply({
    expectedRevision: state.revision,
    draft: { items: [], defaultItemId: null },
  });
  expect(cleared.currentDefault).toEqual({
    kind: 'external',
    providerId: 'external',
    modelId: 'external-model',
  });
  expect(JSON.parse(current().settings!)).toEqual({
    defaultProvider: 'external',
    defaultModel: 'external-model',
  });
  expect(app.services.get(IActivationService).getActive('pi')).toBeNull();
  expect(request.draft.items).toHaveLength(2);
});

test('pi: activation, drift and runs keep applied snapshots after template edits and source loss', async () => {
  const { app, favorites, request, apply, models, files, adapter, current } = await setup('pi');
  const first = request.draft.items[0]!;
  const second = request.draft.items[1]!;
  request.draft.defaultItemId = first.id;
  await apply();
  const favorite = favorites[0]!;
  await app.patch(`/api/model-favorites/${favorite.id}`, {
    expectedRevision: favorite.revision,
    connections: [{ ...favorite.connections[0]!, requestModelId: 'renamed-model' }],
  });

  const binding = models.collectionProfile('pi', { itemId: first.id })!;
  expect(binding.model).toBe('request-0');
  const activation = app.services.get(IActivationService);
  activation.activate('pi', binding.name, first.id);
  expect(adapter.detect!(current()).find((entry) => entry.active)?.model).toBe('request-0');
  expect(
    adapter.detect!(current())
      .map((entry) => entry.model)
      .toSorted(),
  ).toEqual(['request-0', 'request-1']);

  const run = await app.postJson<{
    files: Array<{ relativePath: string; content: string }>;
  }>(`/api/harnesses/pi/profiles/${encodeURIComponent(binding.name)}/run`, { itemId: first.id });
  const runModels = JSON.parse(
    run.files.find((file) => file.relativePath === 'models.json')!.content,
  );
  expect(
    Object.values(runModels.providers).flatMap((provider) =>
      (provider as { models: Array<{ id: string }> }).models.map((model) => model.id),
    ),
  ).toEqual(['request-0', 'request-1']);
  expect(
    JSON.parse(run.files.find((file) => file.relativePath === 'settings.json')!.content)
      .defaultModel,
  ).toBe('request-0');

  const nativePath = adapter.targets().find((target) => target.key === 'models')!.path;
  const truncated = JSON.parse(current().models!);
  (Object.values(truncated.providers)[0] as { models: unknown[] }).models = [];
  files.writeUserFile(nativePath, JSON.stringify(truncated));
  await app.postJson('/api/drift/pi/reapply', {});
  expect(
    adapter.detect!(current())
      .map((entry) => entry.model)
      .toSorted(),
  ).toEqual(['request-0', 'request-1']);

  const environment = app.services.get(IEnvironmentService);
  const favoriteStore = JSON.parse(files.readOptional(environment.files.favorites)!);
  favoriteStore.favorites = favoriteStore.favorites.filter(
    (entry: { id: string }) => entry.id !== favorite.id,
  );
  files.writeJson(environment.files.favorites, favoriteStore);
  const next = await apply({
    expectedRevision: models.get('pi').revision,
    draft: { items: [second], defaultItemId: second.id },
  });
  expect(next.applied).toHaveLength(1);
  expect(adapter.detect!(current()).map((entry) => entry.model)).toEqual(['request-1']);
});

test('pi: target directory changes stale plans and block ordinary activation without writes', async () => {
  const { app, request, plan, apply, path, files, adapter, current } = await setup('pi');
  request.draft.defaultItemId = request.draft.items[0]!.id;
  await apply();
  request.expectedRevision = 1;
  const preview = await plan();
  const environment = app.services.get(IEnvironmentService);
  const before = {
    native: current(),
    active: files.readOptional(environment.files.active),
    store: files.readOptional(environment.files.toolModels),
  };
  const directoryA = environment.harnessHomes.piAgent;
  const directoryB = sandbox.home('pi-scope-b');
  sandbox.setEnv('PI_CODING_AGENT_DIR', directoryB);
  for (const target of adapter.targets()) {
    const content = before.native[target.key];
    if (content !== undefined) {
      files.writeUserFile(target.path, content);
    }
  }
  const identicalB = current();
  await expectResponseError(
    await app.post(`${path}/apply`, { planId: preview.id }),
    ERROR_CODES.favoritePlanStale,
  );
  expect(current()).toEqual(identicalB);

  const managedId = Object.keys(JSON.parse(identicalB.models!).providers)[0]!;
  const independent = JSON.parse(identicalB.models!);
  independent.providers[managedId].baseUrl = 'https://independent.example/v1';
  files.writeUserFile(adapter.targets()[0]!.path, JSON.stringify(independent));
  const independentB = current();
  app.services.get(IProfileService).upsert(
    'pi',
    {
      name: 'ordinary-scope-check',
      model: 'ordinary-model',
      baseUrl: 'https://ordinary.example/v1',
      apiKey: 'ordinary-placeholder',
    },
    true,
  );
  await expectResponseError(
    await app.post('/api/harnesses/pi/profiles/ordinary-scope-check/activate', {}),
    ERROR_CODES.toolModelsConflict,
  );
  expect(current()).toEqual(independentB);
  expect(files.readOptional(environment.files.active)).toBe(before.active);
  expect(files.readOptional(environment.files.toolModels)).toBe(before.store);
  expect(environment.harnessHomes.piAgent).not.toBe(directoryA);
});

test('pi: ordinary whole-file overrides cannot replace an applied collection', async () => {
  const { app, request, apply, files, current } = await setup('pi');
  request.draft.defaultItemId = request.draft.items[0]!.id;
  await apply();
  const environment = app.services.get(IEnvironmentService);
  const before = {
    native: current(),
    active: files.readOptional(environment.files.active),
    store: files.readOptional(environment.files.toolModels),
  };
  app.services.get(IProfileService).upsert(
    'pi',
    {
      name: 'raw-override',
      model: 'raw-model',
      baseUrl: 'https://raw.example/v1',
      apiKey: 'raw-placeholder',
      overrides: { models: '{"providers":{}}' },
    },
    true,
  );
  await expectResponseError(
    await app.post('/api/harnesses/pi/profiles/raw-override/activate', {}),
    ERROR_CODES.toolModelsConflict,
  );
  expect(current()).toEqual(before.native);
  expect(files.readOptional(environment.files.active)).toBe(before.active);
  expect(files.readOptional(environment.files.toolModels)).toBe(before.store);
});

test('pi: adding an override to an active ordinary profile is atomic', async () => {
  const { app, request, apply, files, current } = await setup('pi');
  request.draft.defaultItemId = request.draft.items[0]!.id;
  await apply();
  const profiles = app.services.get(IProfileService);
  profiles.upsert(
    'pi',
    {
      name: 'active-ordinary',
      model: 'ordinary-model',
      baseUrl: 'https://ordinary.example/v1',
      apiKey: 'ordinary-placeholder',
    },
    true,
  );
  app.services.get(IActivationService).activate('pi', 'active-ordinary');
  const environment = app.services.get(IEnvironmentService);
  const before = {
    native: current(),
    active: files.readOptional(environment.files.active),
    store: files.readOptional(environment.files.toolModels),
    profile: files.readOptional(environment.files.profiles),
  };
  await expectResponseError(
    await app.patch('/api/harnesses/pi/profiles/active-ordinary', {
      overrides: { settings: '{"defaultProvider":"other"}' },
    }),
    ERROR_CODES.toolModelsConflict,
  );
  expect(current()).toEqual(before.native);
  expect(files.readOptional(environment.files.active)).toBe(before.active);
  expect(files.readOptional(environment.files.toolModels)).toBe(before.store);
  expect(files.readOptional(environment.files.profiles)).toBe(before.profile);
});

const PI_SECRETS = [
  'collection-test-secret',
  'native-placeholder',
  'header-placeholder',
  'url-placeholder',
  'url-password',
];

test('pi: collection APIs and target inspections redact every credential while runs keep execution material', async () => {
  const { app, request, apply, models, files, adapter, current } = await setup('pi');
  const first = request.draft.items[0]!;
  request.draft.defaultItemId = first.id;
  const applied = await apply();
  const nativePath = adapter.targets().find((target) => target.key === 'models')!.path;
  const native = JSON.parse(current().models!);
  native.providers.unmanaged = {
    baseUrl: 'https://url-user:url-password@unmanaged.example/v1?api_key=url-placeholder',
    apiKey: 'native-placeholder',
    headers: { 'X-Custom-Auth': 'header-placeholder', 'X-Client': 'desktop' },
    models: [{ id: 'external-model' }],
  };
  files.writeUserFile(nativePath, JSON.stringify(native));

  // A changed draft renders a real diff, so the unmanaged provider travels through the preview.
  const preview = await app.postJson<{ data: ToolModelsPreview }>('/api/tool-models/pi/preview', {
    expectedRevision: applied.revision,
    draft: { items: [first], defaultItemId: first.id },
  });
  expect(preview.data.files.map((file) => file.key)).toEqual(['models']);
  const responses = [
    JSON.stringify(await app.json('/api/tool-models/pi')),
    JSON.stringify(preview),
    JSON.stringify(await app.json('/api/harnesses/pi/targets')),
  ];
  for (const response of responses) {
    for (const secret of PI_SECRETS) {
      expect(response).not.toContain(secret);
    }
  }
  // Custom headers are treated as credentials whatever their name, in the diff as well.
  expect(preview.data.files[0]!.after).toContain('"X-Custom-Auth": "[redacted]"');

  const binding = models.collectionProfile('pi', { itemId: first.id })!;
  const run = await app.postJson<{
    files: Array<{ relativePath: string; content: string }>;
  }>(`/api/harnesses/pi/profiles/${encodeURIComponent(binding.name)}/run`, { itemId: first.id });
  const runModels = JSON.parse(
    run.files.find((file) => file.relativePath === 'models.json')!.content,
  );
  const managedId = Object.keys(JSON.parse(current().models!).providers)[0]!;
  expect(runModels.providers[managedId].apiKey).toBe('collection-test-secret');

  // A file Pi itself cannot parse is reported by status and code, never by its raw text.
  files.writeUserFile(nativePath, '{"broken":"invalid-native-placeholder"');
  const broken = await app.json<{ data: ToolModelsState }>('/api/tool-models/pi');
  expect(broken.data.nativeStatus).toBe('invalid');
  const refused = await app.post('/api/tool-models/pi/preview', {
    expectedRevision: broken.data.revision,
    draft: broken.data.draft,
  });
  const refusedBody = await refused.clone().text();
  await expectResponseError(refused, ERROR_CODES.nativeConfigInvalid, 400);
  for (const response of [JSON.stringify(broken), refusedBody]) {
    expect(response).not.toContain('invalid-native-placeholder');
    for (const secret of PI_SECRETS) {
      expect(response).not.toContain(secret);
    }
  }
});

test('pi: vault credentials are literal, auth shadowing and shared credential changes conflict', async () => {
  const { app, favorites, request, apply, files, adapter, current } = await setup('pi');
  const providerId = favorites[0]!.connections[0]!.providerId;
  await app.patch(`/api/providers/${providerId}`, { apiKey: '!$HSW_PI_TEST' });
  request.draft.defaultItemId = request.draft.items[0]!.id;
  await apply();
  request.expectedRevision = 1;
  const nativePath = adapter.targets().find((target) => target.key === 'models')!.path;
  const managedId = Object.keys(JSON.parse(current().models!).providers)[0]!;
  expect(JSON.parse(current().models!).providers[managedId].apiKey).toBe('$!$$HSW_PI_TEST');

  const authPath = adapter.targets().find((target) => target.key === 'auth')!.path;
  files.writeUserFile(
    authPath,
    JSON.stringify({ [managedId]: { type: 'api_key', key: 'auth-placeholder' } }),
  );
  const beforeAuthConflict = current();
  await expectResponseError(
    await app.post('/api/tool-models/pi/preview', request),
    ERROR_CODES.toolModelsConflict,
  );
  expect(current()).toEqual(beforeAuthConflict);

  files.writeUserFile(authPath, '{}');
  const withManual = JSON.parse(current().models!);
  withManual.providers[managedId].models.push({ id: 'manual-sibling' });
  files.writeUserFile(nativePath, JSON.stringify(withManual));
  await app.patch(`/api/providers/${providerId}`, { apiKey: 'rotated-placeholder' });
  const beforeRotationConflict = current();
  await expectResponseError(
    await app.post('/api/tool-models/pi/preview', request),
    ERROR_CODES.toolModelsConflict,
  );
  expect(current()).toEqual(beforeRotationConflict);
});

test('pi: inline native credential expressions keep their explicit semantics', async () => {
  const { app, apply, current } = await setup('pi');
  app.services.get(IProfileService).upsert(
    'pi',
    {
      name: 'expression-profile',
      model: 'expression-model',
      baseUrl: 'https://expression.example/v1',
      apiKey: '$HSW_PI_TEST',
    },
    true,
  );
  const item = {
    id: randomUUID(),
    source: { kind: 'profile' as const, name: 'expression-profile' },
    factOverrides: {},
    preferenceOverrides: {},
  };
  await apply({ expectedRevision: 0, draft: { items: [item], defaultItemId: item.id } });
  const provider = Object.values(JSON.parse(current().models!).providers)[0] as { apiKey: string };
  expect(provider.apiKey).toBe('$HSW_PI_TEST');
});

test('pi: non-empty collections require an explicit valid default before saving or previewing', async () => {
  const { app, request, path, files } = await setup('pi');
  const environment = app.services.get(IEnvironmentService);
  const before = files.readOptional(environment.files.toolModels);
  await expectResponseError(
    await app.post(`${path}/preview`, request),
    ERROR_CODES.toolModelsDefaultRequired,
  );
  await expectResponseError(
    await app.request(path, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
    }),
    ERROR_CODES.toolModelsDefaultRequired,
  );
  expect(files.readOptional(environment.files.toolModels)).toBe(before);
});

test('pi: explicit reapply updates a native key without reviving manually removed template items', async () => {
  const { app, favorites, request, apply, models, adapter, current } = await setup('pi');
  const favorite = favorites[0]!;
  const firstConnection = favorite.connections[0]!;
  const extraConnection = {
    ...firstConnection,
    id: randomUUID(),
    requestModelId: 'removed-model',
  };
  await app.patch(`/api/model-favorites/${favorite.id}`, {
    expectedRevision: favorite.revision,
    connections: [firstConnection, extraConnection],
  });
  const first = request.draft.items[0]!;
  const removed = {
    ...first,
    id: randomUUID(),
    source: {
      kind: 'favorite' as const,
      favoriteId: favorite.id,
      connectionId: extraConnection.id,
    },
  };
  request.draft.items.push(removed);
  request.draft.defaultItemId = first.id;
  const applied = await apply();
  await apply({
    expectedRevision: applied.revision,
    draft: { items: [first, request.draft.items[1]!], defaultItemId: first.id },
  });
  expect(adapter.detect!(current()).map((entry) => entry.model)).not.toContain('removed-model');

  const updatedFavorite = models.collectionProfile('pi', { itemId: first.id })!.modelFavorite;
  const template = app.services
    .get(IModelFavoriteService)
    .list()
    .find((entry) => entry.id === favorite.id)!;
  await app.patch(`/api/model-favorites/${favorite.id}`, {
    expectedRevision: template.revision,
    connections: [{ ...firstConnection, requestModelId: 'renamed-model' }],
  });
  expect(updatedFavorite.favoriteId).toBe(favorite.id);
  expect(models.get('pi').draft.items.some((item) => item.id === removed.id)).toBe(false);
  expect(adapter.detect!(current()).map((entry) => entry.model)).toContain('request-0');

  await apply({
    expectedRevision: models.get('pi').revision,
    draft: models.get('pi').draft,
  });
  expect(
    adapter.detect!(current())
      .map((entry) => entry.model)
      .toSorted(),
  ).toEqual(['renamed-model', 'request-1']);
  expect(models.get('pi').draft.items.some((item) => item.id === removed.id)).toBe(false);
});

type PiProvider = { baseUrl: string; apiKey: string; models: Array<{ id: string }> };

/** The native provider a Pi collection wrote a model under. */
function piProviderOf(
  current: Record<string, string | undefined>,
  modelId: string,
): PiProvider & { id: string } {
  const providers = JSON.parse(current.models!).providers as Record<string, PiProvider>;
  const [id, provider] = Object.entries(providers).find(([, entry]) =>
    entry.models.some((model) => model.id === modelId),
  )!;
  return { id, ...provider };
}

test('pi: a profile that moved to another endpoint never lends its new key to the applied route', async () => {
  const { app, request, apply, models, files, adapter, current } = await setup('pi');
  app.services.get(IProfileService).upsert(
    'pi',
    {
      name: 'mover',
      model: 'mover-model',
      baseUrl: 'https://old.example/v1',
      apiKey: 'old-secret',
    },
    true,
  );
  const first = request.draft.items[0]!;
  const second = request.draft.items[1]!;
  request.draft.items.push({
    id: randomUUID(),
    source: { kind: 'profile', name: 'mover' },
    factOverrides: {},
    preferenceOverrides: {},
  });
  request.draft.defaultItemId = first.id;
  const applied = await apply();
  const route = { baseUrl: 'https://old.example/v1', apiKey: 'old-secret' };
  expect(piProviderOf(current(), 'mover-model')).toMatchObject(route);

  // The source moves in place: another endpoint and another key.
  const moved = await app.patch('/api/harnesses/pi/profiles/mover', {
    baseUrl: 'https://new.example/v1',
    apiKey: 'new-secret',
  });
  expect(moved.status).toBe(200);
  expect(piProviderOf(current(), 'mover-model')).toMatchObject(route);

  // Reapply, a switch and an isolated launch all keep the applied route with its own key.
  const reapply = await app.postJson<{ ok: boolean }>('/api/drift/pi/reapply', {});
  expect(reapply.ok).toBe(true);
  expect(piProviderOf(current(), 'mover-model')).toMatchObject(route);
  const activation = app.services.get(IActivationService);
  const binding = models.collectionProfile('pi', { itemId: second.id })!;
  activation.activate('pi', binding.name, second.id);
  expect(piProviderOf(current(), 'mover-model')).toMatchObject(route);
  const run = await app.postJson<{ files: Array<{ relativePath: string; content: string }> }>(
    `/api/harnesses/pi/profiles/${encodeURIComponent(binding.name)}/run`,
    { itemId: second.id },
  );
  const runModels = JSON.parse(
    run.files.find((file) => file.relativePath === 'models.json')!.content,
  );
  const runProvider = Object.values(runModels.providers as Record<string, PiProvider>).find(
    (provider) => provider.models.some((model) => model.id === 'mover-model'),
  );
  expect(runProvider).toMatchObject(route);
  expect(JSON.stringify(run)).not.toContain('new-secret');
  expect(models.get('pi').nativeStatus).toBe('in-sync');

  // With the native route gone there is nothing left that belongs to the old endpoint:
  // every re-render refuses rather than pair the new key with the old URL.
  const nativePath = adapter.targets().find((target) => target.key === 'models')!.path;
  const truncated = JSON.parse(current().models!);
  delete truncated.providers[piProviderOf(current(), 'mover-model').id];
  files.writeUserFile(nativePath, JSON.stringify(truncated));
  expect(models.get('pi').nativeStatus).toBe('drifted');
  const before = current();
  expect(() => activation.expectedWrites('pi')).toThrow(
    expect.objectContaining({
      code: ERROR_CODES.toolModelsSourceChanged,
      params: { profile: 'mover' },
    }),
  );
  await expectResponseError(
    await app.post('/api/drift/pi/reapply', {}),
    ERROR_CODES.toolModelsSourceChanged,
  );
  await expectResponseError(
    await app.post('/api/harnesses/pi/profiles/mover/activate', { itemId: undefined }),
    ERROR_CODES.toolModelsSourceChanged,
  );
  await expectResponseError(
    await app.post(`/api/harnesses/pi/profiles/${encodeURIComponent(binding.name)}/run`, {
      itemId: second.id,
    }),
    ERROR_CODES.toolModelsSourceChanged,
  );
  expect(current()).toEqual(before);

  // Only an explicit collection apply moves the whole route, as one set.
  const reapplied = await apply({ expectedRevision: applied.revision, draft: request.draft });
  expect(reapplied.applied).toHaveLength(3);
  expect(piProviderOf(current(), 'mover-model')).toMatchObject({
    baseUrl: 'https://new.example/v1',
    apiKey: 'new-secret',
  });
  expect(models.get('pi').nativeStatus).toBe('in-sync');
});

test('pi: a vault endpoint that moved keeps the applied route until the collection is applied again', async () => {
  const { app, favorites, request, apply, models, files, adapter, current } = await setup('pi');
  const providerId = favorites[0]!.connections[0]!.providerId;
  const first = request.draft.items[0]!;
  const second = request.draft.items[1]!;
  request.draft.defaultItemId = first.id;
  const applied = await apply();
  const route = { baseUrl: 'https://example.com/v1', apiKey: 'collection-test-secret' };
  expect(piProviderOf(current(), 'request-0')).toMatchObject(route);

  // Another account on the same vault entry, served from another endpoint.
  const moved = await app.patch(`/api/providers/${providerId}`, {
    apiKey: 'switched-secret',
    endpoints: [{ key: 'api', baseUrl: 'https://moved.example/v1' }],
  });
  expect(moved.status).toBe(200);
  await app.postJson('/api/drift/pi/reapply', {});
  expect(piProviderOf(current(), 'request-0')).toMatchObject(route);
  app.services.get(IActivationService).activate('pi', 'standalone', second.id);
  expect(piProviderOf(current(), 'request-0')).toMatchObject(route);
  expect(JSON.stringify(current())).not.toContain('switched-secret');
  expect(models.get('pi').nativeStatus).toBe('in-sync');

  // Rotating the key on the endpoint that was applied is the one change a reapply follows.
  await app.patch(`/api/providers/${providerId}`, {
    endpoints: [{ key: 'api', baseUrl: 'https://example.com/v1' }],
  });
  await app.postJson('/api/drift/pi/reapply', {});
  expect(piProviderOf(current(), 'request-0')).toMatchObject({
    baseUrl: 'https://example.com/v1',
    apiKey: 'switched-secret',
  });

  await app.patch(`/api/providers/${providerId}`, {
    endpoints: [{ key: 'api', baseUrl: 'https://moved.example/v1' }],
  });
  const nativePath = adapter.targets().find((target) => target.key === 'models')!.path;
  const truncated = JSON.parse(current().models!);
  delete truncated.providers[piProviderOf(current(), 'request-0').id];
  files.writeUserFile(nativePath, JSON.stringify(truncated));
  await expectResponseError(
    await app.post('/api/drift/pi/reapply', {}),
    ERROR_CODES.toolModelsSourceChanged,
  );

  const reapplied = await apply({ expectedRevision: applied.revision, draft: request.draft });
  expect(reapplied.applied).toHaveLength(2);
  expect(piProviderOf(current(), 'request-0')).toMatchObject({
    baseUrl: 'https://moved.example/v1',
    apiKey: 'switched-secret',
  });
});

test('pi: editing an ordinary profile that is the applied default keeps the collection item active', async () => {
  const { app, apply, models, adapter, current } = await setup('pi');
  app.services.get(IProfileService).upsert(
    'pi',
    {
      name: 'standalone',
      model: 'raw-model',
      baseUrl: 'https://raw.example/v1',
      apiKey: 'raw-secret',
      notes: 'before',
    },
    true,
  );
  const item = {
    id: randomUUID(),
    source: { kind: 'profile' as const, name: 'standalone' },
    factOverrides: {},
    preferenceOverrides: {},
  };
  await apply({ expectedRevision: 0, draft: { items: [item], defaultItemId: item.id } });
  const activation = app.services.get(IActivationService);
  const managedId = piProviderOf(current(), 'raw-model').id;
  expect(managedId).toMatch(/^hsw-pi-mc-/);
  const itemActive = {
    name: 'standalone',
    baseUrl: 'https://raw.example/v1',
    model: 'raw-model',
    official: false,
    toolModelItemId: item.id,
  };
  const collectionDefault = async () => {
    expect(JSON.parse(current().settings!)).toMatchObject({
      defaultProvider: managedId,
      defaultModel: 'raw-model',
    });
    expect(Object.keys(JSON.parse(current().models!).providers)).toEqual([managedId]);
    expect(activation.getActive('pi')).toEqual(itemActive);
    expect(models.get('pi').appliedDefaultItemId).toBe(item.id);
    expect(app.services.get(IDriftService).inspect('pi').status).toBe('in-sync');
  };

  // A notes-only edit re-renders the collection item, not the ordinary profile beside it.
  const patched = await app.patch('/api/harnesses/pi/profiles/standalone', { notes: 'after' });
  expect(patched.status).toBe(200);
  await collectionDefault();

  // A rejected edit unwinds onto the same item rather than the ordinary profile.
  await expectResponseError(
    await app.patch('/api/harnesses/pi/profiles/standalone', { name: 'renamed' }),
    ERROR_CODES.toolModelsConflict,
  );
  expect(app.services.get(IProfileService).get('pi', 'standalone')?.notes).toBe('after');
  expect(app.services.get(IProfileService).get('pi', 'renamed')).toBeUndefined();
  await collectionDefault();

  // While the ordinary profile itself is active, an edit reaches the live files directly.
  activation.activate('pi', 'standalone');
  expect(activation.getActive('pi')).toEqual({
    name: 'standalone',
    baseUrl: 'https://raw.example/v1',
    model: 'raw-model',
    official: false,
  });
  const retargeted = await app.patch('/api/harnesses/pi/profiles/standalone', {
    model: 'raw-model-2',
  });
  expect(retargeted.status).toBe(200);
  expect(JSON.parse(current().settings!)).toMatchObject({
    defaultProvider: 'standalone',
    defaultModel: 'raw-model-2',
  });
  expect(JSON.parse(current().models!).providers[managedId].models[0].id).toBe('raw-model');
  expect(activation.getActive('pi')).toMatchObject({ name: 'standalone', model: 'raw-model-2' });
  expect(activation.getActive('pi')?.toolModelItemId).toBeUndefined();
  expect(adapter.detect!(current()).find((entry) => entry.active)?.model).toBe('raw-model-2');
});

test('pi: a profile key moved into the vault is re-rendered as a literal on the same route', async () => {
  const { app, request, apply, models, current } = await setup('pi');
  const profiles = app.services.get(IProfileService);
  profiles.upsert(
    'pi',
    {
      name: 'literal-mover',
      model: 'literal-model',
      baseUrl: 'https://literal.example/v1',
      apiKey: 'sk-$HOME-key',
    },
    true,
  );
  const mover = {
    id: randomUUID(),
    source: { kind: 'profile' as const, name: 'literal-mover' },
    factOverrides: {},
    preferenceOverrides: {},
  };
  const sibling = request.draft.items[0]!;
  request.draft.items.push(mover);
  request.draft.defaultItemId = mover.id;
  await apply();
  // Inline: the user's own string, written as written for Pi to read.
  expect(piProviderOf(current(), 'literal-model')).toMatchObject({
    baseUrl: 'https://literal.example/v1',
    apiKey: 'sk-$HOME-key',
  });

  // The key moves into the vault on the same URL. The live provider keeps what was
  // written until the collection is rendered again; from then on the key is a literal.
  const moved = await app.postJson<{ profile: ProfilePublic }>(
    '/api/harnesses/pi/profiles/literal-mover/extract-provider',
    {},
  );
  expect(moved.profile.providerId).toBeDefined();
  expect(piProviderOf(current(), 'literal-model').apiKey).toBe('sk-$HOME-key');
  expect(models.get('pi').nativeStatus).toBe('drifted');
  const reapplied = await app.postJson<{ ok: boolean }>('/api/drift/pi/reapply', {});
  expect(reapplied.ok).toBe(true);
  expect(piProviderOf(current(), 'literal-model')).toMatchObject({
    baseUrl: 'https://literal.example/v1',
    apiKey: 'sk-$$HOME-key',
  });
  expect(models.get('pi').nativeStatus).toBe('in-sync');

  // A switch and a key rotation on that route keep the literal semantics.
  app.services.get(IActivationService).activate('pi', 'standalone', sibling.id);
  expect(piProviderOf(current(), 'literal-model').apiKey).toBe('sk-$$HOME-key');
  const providerId = profiles.get('pi', 'literal-mover')!.providerId!;
  const rotated = await app.patch(`/api/providers/${providerId}`, {
    apiKey: 'sk-$ROTATED-key',
  });
  expect(rotated.status).toBe(200);
  await app.postJson('/api/drift/pi/reapply', {});
  expect(piProviderOf(current(), 'literal-model').apiKey).toBe('sk-$$ROTATED-key');
  expect(models.get('pi').nativeStatus).toBe('in-sync');
});

test('pi: editing an ordinary profile that shares a binding name leaves the binding as the startup default', async () => {
  const { app, request, apply, models, adapter, current } = await setup('pi');
  const first = request.draft.items[0]!;
  request.draft.defaultItemId = first.id;
  await apply();
  const activation = app.services.get(IActivationService);
  const binding = models.collectionProfile('pi', { itemId: first.id })!;
  activation.activate('pi', binding.name, first.id);
  const managedId = piProviderOf(current(), 'request-0').id;
  const live = current();
  const active = activation.getActive('pi');
  expect(active).toMatchObject({
    name: binding.name,
    toolModelId: binding.toolModelId,
    toolModelItemId: first.id,
  });

  // An ordinary profile under the binding's own name is a different thing from the binding.
  const profiles = app.services.get(IProfileService);
  profiles.upsert(
    'pi',
    {
      name: binding.name,
      model: 'ordinary-model',
      baseUrl: 'https://ordinary.example/v1',
      apiKey: 'ordinary-secret',
      notes: 'before',
    },
    true,
  );
  expect(activation.getActive('pi')).toEqual(active);
  const path = `/api/harnesses/pi/profiles/${encodeURIComponent(binding.name)}`;
  const patched = await app.patch(path, { notes: 'after' });
  expect(patched.status).toBe(200);
  expect(profiles.get('pi', binding.name)?.notes).toBe('after');
  const collectionDefault = async () => {
    expect(current()).toEqual(live);
    expect(activation.getActive('pi')).toEqual(active);
    expect(JSON.parse(current().settings!)).toMatchObject({
      defaultProvider: managedId,
      defaultModel: 'request-0',
    });
    expect(models.get('pi').appliedDefaultItemId).toBe(first.id);
    expect(adapter.detect!(current()).find((entry) => entry.active)?.model).toBe('request-0');
    expect(models.get('pi').nativeStatus).toBe('in-sync');
  };
  await collectionDefault();

  // An edit that fails after the rename was persisted unwinds onto the binding as well,
  // never onto the ordinary profile that shares its name.
  const files = app.services.get(IFileService);
  const nativePath = adapter.targets().find((target) => target.key === 'models')!.path;
  const write = files.writeUserFile.bind(files);
  let failed = false;
  const failing = spyOn(files, 'writeUserFile').mockImplementation((filePath, content) => {
    if (filePath === nativePath && !failed) {
      failed = true;
      throw new Error('injected rename failure');
    }
    write(filePath, content);
  });
  try {
    const renamed = await app.patch(path, { name: 'renamed-ordinary' });
    expect(renamed.status).toBe(500);
  } finally {
    failing.mockRestore();
  }
  expect(failed).toBe(true);
  expect(profiles.get('pi', binding.name)?.notes).toBe('after');
  expect(profiles.get('pi', 'renamed-ordinary')).toBeUndefined();
  await collectionDefault();
});

test("pi: a rename refused before any native write leaves the user's own provider alone", async () => {
  const { app, path, files, adapter, current } = await setup('pi');
  const profiles = app.services.get(IProfileService);
  const activation = app.services.get(IActivationService);
  const environment = app.services.get(IEnvironmentService);
  const nativePath = adapter.targets().find((target) => target.key === 'models')!.path;
  // A provider the user configured by hand, ahead of anything harness-switch renders.
  files.writeUserFile(
    nativePath,
    JSON.stringify({
      providers: {
        'manual-station': {
          baseUrl: 'https://manual.example/v1',
          apiKey: 'manual-secret',
          api: 'openai-completions',
          models: [{ id: 'manual-model', contextWindow: 123456 }],
        },
      },
    }),
  );
  profiles.upsert(
    'pi',
    {
      name: 'primary',
      model: 'primary-model',
      baseUrl: 'https://primary.example/v1',
      apiKey: 'primary-secret',
    },
    true,
  );
  activation.activate('pi', 'primary');
  expect(Object.keys(JSON.parse(current().models!).providers)).toEqual([
    'manual-station',
    'primary',
  ]);
  // A saved draft that cites the profile is enough to refuse a rename, applied or not.
  const item = {
    id: randomUUID(),
    source: { kind: 'profile' as const, name: 'primary' },
    factOverrides: {},
    preferenceOverrides: {},
  };
  await app.json(path, {
    method: 'PUT',
    body: JSON.stringify({ expectedRevision: 0, draft: { items: [item], defaultItemId: item.id } }),
  });
  const before = {
    native: current(),
    active: files.readOptional(environment.files.active),
    env: files.readOptional(environment.files.env),
    envPs: process.platform === 'win32' ? files.readOptional(environment.files.envPs) : undefined,
    profile: files.readOptional(environment.files.profiles),
  };

  await expectResponseError(
    await app.patch('/api/harnesses/pi/profiles/primary', { name: 'manual-station' }),
    ERROR_CODES.toolModelsConflict,
  );

  // Refused before the first byte: the store is the only thing that was touched, so it
  // is the only thing that needs putting back; the pointer and the env file are left alone.
  expect(current()).toEqual(before.native);
  expect(files.readOptional(environment.files.active)).toBe(before.active);
  expect(files.readOptional(environment.files.env)).toBe(before.env);
  if (process.platform === 'win32') {
    expect(files.readOptional(environment.files.envPs)).toBe(before.envPs);
  }
  expect(files.readOptional(environment.files.profiles)).toBe(before.profile);
  expect(profiles.get('pi', 'primary')?.model).toBe('primary-model');
  expect(profiles.get('pi', 'manual-station')).toBeUndefined();
});

test('pi: a rename that failed after its first native write restores both providers and the active pointer', async () => {
  const { app, files, adapter, current } = await setup('pi');
  const profiles = app.services.get(IProfileService);
  const activation = app.services.get(IActivationService);
  const store = app.services.get(IActivationStore);
  const environment = app.services.get(IEnvironmentService);
  const modelsPath = adapter.targets().find((target) => target.key === 'models')!.path;
  const manualStation = {
    baseUrl: 'https://manual.example/v1',
    apiKey: 'manual-secret',
    api: 'openai-completions',
    models: [{ id: 'manual-model', contextWindow: 123456 }],
  };
  files.writeUserFile(
    modelsPath,
    JSON.stringify({ providers: { 'manual-station': manualStation } }),
  );
  profiles.upsert(
    'pi',
    {
      name: 'primary',
      model: 'primary-model',
      baseUrl: 'https://primary.example/v1',
      apiKey: 'primary-secret',
    },
    true,
  );
  activation.activate('pi', 'primary');
  // A model the user added to the live provider by hand, which no profile knows about.
  const handEdited = JSON.parse(files.readOptional(modelsPath)!);
  handEdited.providers.primary.models.push({ id: 'hand-model', name: 'hand-model' });
  files.writeUserFile(modelsPath, JSON.stringify(handEdited));
  const before = {
    native: current(),
    active: files.readOptional(environment.files.active),
    env: files.readOptional(environment.files.env),
    envPs: process.platform === 'win32' ? files.readOptional(environment.files.envPs) : undefined,
  };

  // The rename's revoke commits; the activation under the new name loses its first
  // write. Revoking the new name to unwind that would take the user's provider with it,
  // and re-activating the old one would render its single profile model over the hand edit.
  const write = files.writeUserFile.bind(files);
  let writes = 0;
  const failing = spyOn(files, 'writeUserFile').mockImplementation((path, content) => {
    if (path === modelsPath && ++writes === 2) {
      throw new Error('injected activation failure');
    }
    write(path, content);
  });
  try {
    const patched = await app.patch('/api/harnesses/pi/profiles/primary', {
      name: 'manual-station',
      model: 'renamed-model',
    });
    expect(patched.status).toBe(500);
  } finally {
    failing.mockRestore();
  }
  expect(writes).toBeGreaterThanOrEqual(2);

  expect(profiles.get('pi', 'primary')?.model).toBe('primary-model');
  expect(profiles.get('pi', 'manual-station')).toBeUndefined();
  // The source provider keeps the hand-added model, the target is the user's own again,
  // and every native file is the very bytes it was before the edit.
  const providers = JSON.parse(current().models!).providers;
  expect(Object.keys(providers)).toEqual(['manual-station', 'primary']);
  expect(providers['manual-station']).toEqual(manualStation);
  expect(providers.primary.models.map((model: { id: string }) => model.id)).toEqual([
    'primary-model',
    'hand-model',
  ]);
  expect(current()).toEqual(before.native);
  // The pointer is back on the record it was, with the env file rebuilt from it.
  expect(activation.getActive('pi')).toEqual({
    name: 'primary',
    baseUrl: 'https://primary.example/v1',
    model: 'primary-model',
    official: false,
  });
  expect(store.get('pi')?.tool_model_item_id).toBeUndefined();
  expect(files.readOptional(environment.files.active)).toBe(before.active);
  expect(files.readOptional(environment.files.env)).toBe(before.env);
  if (process.platform === 'win32') {
    expect(files.readOptional(environment.files.envPs)).toBe(before.envPs);
  }
});

test('pi: a template with an applied item stays undeletable while that item can no longer be rebuilt', async () => {
  const { app, favorites, request, apply, models, files, adapter } = await setup('pi');
  const first = request.draft.items[0]!;
  const second = request.draft.items[1]!;
  await apply({ expectedRevision: 0, draft: { items: [first], defaultItemId: first.id } });
  const saved = await app.json<{ data: ToolModelsState }>('/api/tool-models/pi', {
    method: 'PUT',
    body: JSON.stringify({
      expectedRevision: 1,
      draft: { items: [first, second], defaultItemId: first.id },
    }),
  });

  // The endpoint moves and the native file is lost: nothing of the applied item can be
  // rebuilt, so it leaves every render and every reference listing.
  const providerId = favorites[0]!.connections[0]!.providerId;
  await app.patch(`/api/providers/${providerId}`, {
    endpoints: [{ key: 'api', baseUrl: 'https://moved.example/v1' }],
  });
  files.remove(adapter.targets().find((target) => target.key === 'models')!.path);
  expect(models.get('pi').nativeStatus).toBe('drifted');
  expect(models.collectionProfiles('pi')).toEqual([]);
  const listing = app.services.get(IModelFavoriteService).list();
  expect(listing.find((entry) => entry.id === favorites[0]!.id)?.references).toEqual([]);

  // The applied item still owns a native slot in this template's name: deletion is refused.
  await expectResponseError(
    await app.request(`/api/model-favorites/${favorites[0]!.id}`, {
      method: 'DELETE',
      body: JSON.stringify({ expectedRevision: favorites[0]!.revision }),
    }),
    ERROR_CODES.favoriteInUse,
  );
  expect(
    app.services
      .get(IModelFavoriteService)
      .list()
      .map((entry) => entry.id),
  ).toContain(favorites[0]!.id);

  // A template only the draft names still goes, and the rest of the draft stays as it was.
  await app.json(`/api/model-favorites/${favorites[1]!.id}`, {
    method: 'DELETE',
    body: JSON.stringify({ expectedRevision: favorites[1]!.revision }),
  });
  const after = models.get('pi');
  expect(after.draft).toEqual({ items: [first], defaultItemId: first.id });
  expect(after.applied.map((entry) => entry.id)).toEqual([first.id]);
  expect(after.revision).toBe(saved.data.revision + 1);
});

test('deleting a template that only a draft references drops its draft items and keeps the rest applicable', async () => {
  const { app, favorites, request, apply, models } = await setup('pi');
  const first = request.draft.items[0]!;
  const second = request.draft.items[1]!;
  const saved = await app.json<{ data: ToolModelsState }>('/api/tool-models/pi', {
    method: 'PUT',
    body: JSON.stringify({
      expectedRevision: 0,
      draft: { items: [first, second], defaultItemId: second.id },
    }),
  });
  expect(saved.data.draft.items).toHaveLength(2);

  // A non-default item goes quietly; the default stays where it was.
  const removed = favorites[0]!;
  await app.json(`/api/model-favorites/${removed.id}`, {
    method: 'DELETE',
    body: JSON.stringify({ expectedRevision: removed.revision }),
  });
  const after = models.get('pi');
  expect(after.draft).toEqual({ items: [second], defaultItemId: second.id });
  expect(after.revision).toBe(saved.data.revision + 1);
  expect(after.applied).toEqual([]);

  // The default's own template takes the default down to the first survivor.
  const third = (
    await app.postJson<{ data: ModelFavorite }>('/api/model-favorites', {
      name: 'model-2',
      connections: [
        { ...favorites[1]!.connections[0]!, id: randomUUID(), requestModelId: 'request-2' },
      ],
    })
  ).data;
  const thirdItem = {
    id: randomUUID(),
    source: {
      kind: 'favorite' as const,
      favoriteId: third.id,
      connectionId: third.connections[0]!.id,
    },
    factOverrides: {},
    preferenceOverrides: {},
  };
  await app.json('/api/tool-models/pi', {
    method: 'PUT',
    body: JSON.stringify({
      expectedRevision: after.revision,
      draft: { items: [thirdItem, second], defaultItemId: second.id },
    }),
  });
  await app.json(`/api/model-favorites/${favorites[1]!.id}`, {
    method: 'DELETE',
    body: JSON.stringify({ expectedRevision: favorites[1]!.revision }),
  });
  const converged = models.get('pi');
  expect(converged.draft).toEqual({ items: [thirdItem], defaultItemId: thirdItem.id });
  await expectResponseError(
    await app.post('/api/tool-models/pi/preview', {
      expectedRevision: after.revision,
      draft: { items: [thirdItem, second], defaultItemId: second.id },
    }),
    ERROR_CODES.favoriteRevisionConflict,
  );

  // What is left still applies on its own.
  const applied = await apply({ expectedRevision: converged.revision, draft: converged.draft });
  expect(applied.applied.map((entry) => entry.id)).toEqual([thirdItem.id]);
  expect(applied.currentDefault).toMatchObject({ kind: 'collection', itemId: thirdItem.id });
});
