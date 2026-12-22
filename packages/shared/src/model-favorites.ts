import { z } from 'zod';
import { type MessageParams } from './errors';
import { HARNESS_IDS, type HarnessId } from './harnesses';

export const favoriteProtocolSchema = z.enum([
  'openai-chat',
  'openai-responses',
  'anthropic-messages',
]);
export type FavoriteProtocol = z.infer<typeof favoriteProtocolSchema>;
/** Which wire protocols each tool can consume from a template connection. */
export const FAVORITE_PROTOCOL_SUPPORT = {
  claude: ['anthropic-messages'],
  'claude-desktop': ['anthropic-messages'],
  codex: ['openai-responses'],
  kimi: ['openai-chat', 'openai-responses', 'anthropic-messages'],
  pi: ['openai-chat', 'openai-responses', 'anthropic-messages'],
  dsh: ['openai-chat', 'openai-responses', 'anthropic-messages'],
} as const satisfies Record<HarnessId, readonly FavoriteProtocol[]>;
export const favoriteEffortSchema = z.enum([
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra',
]);
const capacity = z.number().int().positive().max(100_000_000);
const efforts = z
  .array(favoriteEffortSchema)
  .max(8)
  .refine((values) => new Set(values).size === values.length);
export const modelFactsSchema = z.object({
  contextWindow: capacity.optional(),
  maxOutputTokens: capacity.optional(),
  reasoningSupported: z.boolean().optional(),
  supportedReasoningEfforts: efforts.optional(),
});
const preferencesSchema = z.object({ reasoningEffort: favoriteEffortSchema.optional() });

/** Prefer `protocols`; lift legacy single `protocol` so old templates keep loading. */
export function connectionProtocols(
  connection: Pick<
    { protocol?: FavoriteProtocol; protocols?: FavoriteProtocol[] },
    'protocol' | 'protocols'
  >,
): FavoriteProtocol[] {
  if (connection.protocols?.length) {
    return [...new Set(connection.protocols)];
  }
  return connection.protocol ? [connection.protocol] : [];
}

/** Keep `protocol` (primary) and `protocols` in lockstep for writers and older readers. */
export function syncConnectionProtocols(protocols: readonly FavoriteProtocol[]): {
  protocol: FavoriteProtocol;
  protocols: FavoriteProtocol[];
} {
  const unique = [...new Set(protocols)];
  if (!unique.length) {
    throw new Error('connection requires at least one protocol');
  }
  return { protocols: unique, protocol: unique[0]! };
}

export function pickProtocolForHarness(
  connection: Pick<
    { protocol?: FavoriteProtocol; protocols?: FavoriteProtocol[] },
    'protocol' | 'protocols'
  >,
  harness: HarnessId,
): FavoriteProtocol | undefined {
  const available = new Set(connectionProtocols(connection));
  return FAVORITE_PROTOCOL_SUPPORT[harness].find((protocol) => available.has(protocol));
}

export const favoriteConnectionFieldsSchema = z.object({
  id: z.uuid(),
  groupId: z.uuid().optional(),
  label: z.string().trim().min(1).max(120),
  providerId: z.string().min(1).max(120),
  endpointKey: z.string().min(1).max(60),
  protocol: favoriteProtocolSchema.optional(),
  protocols: z.array(favoriteProtocolSchema).min(1).max(3).optional(),
  requestModelId: z.string().trim().min(1).max(120),
  factOverrides: z
    .object({
      contextWindow: capacity.nullable().optional(),
      maxOutputTokens: capacity.nullable().optional(),
      reasoningSupported: z.boolean().nullable().optional(),
      supportedReasoningEfforts: efforts.nullable().optional(),
    })
    .default({}),
  preferenceOverrides: z
    .object({ reasoningEffort: favoriteEffortSchema.nullable().optional() })
    .default({}),
});

export const favoriteConnectionSchema = favoriteConnectionFieldsSchema
  .superRefine((value, ctx) => {
    if (!connectionProtocols(value).length) {
      ctx.addIssue({ code: 'custom', path: ['protocols'], message: 'favoriteInvalidFacts' });
    }
  })
  .transform((value) => {
    const synced = syncConnectionProtocols(connectionProtocols(value));
    return { ...value, ...synced };
  });
const toolBindingSchema = z.object({
  connectionId: z.uuid().optional(),
  modelIds: z.array(z.uuid()).max(50).optional(),
  defaultModelId: z.uuid().optional(),
  mode: z.enum(['default', 'tiers']).optional(),
  tiers: z
    .object({ opus: z.uuid().optional(), sonnet: z.uuid().optional(), haiku: z.uuid().optional() })
    .optional(),
  reasoningEffort: favoriteEffortSchema.optional(),
});
const favoriteFields = z.object({
  name: z.string().trim().min(1).max(120),
  notes: z.string().max(4096).default(''),
  defaults: modelFactsSchema.default({}),
  preferences: preferencesSchema.default({}),
  connections: z.array(favoriteConnectionSchema).max(50).default([]),
  defaultConnectionId: z.uuid().optional(),
  toolBindings: z.partialRecord(z.enum(HARNESS_IDS), toolBindingSchema).optional(),
});
export type ModelFacts = z.infer<typeof modelFactsSchema>;
export type FavoriteConnection = z.infer<typeof favoriteConnectionSchema>;
export type FavoriteInput = z.infer<typeof favoriteFields>;

export function remapFavoriteConnections<T extends FavoriteInput>(
  favorite: T,
  createId: (id: string) => string,
): T {
  const ids = new Map<string, string>();
  const map = (id: string) => {
    const value = ids.get(id) ?? createId(id);
    ids.set(id, value);
    return value;
  };
  return {
    ...favorite,
    defaultConnectionId: favorite.defaultConnectionId
      ? map(favorite.defaultConnectionId)
      : undefined,
    connections: favorite.connections.map((connection) => ({
      ...connection,
      id: map(connection.id),
      groupId: connection.groupId ? map(connection.groupId) : undefined,
    })),
    toolBindings: favorite.toolBindings
      ? Object.fromEntries(
          Object.entries(favorite.toolBindings).map(([tool, binding]) => [
            tool,
            {
              ...binding,
              connectionId: binding.connectionId ? map(binding.connectionId) : undefined,
              defaultModelId: binding.defaultModelId ? map(binding.defaultModelId) : undefined,
              modelIds: binding.modelIds?.map(map),
              tiers: binding.tiers
                ? Object.fromEntries(
                    Object.entries(binding.tiers).map(([tier, id]) => [
                      tier,
                      id ? map(id) : undefined,
                    ]),
                  )
                : undefined,
            },
          ]),
        )
      : undefined,
  };
}
export type ResolvedFavorite = {
  facts: ModelFacts;
  preferences: z.infer<typeof preferencesSchema>;
  sources: Record<string, 'favorite' | 'connection' | 'unknown'>;
};

export function resolveFavorite(
  favorite: Pick<FavoriteInput, 'defaults' | 'preferences'>,
  connection: FavoriteConnection,
): ResolvedFavorite {
  const facts = { ...favorite.defaults };
  const sources: ResolvedFavorite['sources'] = {};
  for (const field of Object.keys(modelFactsSchema.shape) as Array<keyof ModelFacts>) {
    const override = connection.factOverrides[field];
    if (override === null) {
      delete facts[field];
    } else if (override !== undefined) {
      Object.assign(facts, { [field]: override });
    }
    sources[field] =
      override === null
        ? 'unknown'
        : override !== undefined
          ? 'connection'
          : facts[field] !== undefined
            ? 'favorite'
            : 'unknown';
  }
  const effort = connection.preferenceOverrides.reasoningEffort;
  const preferences =
    effort === null
      ? {}
      : effort === undefined
        ? { ...favorite.preferences }
        : { reasoningEffort: effort };
  sources.reasoningEffort =
    effort === null
      ? 'unknown'
      : effort !== undefined
        ? 'connection'
        : preferences.reasoningEffort
          ? 'favorite'
          : 'unknown';
  return { facts, preferences, sources };
}

function validateFavorite(value: FavoriteInput, ctx: z.RefinementCtx): void {
  const identities = new Set<string>();
  const ids = new Set<string>();
  const check = (
    facts: ModelFacts,
    preferences: ResolvedFavorite['preferences'],
    path: (string | number)[],
  ) => {
    const effort = preferences.reasoningEffort;
    if (
      (facts.reasoningSupported === false &&
        ((facts.supportedReasoningEfforts?.length ?? 0) > 0 || (effort && effort !== 'none'))) ||
      (effort &&
        facts.supportedReasoningEfforts &&
        !facts.supportedReasoningEfforts.includes(effort))
    ) {
      ctx.addIssue({ code: 'custom', path, message: 'favoriteInvalidFacts' });
    }
  };
  check(value.defaults, value.preferences, ['defaults']);
  value.connections.forEach((connection, index) => {
    const identity = JSON.stringify([
      connection.providerId,
      connection.endpointKey,
      [...connectionProtocols(connection)].slice().sort(),
      connection.requestModelId,
    ]);
    if (identities.has(identity) || ids.has(connection.id)) {
      ctx.addIssue({
        code: 'custom',
        path: ['connections', index],
        message: 'favoriteDuplicateConnection',
      });
    }
    identities.add(identity);
    ids.add(connection.id);
    const resolved = resolveFavorite(value, connection);
    check(resolved.facts, resolved.preferences, ['connections', index]);
  });
  if (value.defaultConnectionId && !ids.has(value.defaultConnectionId)) {
    ctx.addIssue({
      code: 'custom',
      path: ['defaultConnectionId'],
      message: 'favoriteDefaultRequired',
    });
  }
  const groups = new Map<string, FavoriteConnection>();
  for (const connection of value.connections) {
    const key = connection.groupId ?? connection.id;
    const first = groups.get(key);
    if (
      first &&
      (['providerId', 'endpointKey', 'label'].some(
        (field) =>
          first[field as keyof FavoriteConnection] !==
          connection[field as keyof FavoriteConnection],
      ) ||
        [...connectionProtocols(first)].slice().sort().join('\0') !==
          [...connectionProtocols(connection)].slice().sort().join('\0'))
    ) {
      ctx.addIssue({ code: 'custom', path: ['connections'], message: 'favoriteInvalidGroup' });
    }
    groups.set(key, connection);
  }
  for (const [harness, binding] of Object.entries(value.toolBindings ?? {})) {
    const defaultModel = value.connections.find((entry) => entry.id === value.defaultConnectionId);
    const effectiveDefault = value.connections.find(
      (entry) => entry.id === (binding.defaultModelId ?? value.defaultConnectionId),
    );
    if (binding.reasoningEffort && effectiveDefault) {
      check(
        resolveFavorite(value, effectiveDefault).facts,
        { reasoningEffort: binding.reasoningEffort },
        ['toolBindings', harness],
      );
    }
    const selected = binding.connectionId ? groups.get(binding.connectionId) : defaultModel;
    const isTiers = harness === 'claude' && binding.mode === 'tiers';
    const references = [
      binding.defaultModelId,
      ...(binding.modelIds ?? []),
      ...Object.values(binding.tiers ?? {}),
    ].filter((id): id is string => !!id);
    if (
      (binding.connectionId && !selected) ||
      (isTiers &&
        ['opus', 'sonnet', 'haiku'].some(
          (tier) => !binding.tiers?.[tier as keyof NonNullable<typeof binding.tiers>],
        )) ||
      references.some((id) => {
        const model = value.connections.find((entry) => entry.id === id);
        return (
          !model ||
          (selected && isTiers && (model.groupId ?? model.id) !== (selected.groupId ?? selected.id))
        );
      }) ||
      (binding.modelIds && new Set(binding.modelIds).size !== binding.modelIds.length)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['toolBindings', harness],
        message: 'favoriteInvalidBinding',
      });
    }
  }
}
export const createFavoriteRequestSchema = favoriteFields.superRefine(validateFavorite);
export const modelFavoriteSchema = favoriteFields
  .extend({
    id: z.uuid(),
    revision: z.number().int().positive(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .superRefine(validateFavorite);
export type ModelFavorite = z.infer<typeof modelFavoriteSchema>;

/** The single model list used by collection editors, apply previews and template updates. */
export function favoriteToolModelConnections(
  favorite: FavoriteInput,
  harness: HarnessId,
): FavoriteConnection[] {
  const binding = favorite.toolBindings?.[harness];
  const preferredId = binding?.defaultModelId ?? favorite.defaultConnectionId;
  const selected = favorite.connections.filter(
    (entry) =>
      entry.requestModelId &&
      pickProtocolForHarness(entry, harness) &&
      (!binding?.connectionId || (entry.groupId ?? entry.id) === binding.connectionId) &&
      (!binding?.modelIds || binding.modelIds.includes(entry.id)),
  );
  const collapsed = new Map<string, FavoriteConnection>();
  for (const entry of selected) {
    const key = `${entry.providerId}\0${entry.endpointKey}\0${entry.requestModelId}`;
    if (!collapsed.has(key) || entry.id === preferredId) {
      collapsed.set(key, entry);
    }
  }
  return [...collapsed.values()];
}

export type FavoriteProviderGroup = {
  groupId: string;
  label: string;
  connections: FavoriteConnection[];
  defaultConnectionId: string;
};

/**
 * Group a tool's selected connections by provider/endpoint group so single-endpoint tools
 * (Claude Code, Claude Desktop, Codex) can create or update one profile per provider.
 */
export function favoriteProviderGroups(
  favorite: FavoriteInput,
  harness: HarnessId,
): FavoriteProviderGroup[] {
  const binding = favorite.toolBindings?.[harness];
  const preferredId = binding?.defaultModelId ?? favorite.defaultConnectionId;
  const groups = new Map<string, FavoriteConnection[]>();
  for (const entry of favoriteToolModelConnections(favorite, harness)) {
    const groupId = entry.groupId ?? entry.id;
    const list = groups.get(groupId) ?? [];
    list.push(entry);
    groups.set(groupId, list);
  }
  return [...groups.entries()].map(([groupId, connections]) => {
    const preferred = connections.find((entry) => entry.id === preferredId);
    return {
      groupId,
      label: connections[0]!.label,
      connections,
      defaultConnectionId: (preferred ?? connections[0]!).id,
    };
  });
}
export const favoriteStoreSchema = z
  .object({ schemaVersion: z.literal(1), favorites: z.array(modelFavoriteSchema).max(1000) })
  .refine(
    (value) =>
      new Set(value.favorites.map((favorite) => favorite.id)).size === value.favorites.length,
  );
const overwriteRemapFields = z.object({
  harness: z.enum(HARNESS_IDS),
  fromConnectionId: z.uuid(),
  resolution: z.enum(['auto', 'chosen']),
  connectionId: z.uuid(),
  overwriteDiverged: z.boolean().default(false),
  ignorePreference: z.boolean().default(false),
  allowAuthOverwrite: z.boolean().optional(),
});
const overwriteReferenceFields = [
  { profile: z.string().trim().min(1).max(120), itemId: z.never().optional() },
  { itemId: z.uuid(), profile: z.never().optional() },
] as const;
export const overwriteRemapSchema = z.union([
  overwriteRemapFields.extend(overwriteReferenceFields[0]),
  overwriteRemapFields.extend(overwriteReferenceFields[1]),
]);
export type OverwriteRemap = z.infer<typeof overwriteRemapSchema>;
export type OverwriteReferenceId = Pick<OverwriteRemap, 'harness'> &
  ({ profile: string; itemId?: never } | { itemId: string; profile?: never });

export function overwriteReferenceKey(ref: OverwriteReferenceId): string {
  return ref.profile === undefined
    ? `${ref.harness}/item/${ref.itemId}`
    : `${ref.harness}/profile/${ref.profile}`;
}

export const updateFavoriteRequestSchema = z.object({
  name: favoriteFields.shape.name.optional(),
  notes: z.string().max(4096).optional(),
  defaults: modelFactsSchema.optional(),
  preferences: preferencesSchema.optional(),
  connections: z.array(favoriteConnectionSchema).max(50).optional(),
  defaultConnectionId: favoriteFields.shape.defaultConnectionId,
  toolBindings: favoriteFields.shape.toolBindings,
  expectedRevision: z.number().int().positive().optional(),
  /**
   * Every overwrite decision must match a reference in the server's preview record.
   */
  connectionRemaps: z.array(overwriteRemapSchema).max(200).optional(),
  overwriteApprovalId: z.uuid().optional(),
});
export const favoriteRevisionRequestSchema = z.object({
  expectedRevision: z.number().int().positive().optional(),
});
export type UpdateFavoriteRequest = z.infer<typeof updateFavoriteRequestSchema>;

export const overwritePreviewRequestSchema = z.object({
  expectedRevision: z.number().int().positive(),
  draft: createFavoriteRequestSchema,
  remaps: z.array(overwriteRemapSchema).max(200).default([]),
});
export type OverwritePreviewRequest = z.infer<typeof overwritePreviewRequestSchema>;

export type OverwriteAffected = OverwriteReferenceId & {
  inUse: boolean;
  collectionManaged: boolean;
  /** Harness × template binding shown as one configuration in the overwrite dialog. */
  collectionId?: string;
  from: {
    connectionId: string;
    providerId: string;
    endpointKey: string;
    requestModelId: string;
  };
  resolution: 'auto' | 'chosen' | 'none';
  connectionId?: string;
};

/**
 * The read-only overwrite preview plus its server-side approval record binding. The
 * record (never returned) holds the resolved template and per-item state hashes, so the
 * confirm can prove nothing changed between what the user saw and what will be written.
 */
export type OverwritePreview = {
  id: string;
  expiresAt: string;
  favoriteRevision: number;
  resolvedFavorite: ModelFavorite;
  affected: OverwriteAffected[];
  items: FavoritePlanItem[];
  blockers: Array<{
    code: string;
    data?: MessageParams;
    harness?: HarnessId;
    profile?: string;
    model?: string;
    otherModel?: string;
  }>;
};
const ownedExtraSchema = z.enum([
  'api',
  'providerType',
  'contextWindow',
  'maxContextSize',
  'maxTokens',
  'reasoning',
  'reasoningEfforts',
  'reasoningEffort',
  'effortLevel',
  'opusModel',
  'sonnetModel',
  'haikuModel',
  'modelCatalog',
]);
export const favoriteProjectionSchema = z.object({
  harness: z.enum(HARNESS_IDS),
  model: z.string().max(120),
  providerId: z.string().max(120),
  providerEndpoint: z.string().max(60),
  extras: z.partialRecord(ownedExtraSchema, z.string().max(65536).nullable()),
});
export type FavoriteProjection = z.infer<typeof favoriteProjectionSchema>;
export const modelFavoriteLinkSchema = z.object({
  collectionOverrides: z
    .object({
      factOverrides: favoriteConnectionFieldsSchema.shape.factOverrides,
      preferenceOverrides: favoriteConnectionFieldsSchema.shape.preferenceOverrides,
    })
    .optional(),
  favoriteId: z.uuid(),
  connectionId: z.uuid(),
  appliedRevision: z.number().int().positive(),
  ignoredRevision: z.number().int().positive().optional(),
  projectionVersion: z.number().int().positive(),
  baseline: favoriteProjectionSchema,
});
export type ModelFavoriteLink = z.infer<typeof modelFavoriteLinkSchema>;
export type FavoriteProjectionResult = {
  projectionVersion: number;
  projection: FavoriteProjection;
  ownedFields: string[];
  set: Record<string, string>;
  remove: string[];
  notRepresented: string[];
  rendererDefaults: Record<string, string>;
  warnings: Array<{ code: string; data?: Record<string, string> }>;
  blockers: Array<{ code: string; data?: Record<string, string> }>;
};

export const favoriteCaptureRequestSchema = z.object({
  harness: z.enum(HARNESS_IDS),
  name: z.string().min(1).max(120),
  sourceFingerprint: z.string().length(64),
  favoriteName: z.string().trim().min(1).max(120),
  extractCredential: z.boolean().optional(),
  linkSource: z.boolean().optional(),
});
export const favoriteDetachRequestSchema = z.object({ sourceFingerprint: z.string().length(64) });
export const favoritePlanRequestSchema = z.object({
  favoriteId: z.uuid(),
  expectedRevision: z.number().int().positive(),
  items: z
    .array(
      z.object({
        harness: z.enum(HARNESS_IDS),
        connectionId: z.uuid(),
        profile: z
          .string()
          .trim()
          .min(1)
          .max(120)
          .refine((name) => !/[\\/]/.test(name))
          .optional(),
        existing: z.boolean().default(false),
        mode: z.enum(['save', 'activate']).default('save'),
        overwriteDiverged: z.boolean().default(false),
        allowAuthOverwrite: z.boolean().optional(),
        ignorePreference: z.boolean().default(false),
      }),
    )
    .min(1)
    .max(50 * HARNESS_IDS.length)
    .refine((items) => {
      const seen = new Set<string>();
      const activated = new Set<string>();
      for (const item of items) {
        const key = `${item.harness}\0${item.profile ?? item.connectionId}`;
        if (seen.has(key)) {
          return false;
        }
        seen.add(key);
        if (item.mode === 'activate') {
          if (activated.has(item.harness)) {
            return false;
          }
          activated.add(item.harness);
        }
      }
      return true;
    }),
});
export const favoriteApplyRequestSchema = z.object({ requestId: z.uuid() });
export type FavoritePlanRequest = z.infer<typeof favoritePlanRequestSchema>;
export type FavoritePlanItem = FavoritePlanRequest['items'][number] & {
  preservedFields: string[];
  liveState: string;
  authMode: string;
  profile: string;
  projection: FavoriteProjectionResult;
  resolved: ResolvedFavorite;
  diff: Array<{ field: string; before: string | null; after: string | null }>;
  nativeFiles: Array<{
    key: string;
    changed: boolean;
    before: string | null;
    after: string | null;
  }>;
};
export type FavoritePlan = {
  id: string;
  expiresAt: string;
  favoriteRevision: number;
  items: FavoritePlanItem[];
};
export type FavoriteItemResult = {
  harness: (typeof HARNESS_IDS)[number];
  profile: string;
  status: 'applied' | 'unchanged' | 'failed' | 'skipped';
  operationId?: string;
  code?: string;
};
export type FavoriteOperation = { requestId: string; items: FavoriteItemResult[] };
export const favoriteBackupContextSchema = z.object({
  action: z.enum(['create', 'update', 'delete', 'capture', 'detach', 'apply', 'restore']),
  name: z.string().optional(),
  tools: z.array(z.enum(HARNESS_IDS)).optional(),
});
export type FavoriteBackupContext = z.infer<typeof favoriteBackupContextSchema>;
export const favoriteRestoreRequestSchema = z.object({
  fingerprint: z.string().optional(),
});
export type FavoriteBackupEntry = {
  id: string;
  createdAt: string;
  reason: 'manual' | 'change' | 'apply' | 'restore';
  context?: FavoriteBackupContext;
};
export type FavoriteBackupPreview = {
  id: string;
  fingerprint: string;
  files: Array<{
    key: string;
    path: string;
    action: 'create' | 'replace' | 'delete' | 'unchanged';
  }>;
};
