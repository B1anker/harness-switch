import { ERROR_CODES } from '@seaveyon/harness-switch-shared';
import { z } from 'zod';
import { HttpError } from '../../common/errors';
import { isPlainObject, numeric, stringifyJson } from './serialize';
import type { AdapterProfile, CurrentFiles, RenderedFiles } from './types';

const MODELS = 'models';
const SETTINGS = 'settings';
const DEFAULT_CONTEXT = 200000;
const DEFAULT_MAX_TOKENS = 8192;

export type PiNativeModelKey = { providerId: string; modelId: string };
export type PiCollectionModel = { itemId: string; profile: AdapterProfile };
export type PiCollectionRenderInput = {
  models: PiCollectionModel[];
  previous: Array<PiNativeModelKey & { itemId: string }>;
  defaultItemId: string | null;
};
export type PiCurrentDefault =
  | { kind: 'collection'; itemId: string; providerId: string; modelId: string }
  | { kind: 'external'; providerId: string; modelId: string }
  | { kind: 'none' }
  | { kind: 'invalid' };

const nativeKeySchema = z.object({ providerId: z.string().min(1), modelId: z.string().min(1) });
const modelSchema = z.object({ id: z.string().min(1) }).passthrough();
const providerSchema = z.object({ models: z.array(modelSchema) }).passthrough();
type NativeModel = { id: string } & Record<string, unknown>;
type NativeProvider = { models: NativeModel[] } & Record<string, unknown>;
const modelsFileSchema = z
  .object({ providers: z.record(z.string(), z.unknown()).optional() })
  .passthrough();
const settingsFileSchema = z
  .object({
    defaultProvider: z.string().optional(),
    defaultModel: z.string().optional(),
  })
  .passthrough();

export function renderPiCollection(
  input: PiCollectionRenderInput,
  current: CurrentFiles,
): RenderedFiles {
  const models = parseModels(current[MODELS]);
  const settings = parseSettings(current[SETTINGS]);
  const providers = ensureProviders(models);
  const previous = input.previous.map((entry) => nativeKeySchema.parse(entry));
  const previousByProvider = groupBy(previous, (entry) => entry.providerId);
  const nextByProvider = groupBy(input.models, (entry) => entry.profile.extras.providerId);
  const ownedProviders = new Set([...previousByProvider.keys(), ...nextByProvider.keys()]);

  for (const id of ownedProviders) {
    if (!id) {
      throw conflict();
    }
    const existing = providers[id];
    if (existing !== undefined && !previousByProvider.has(id)) {
      throw conflict();
    }
    asProvider(existing);
    const auth = tryParseObject(current.auth);
    if (auth && Object.hasOwn(auth, id) && nextByProvider.has(id)) {
      throw conflict();
    }
  }

  const nextKeys = new Set(
    input.models.map((entry) => keyOf(entry.profile.extras.providerId, entry.profile.model)),
  );
  const removed = previous.filter((entry) => !nextKeys.has(keyOf(entry.providerId, entry.modelId)));

  for (const [id, entries] of previousByProvider) {
    const provider = asProvider(providers[id]);
    if (!provider) {
      continue;
    }
    const oldKeys = new Set(entries.map((entry) => entry.modelId));
    provider.models = provider.models.filter((model) => !oldKeys.has(model.id));
    providers[id] = provider;
  }

  for (const [id, entries] of nextByProvider) {
    const provider = asProvider(providers[id]) ?? { models: [] };
    const oldEntries = previousByProvider.get(id) ?? [];
    const oldIds = new Set(oldEntries.map((entry) => entry.modelId));
    const manuallyAdded = provider.models.filter((model) => !oldIds.has(model.id));
    const manualIds = new Set(manuallyAdded.map((model) => model.id));
    if (entries.some((entry) => manualIds.has(entry.profile.model))) {
      throw conflict();
    }
    const first = entries[0]!.profile;
    const routeChanged =
      manuallyAdded.length > 0 &&
      (provider.baseUrl !== first.baseUrl ||
        provider.apiKey !== first.apiKey ||
        provider.api !== (first.extras.api || 'openai-completions') ||
        provider.authHeader !== (first.extras.authHeader !== 'false'));
    if (routeChanged) {
      throw conflict();
    }
    provider.baseUrl = first.baseUrl;
    provider.apiKey = first.apiKey;
    provider.api = first.extras.api || 'openai-completions';
    provider.authHeader = first.extras.authHeader !== 'false';
    const nextModels = entries.map((entry) => nativeModel(entry.profile));
    const nextIds = new Set(nextModels.map((model) => model.id));
    provider.models = [...provider.models.filter((model) => !nextIds.has(model.id)), ...nextModels];
    providers[id] = provider;
  }

  for (const [id] of previousByProvider) {
    if (nextByProvider.has(id)) {
      continue;
    }
    const provider = providers[id];
    if (isPlainObject(provider) && Array.isArray(provider.models) && provider.models.length === 0) {
      delete providers[id];
    }
  }

  const selected = input.models.find((entry) => entry.itemId === input.defaultItemId);
  if (selected) {
    settings.defaultProvider = selected.profile.extras.providerId;
    settings.defaultModel = selected.profile.model;
  } else {
    const defaultProvider = settings.defaultProvider;
    const defaultModel = settings.defaultModel;
    const pointsAtRemoved =
      typeof defaultProvider === 'string' &&
      typeof defaultModel === 'string' &&
      removed.some(
        (entry) => entry.providerId === defaultProvider && entry.modelId === defaultModel,
      );
    if (pointsAtRemoved) {
      delete settings.defaultProvider;
      delete settings.defaultModel;
    }
  }

  return changedFiles(current, { [MODELS]: models, [SETTINGS]: settings });
}

export function piCurrentDefault(
  current: CurrentFiles,
  applied: Array<PiNativeModelKey & { itemId: string }>,
): PiCurrentDefault {
  try {
    const settings = parseSettings(current[SETTINGS]);
    const providerId = settings.defaultProvider;
    const modelId = settings.defaultModel;
    if (typeof providerId !== 'string' || typeof modelId !== 'string' || !providerId || !modelId) {
      return { kind: 'none' };
    }
    const owned = applied.find(
      (entry) => entry.providerId === providerId && entry.modelId === modelId,
    );
    return owned
      ? { kind: 'collection', itemId: owned.itemId, providerId, modelId }
      : { kind: 'external', providerId, modelId };
  } catch {
    return { kind: 'invalid' };
  }
}

export function encodePiLiteralCredential(value: string): string {
  const dollarsEscaped = value.replaceAll('$', () => '$$');
  return dollarsEscaped.startsWith('!') ? `$${dollarsEscaped}` : dollarsEscaped;
}

export function nativeModel(profile: AdapterProfile): NativeModel {
  return {
    id: profile.model,
    name: profile.model,
    contextWindow: numeric(profile.extras.contextWindow, DEFAULT_CONTEXT),
    maxTokens: numeric(profile.extras.maxTokens, DEFAULT_MAX_TOKENS),
    ...(profile.extras.reasoning === 'true' ? { reasoning: true } : {}),
  };
}

/**
 * Validate without rebuilding: zod's parse result lists known keys first, which would
 * reorder a user's file and make an unchanged render look changed. The document keeps
 * its own key order, so only a real edit is written.
 */
function checked<T>(schema: z.ZodType<T>, value: unknown): T {
  if (!schema.safeParse(value).success) {
    throw invalid();
  }
  return value as T;
}

function asProvider(value: unknown): NativeProvider | undefined {
  return value === undefined ? undefined : checked(providerSchema, value);
}

function parseModels(text: string | undefined): Record<string, unknown> {
  if (!text?.trim()) {
    return {};
  }
  try {
    return checked(modelsFileSchema, JSON.parse(text));
  } catch {
    throw invalid();
  }
}

function parseSettings(text: string | undefined): Record<string, unknown> {
  if (!text?.trim()) {
    return {};
  }
  try {
    return checked(settingsFileSchema, JSON.parse(text));
  } catch {
    throw invalid();
  }
}

function ensureProviders(models: Record<string, unknown>): Record<string, unknown> {
  if (models.providers === undefined) {
    models.providers = {};
  }
  if (!isPlainObject(models.providers)) {
    throw invalid();
  }
  return models.providers;
}

function changedFiles(
  current: CurrentFiles,
  documents: Record<string, Record<string, unknown>>,
): RenderedFiles {
  const rendered: RenderedFiles = {};
  for (const [key, document] of Object.entries(documents)) {
    const before = current[key];
    let unchanged = false;
    if (before !== undefined) {
      try {
        unchanged = JSON.stringify(JSON.parse(before)) === JSON.stringify(document);
      } catch {
        unchanged = false;
      }
    }
    if (!unchanged) {
      rendered[key] = stringifyJson(document);
    }
  }
  return rendered;
}

function groupBy<T>(values: T[], key: (value: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const value of values) {
    const id = key(value);
    groups.set(id, [...(groups.get(id) ?? []), value]);
  }
  return groups;
}

function keyOf(providerId: string, modelId: string): string {
  return `${providerId}\0${modelId}`;
}

function tryParseObject(text: string | undefined): Record<string, unknown> | undefined {
  if (!text) {
    return undefined;
  }
  try {
    const parsed = JSON.parse(text) as unknown;
    return isPlainObject(parsed) ? parsed : undefined;
  } catch {
    throw invalid();
  }
}

function invalid(): HttpError {
  return new HttpError(400, ERROR_CODES.nativeConfigInvalid, {
    code: ERROR_CODES.nativeConfigInvalid,
  });
}

function conflict(): HttpError {
  return new HttpError(409, ERROR_CODES.toolModelsConflict, {
    code: ERROR_CODES.toolModelsConflict,
  });
}
