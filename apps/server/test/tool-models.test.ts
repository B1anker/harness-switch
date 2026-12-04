import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import {
  ERROR_CODES,
  type ModelFavorite,
  type ToolModelsHarness,
  type ToolModelsPreview,
  type ToolModelsRequest,
  type ToolModelsState,
} from '@seaveyon/harness-switch-shared';
import { IActivationService } from '../src/services/activation';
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
