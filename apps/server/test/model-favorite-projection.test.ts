import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import {
  createFavoriteRequestSchema,
  type FavoriteInput,
  mapReasoningEffort,
  resolveFavorite,
} from '@seaveyon/harness-switch-shared';
import { IAdapterRegistry } from '../src/services/adapters';
import { parseYamlDocument } from '../src/services/adapters/serialize';
import { IEnvironmentService } from '../src/services/environment';
import { IFileService } from '../src/services/files';
import { IModelFavoriteStore } from '../src/services/model-favorite-store';
import { createSandbox, createTestServices, type Sandbox } from './support';

let sandbox: Sandbox;
beforeEach(() => {
  sandbox = createSandbox('hsw-favorites');
});
afterEach(() => sandbox.dispose());

function fixture(): FavoriteInput {
  return createFavoriteRequestSchema.parse({
    name: 'daily',
    defaults: {
      contextWindow: 200000,
      maxOutputTokens: 8000,
      reasoningSupported: true,
      supportedReasoningEfforts: ['low', 'high'],
    },
    preferences: { reasoningEffort: 'high' },
    connections: [
      {
        id: randomUUID(),
        label: 'primary',
        providerId: 'vault',
        endpointKey: 'api',
        protocol: 'openai-responses',
        requestModelId: ' vendor/Model-1 ',
      },
    ],
  });
}

describe('favorite contracts and adapter projections', () => {
  test('Claude cannot hide a controlled model override inside extra environment values', () => {
    const adapter = createTestServices().get(IAdapterRegistry).get('claude');
    const profile = {
      name: 'daily',
      apiKey: 'test-key',
      baseUrl: 'https://example.com',
      model: 'primary',
      favoriteManaged: true,
      extras: { extraEnv: 'ANTHROPIC_MODEL=other' },
    };
    expect(() => adapter.validate?.(profile)).toThrow();
    expect(() => adapter.extractFavorite(profile)).toThrow();
  });
  test('DSH keeps secondary native model declarations when a favorite changes the primary', () => {
    const adapter = createTestServices().get(IAdapterRegistry).get('dsh');
    const secondary = {
      id: 'secondary',
      name: 'Secondary',
      contextWindow: 10000,
      maxTokens: 4000,
      reasoningEfforts: false,
    };
    const output = adapter.render(
      {
        name: 'daily',
        apiKey: 'test-key',
        baseUrl: 'https://example.com',
        model: 'primary',
        favoriteManaged: true,
        extras: {
          providerId: 'native',
          models: 'secondary',
          contextWindow: '200000',
          maxTokens: '8000',
        },
      },
      {
        settings: JSON.stringify({
          'llm-pi-ai': { providers: { native: { models: [secondary] } } },
        }),
      },
    );
    const settings = parseYamlDocument(output.settings).toJSON();
    expect(settings['llm-pi-ai'].providers.native.models[1]).toEqual(secondary);
  });
  test('resolves inheritance, explicit clearing and exact model IDs', () => {
    const value = fixture();
    const connection = value.connections[0]!;
    connection.factOverrides = { contextWindow: 128000, maxOutputTokens: null };
    connection.preferenceOverrides = { reasoningEffort: null };
    const result = resolveFavorite(value, connection);
    expect(connection.requestModelId).toBe('vendor/Model-1');
    expect(result.facts.contextWindow).toBe(128000);
    expect(result.facts.maxOutputTokens).toBeUndefined();
    expect(result.preferences).toEqual({});
    expect(result.sources.maxOutputTokens).toBe('unknown');
  });

  test('rejects contradictory declarations and duplicate channels', () => {
    const value = fixture();
    value.connections[0]!.factOverrides.reasoningSupported = false;
    expect(createFavoriteRequestSchema.safeParse(value).success).toBe(false);
    value.connections[0]!.factOverrides = {};
    value.connections.push({ ...value.connections[0]!, id: randomUUID() });
    expect(createFavoriteRequestSchema.safeParse(value).success).toBe(false);
    expect(
      createFavoriteRequestSchema.safeParse({
        ...fixture(),
        defaults: { contextWindow: 100000001 },
      }).success,
    ).toBe(false);
  });

  test('Desktop keeps Anthropic models from a mixed template group for local routing', () => {
    const adapter = createTestServices().get(IAdapterRegistry).get('claude-desktop');
    const favorite = fixture();
    const groupId = randomUUID();
    const shared = {
      ...favorite.connections[0]!,
      groupId,
      protocol: 'anthropic-messages' as const,
      protocols: ['anthropic-messages' as const],
    };
    const claude = { ...shared, requestModelId: 'ar/claude-opus-5' };
    const kimi = { ...shared, id: randomUUID(), requestModelId: 'kimi/K3-256k' };
    favorite.connections = [claude, kimi];
    favorite.defaultConnectionId = kimi.id;
    const result = adapter.projectFavorite(favorite, claude);
    expect(result.blockers).toEqual([]);
    expect(JSON.parse(result.projection.extras.modelCatalog!)).toMatchObject([
      { model: 'ar/claude-opus-5' },
      { model: 'kimi/K3-256k' },
    ]);
    expect(adapter.projectFavorite(favorite, kimi).blockers).toEqual([]);
  });

  test('adapters enforce their protocol matrix and map existing fields', () => {
    const adapters = createTestServices().get(IAdapterRegistry);
    const value = fixture();
    const connection = value.connections[0]!;
    for (const adapter of adapters.all()) {
      for (const protocol of ['openai-chat', 'openai-responses', 'anthropic-messages'] as const) {
        const result = adapter.projectFavorite(value, {
          ...connection,
          protocol,
          protocols: [protocol],
          requestModelId:
            adapter.id === 'claude-desktop' ? 'claude-sonnet-relay' : connection.requestModelId,
        });
        const allowed =
          adapter.id === 'codex'
            ? protocol === 'openai-responses'
            : adapter.id === 'claude' || adapter.id === 'claude-desktop'
              ? protocol === 'anthropic-messages'
              : true;
        expect(result.blockers.length === 0).toBe(allowed);
      }
    }
    expect(adapters.get('pi').projectFavorite(value, connection).projection.extras).toEqual({
      api: 'openai-responses',
      contextWindow: '200000',
      maxTokens: '8000',
      reasoning: 'true',
    });
    const dsh = adapters.get('dsh').projectFavorite(value, connection);
    expect(dsh.projection.extras.reasoningEfforts).toBe('low,high');
    expect(dsh.projection.extras.reasoningEffort).toBe('high');
    expect(
      adapters.get('codex').projectFavorite(value, connection).projection.extras.reasoningEffort,
    ).toBe('high');
  });

  test('removes only previously owned fields and reports renderer defaults', () => {
    const adapter = createTestServices().get(IAdapterRegistry).get('pi');
    const value = fixture();
    const connection = value.connections[0]!;
    const old = adapter.projectFavorite(value, connection).projection;
    const next = { ...value, defaults: {}, preferences: {} };
    const result = adapter.projectFavorite(next, connection, old);
    expect(result.remove).toContain('extras.maxTokens');
    expect(result.rendererDefaults.maxTokens).toBeTruthy();
    expect(adapter.projectFavorite(next, connection).remove).toEqual([]);
    expect(result.ownedFields).not.toContain('extras.providerId');
  });

  test('capture keeps declarations separate and rejects decorated request IDs', () => {
    const adapters = createTestServices().get(IAdapterRegistry);
    const profile = {
      name: 'daily',
      baseUrl: 'https://example.com',
      apiKey: 'test-key',
      model: 'model',
      extras: { api: 'openai-responses', reasoningEfforts: 'low,high' },
    };
    const result = adapters.get('dsh').extractFavorite(profile);
    expect(result.defaults.supportedReasoningEfforts).toEqual(['low', 'high']);
    expect(result.preferences).toEqual({});
    expect(() =>
      adapters.get('claude').extractFavorite({ ...profile, model: 'model[1m]' }),
    ).toThrow();
    expect(() =>
      adapters.get('claude-desktop').extractFavorite({ ...profile, model: 'model[1m]' }),
    ).toThrow();
    expect(
      adapters
        .get('claude-desktop')
        .extractFavorite({ ...profile, extras: { effortLevel: 'high' } }),
    ).toMatchObject({
      protocol: 'anthropic-messages',
      requestModelId: 'model',
      preferences: { reasoningEffort: 'high' },
    });
  });
});

describe('reasoning effort normalization', () => {
  test('maps the canonical ladder onto each harness table', () => {
    expect(mapReasoningEffort('claude', 'ultra')).toEqual({ native: 'max', clamped: true });
    expect(mapReasoningEffort('claude', 'minimal')).toEqual({ native: 'low', clamped: true });
    expect(mapReasoningEffort('claude', 'none')).toEqual({ native: undefined, clamped: true });
    expect(mapReasoningEffort('codex', 'max')).toEqual({ native: 'xhigh', clamped: true });
    expect(mapReasoningEffort('codex', 'none')).toEqual({ native: 'minimal', clamped: true });
    expect(mapReasoningEffort('codex', 'xhigh')).toEqual({ native: 'xhigh', clamped: false });
    for (const id of ['kimi', 'pi', 'dsh'] as const) {
      expect(mapReasoningEffort(id, 'xhigh')).toEqual({ native: 'high', clamped: true });
      expect(mapReasoningEffort(id, 'none')).toEqual({ native: undefined, clamped: true });
    }
  });

  test('clamps a mapped effort into the declared set, downward first then upward', () => {
    expect(mapReasoningEffort('codex', 'high', ['low'])).toEqual({
      native: 'low',
      clamped: true,
    });
    expect(mapReasoningEffort('codex', 'low', ['high'])).toEqual({
      native: 'high',
      clamped: true,
    });
    expect(mapReasoningEffort('codex', 'high', ['low', 'high'])).toEqual({
      native: 'high',
      clamped: false,
    });
  });

  test('projections write the mapped native value and note the clamp', () => {
    const adapters = createTestServices().get(IAdapterRegistry);
    const connection = fixture().connections[0]!;
    const withEffort = (effort: string, declared?: string[]) => {
      const value = fixture();
      value.preferences.reasoningEffort = effort as FavoriteInput['preferences']['reasoningEffort'];
      value.defaults.supportedReasoningEfforts =
        declared as FavoriteInput['defaults']['supportedReasoningEfforts'];
      return value;
    };

    const claude = adapters.get('claude').projectFavorite(withEffort('ultra'), connection);
    expect(claude.projection.extras.effortLevel).toBe('max');
    expect(claude.warnings).toContainEqual({
      code: 'favoriteEffortMapped',
      data: { from: 'ultra', to: 'max' },
    });

    const claudeDesktop = adapters.get('claude-desktop').projectFavorite(withEffort('ultra'), {
      ...connection,
      protocol: 'anthropic-messages',
      protocols: ['anthropic-messages'],
      requestModelId: 'claude-sonnet-relay',
    });
    expect(claudeDesktop.blockers).toEqual([]);
    expect(claudeDesktop.projection.extras.effortLevel).toBe('max');
    expect(JSON.parse(claudeDesktop.projection.extras.modelCatalog!)).toHaveLength(1);

    expect(
      adapters.get('codex').projectFavorite(withEffort('max'), connection).projection.extras
        .reasoningEffort,
    ).toBe('xhigh');
    expect(
      adapters.get('dsh').projectFavorite(withEffort('high'), connection).projection.extras
        .reasoningEffort,
    ).toBe('high');

    const unset = adapters.get('claude').projectFavorite(withEffort('none'), connection);
    expect(unset.projection.extras.effortLevel).toBeUndefined();
    expect(unset.warnings).toContainEqual({
      code: 'favoriteEffortUnset',
      data: { from: 'none' },
    });

    const declared = adapters.get('codex').projectFavorite(withEffort('high', ['low']), connection);
    expect(declared.projection.extras.reasoningEffort).toBe('low');
    expect(declared.warnings).toContainEqual({
      code: 'favoriteEffortMapped',
      data: { from: 'high', to: 'low' },
    });

    const kimi = adapters.get('kimi').projectFavorite(withEffort('high'), connection);
    expect(kimi.notRepresented).toContain('reasoningEffort');
  });
});

describe('favorite store', () => {
  test('missing is empty; revisions use CAS and writes are private', () => {
    const services = createTestServices();
    const store = services.get(IModelFavoriteStore);
    expect(store.list()).toEqual([]);
    const favorite = store.create(fixture());
    expect(() => store.update(favorite.id, fixture(), undefined)).toThrow();
    expect(store.update(favorite.id, fixture(), 1).revision).toBe(2);
    expect(() => store.remove(favorite.id, 1)).toThrow();
    store.remove(favorite.id, 2);
    expect(store.list()).toEqual([]);
  });

  test('corrupt and unknown-version stores are never overwritten or quarantined', () => {
    const services = createTestServices();
    const files = services.get(IFileService);
    const path = services.get(IEnvironmentService).files.favorites;
    const store = services.get(IModelFavoriteStore);
    for (const content of ['{broken', '{"schemaVersion":2,"favorites":[]}']) {
      files.writeSecure(path, content);
      expect(() => store.create(fixture())).toThrow();
      expect(files.readText(path)).toBe(content);
    }
  });
});
