import { z } from 'zod';
import type { HarnessId } from './harnesses';
import {
  connectionProtocols,
  FAVORITE_PROTOCOL_SUPPORT,
  type FavoriteConnection,
  type FavoriteInput,
  type FavoriteProtocol,
  favoriteProtocolSchema,
  modelFactsSchema,
  pickProtocolForHarness,
  syncConnectionProtocols,
} from './model-favorites';

/**
 * Curated provider presets for the favorite editor (spec: favorite-editor-ux §6.1).
 * Pure data — no credentials, no runtime inference. `defaultFacts` and per-model `facts`
 * are human-maintained declarations that become ordinary template values once chosen.
 */
export const providerPresetSchema = z.object({
  /** Stable identifier, e.g. 'deepseek'; also the `favorites.presets.<id>` name key. */
  id: z.string().min(1),
  nameKey: z.string().min(1),
  getKeyUrl: z.url().optional(),
  /** Protocols available across the preset; each endpoint declares its own protocol. */
  protocols: z.array(favoriteProtocolSchema).min(1),
  endpoints: z
    .array(z.object({ key: z.string().min(1), baseUrl: z.url(), protocol: favoriteProtocolSchema }))
    .min(1),
  defaultFacts: modelFactsSchema.optional(),
  modelCatalog: z
    .array(z.object({ requestModelId: z.string().min(1), facts: modelFactsSchema.optional() }))
    .optional(),
});
export type ProviderPreset = z.infer<typeof providerPresetSchema>;

export const PROVIDER_PRESETS: ProviderPreset[] = z.array(providerPresetSchema).parse([
  {
    id: 'deepseek',
    getKeyUrl: 'https://api-docs.deepseek.com/',
    nameKey: 'favorites.presets.deepseek',
    protocols: ['openai-chat', 'anthropic-messages'],
    endpoints: [
      { key: 'main', baseUrl: 'https://api.deepseek.com/v1', protocol: 'openai-chat' },
      {
        key: 'anthropic',
        baseUrl: 'https://api.deepseek.com/anthropic',
        protocol: 'anthropic-messages',
      },
    ],
    modelCatalog: [
      {
        // deepseek-chat / deepseek-reasoner were retired on 2026-07-24; both current
        // tiers support thinking and non-thinking modes. 1M context, 384K max output:
        // https://api-docs.deepseek.com/quick_start/pricing
        requestModelId: 'deepseek-flash',
        facts: { contextWindow: 1000000, maxOutputTokens: 384000, reasoningSupported: true },
      },
      {
        requestModelId: 'deepseek-v4-pro',
        facts: { contextWindow: 1000000, maxOutputTokens: 384000, reasoningSupported: true },
      },
    ],
  },
  {
    id: 'zhipu',
    getKeyUrl: 'https://docs.bigmodel.cn/cn/guide/start/quick-start',
    nameKey: 'favorites.presets.zhipu',
    protocols: ['openai-chat', 'anthropic-messages'],
    endpoints: [
      { key: 'main', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', protocol: 'openai-chat' },
      {
        key: 'anthropic',
        baseUrl: 'https://open.bigmodel.cn/api/anthropic',
        protocol: 'anthropic-messages',
      },
    ],
    modelCatalog: [
      {
        requestModelId: 'glm-4.6',
        facts: { contextWindow: 200000, maxOutputTokens: 8192, reasoningSupported: true },
      },
      {
        requestModelId: 'glm-4.5-air',
        facts: { contextWindow: 128000, maxOutputTokens: 8192 },
      },
    ],
  },
  {
    id: 'kimi',
    getKeyUrl: 'https://platform.kimi.com/docs/get-api-key',
    nameKey: 'favorites.presets.kimi',
    protocols: ['openai-chat', 'anthropic-messages'],
    endpoints: [
      { key: 'openai', baseUrl: 'https://api.moonshot.cn/v1', protocol: 'openai-chat' },
      {
        key: 'anthropic',
        baseUrl: 'https://api.moonshot.cn/anthropic',
        protocol: 'anthropic-messages',
      },
    ],
    modelCatalog: [
      {
        requestModelId: 'kimi-k2-0905-preview',
        facts: { contextWindow: 262144, maxOutputTokens: 8192 },
      },
      {
        requestModelId: 'kimi-k2-thinking',
        facts: { contextWindow: 262144, maxOutputTokens: 8192, reasoningSupported: true },
      },
    ],
  },
  {
    id: 'minimax',
    getKeyUrl: 'https://platform.minimaxi.com/docs/guides/quickstart-preparation',
    nameKey: 'favorites.presets.minimax',
    protocols: ['openai-chat', 'anthropic-messages'],
    endpoints: [
      { key: 'openai', baseUrl: 'https://api.minimaxi.com/v1', protocol: 'openai-chat' },
      {
        key: 'anthropic',
        baseUrl: 'https://api.minimaxi.com/anthropic',
        protocol: 'anthropic-messages',
      },
    ],
    modelCatalog: [
      {
        requestModelId: 'MiniMax-M2',
        facts: { contextWindow: 204800, maxOutputTokens: 8192, reasoningSupported: true },
      },
    ],
  },
  {
    id: 'qwen',
    getKeyUrl: 'https://help.aliyun.com/zh/model-studio/get-api-key',
    nameKey: 'favorites.presets.qwen',
    protocols: ['openai-chat'],
    endpoints: [
      {
        key: 'main',
        baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
        protocol: 'openai-chat',
      },
    ],
    modelCatalog: [
      {
        requestModelId: 'qwen3-max',
        facts: { contextWindow: 262144, maxOutputTokens: 8192 },
      },
      {
        requestModelId: 'qwen3-coder-plus',
        facts: { contextWindow: 1000000, maxOutputTokens: 8192 },
      },
    ],
  },
  {
    id: 'siliconflow',
    getKeyUrl: 'https://docs.siliconflow.cn/docs/userguide/quickstart',
    nameKey: 'favorites.presets.siliconflow',
    protocols: ['openai-chat'],
    endpoints: [{ key: 'main', baseUrl: 'https://api.siliconflow.cn/v1', protocol: 'openai-chat' }],
    modelCatalog: [
      { requestModelId: 'deepseek-ai/DeepSeek-V3.2' },
      { requestModelId: 'Qwen/Qwen3-235B-A22B' },
    ],
  },
  {
    id: 'openrouter',
    getKeyUrl: 'https://openrouter.ai/docs/quickstart',
    nameKey: 'favorites.presets.openrouter',
    protocols: ['openai-chat'],
    endpoints: [{ key: 'main', baseUrl: 'https://openrouter.ai/api/v1', protocol: 'openai-chat' }],
  },
  {
    id: 'openai',
    getKeyUrl: 'https://developers.openai.com/api/docs/quickstart',
    nameKey: 'favorites.presets.openai',
    protocols: ['openai-responses'],
    endpoints: [
      { key: 'main', baseUrl: 'https://api.openai.com/v1', protocol: 'openai-responses' },
    ],
    modelCatalog: [
      {
        requestModelId: 'gpt-5',
        // https://developers.openai.com/api/docs/models/gpt-5
        facts: {
          contextWindow: 400000,
          maxOutputTokens: 128000,
          reasoningSupported: true,
          supportedReasoningEfforts: ['minimal', 'low', 'medium', 'high'],
        },
      },
      {
        requestModelId: 'gpt-5-codex',
        facts: { contextWindow: 400000, maxOutputTokens: 128000, reasoningSupported: true },
      },
    ],
  },
  {
    id: 'anthropic',
    getKeyUrl: 'https://platform.claude.com/docs/en/get-started',
    nameKey: 'favorites.presets.anthropic',
    protocols: ['anthropic-messages'],
    endpoints: [
      { key: 'main', baseUrl: 'https://api.anthropic.com', protocol: 'anthropic-messages' },
    ],
    modelCatalog: [
      {
        requestModelId: 'claude-opus-4-1',
        facts: { contextWindow: 200000, maxOutputTokens: 32000, reasoningSupported: true },
      },
      {
        requestModelId: 'claude-sonnet-4-5',
        facts: { contextWindow: 200000, maxOutputTokens: 64000, reasoningSupported: true },
      },
      {
        requestModelId: 'claude-haiku-4-5',
        facts: { contextWindow: 200000, maxOutputTokens: 64000 },
      },
    ],
  },
]);

export function providerPresetById(id: string): ProviderPreset | undefined {
  return PROVIDER_PRESETS.find((preset) => preset.id === id);
}

export function presetProtocolForUrl(baseUrl: string): FavoriteProtocol | undefined {
  const target = baseUrl.replace(/\/+$/, '');
  return PROVIDER_PRESETS.flatMap((preset) => preset.endpoints).find(
    (endpoint) => endpoint.baseUrl.replace(/\/+$/, '') === target,
  )?.protocol;
}

export type ProviderEndpointLike = {
  id: string;
  endpoints: ReadonlyArray<{ key: string; baseUrl: string }>;
};

function endpointInferredProtocol(endpoint: {
  key: string;
  baseUrl: string;
}): FavoriteProtocol | undefined {
  return (
    presetProtocolForUrl(endpoint.baseUrl) ??
    (endpoint.key === 'anthropic' ? 'anthropic-messages' : undefined)
  );
}

/**
 * All protocols a template connection can speak, including sibling endpoints on the same
 * vault provider (e.g. Zhipu/DeepSeek/Kimi having separate OpenAI and Anthropic URLs).
 */
export function effectiveConnectionProtocols(
  connection: Pick<FavoriteConnection, 'protocol' | 'protocols'>,
  provider?: ProviderEndpointLike,
): FavoriteProtocol[] {
  const protocols = new Set<FavoriteProtocol>(connectionProtocols(connection));
  for (const endpoint of provider?.endpoints ?? []) {
    const inferred = endpointInferredProtocol(endpoint);
    if (inferred) {
      protocols.add(inferred);
    }
  }
  return [...protocols];
}

/**
 * Resolve the protocol and vault endpoint key for a specific harness, falling back to a
 * compatible sibling endpoint on the same provider when the provider splits protocols by URL.
 */
export function resolveConnectionForHarness(
  connection: Pick<FavoriteConnection, 'endpointKey' | 'protocol' | 'protocols'>,
  harness: HarnessId,
  provider?: ProviderEndpointLike,
): { protocol: FavoriteProtocol | undefined; endpointKey: string } {
  const direct = pickProtocolForHarness(connection, harness);
  if (direct) {
    return { protocol: direct, endpointKey: connection.endpointKey };
  }
  const supported = FAVORITE_PROTOCOL_SUPPORT[harness];
  for (const endpoint of provider?.endpoints ?? []) {
    const inferred = endpointInferredProtocol(endpoint);
    if (inferred && (supported as readonly FavoriteProtocol[]).includes(inferred)) {
      return { protocol: inferred, endpointKey: endpoint.key };
    }
  }
  return { protocol: undefined, endpointKey: connection.endpointKey };
}

/**
 * Return a view of `favorite` whose connections have their `endpointKey` and `protocols`
 * resolved for `harness` using sibling endpoints on the same vault provider when needed.
 */
export function resolveFavoriteForHarness<T extends FavoriteInput>(
  favorite: T,
  harness: HarnessId,
  providers?: ReadonlyArray<ProviderEndpointLike>,
): T {
  if (!providers?.length) {
    return favorite;
  }
  let changed = false;
  const connections = favorite.connections.map((entry) => {
    const provider = providers.find((candidate) => candidate.id === entry.providerId);
    const resolved = resolveConnectionForHarness(entry, harness, provider);
    if (!resolved.protocol || resolved.endpointKey === entry.endpointKey) {
      return entry;
    }
    changed = true;
    return {
      ...entry,
      endpointKey: resolved.endpointKey,
      ...syncConnectionProtocols([resolved.protocol]),
    };
  });
  return changed ? { ...favorite, connections } : favorite;
}

export type HarnessPreset = {
  id: string;
  nameKey: string;
  baseUrl: string;
  model?: string;
  extras?: Record<string, string>;
};

const HARNESS_PROTOCOL_PREFERENCE: Record<HarnessId, readonly FavoriteProtocol[]> = {
  claude: ['anthropic-messages'],
  'claude-desktop': ['anthropic-messages'],
  codex: ['openai-responses', 'openai-chat'],
  kimi: ['openai-chat', 'openai-responses', 'anthropic-messages'],
  pi: ['openai-responses', 'openai-chat', 'anthropic-messages'],
  dsh: ['openai-responses', 'openai-chat', 'anthropic-messages'],
};

/**
 * Projects curated {@link PROVIDER_PRESETS} onto a single harness's profile form so quick-fill
 * buttons and template creation share one canonical preset catalog.
 */
export function harnessPresets(harnessId: HarnessId): HarnessPreset[] {
  const preferred = HARNESS_PROTOCOL_PREFERENCE[harnessId];
  const items: HarnessPreset[] = [];

  for (const preset of PROVIDER_PRESETS) {
    if (harnessId === 'claude-desktop' && preset.id !== 'anthropic') {
      continue;
    }
    const endpoint = preferred
      .map((protocol) => preset.endpoints.find((candidate) => candidate.protocol === protocol))
      .find((candidate) => candidate !== undefined);
    if (!endpoint) {
      continue;
    }
    const model = preset.modelCatalog?.[0]?.requestModelId;
    const extras = harnessPresetExtras(harnessId, preset.id, endpoint.protocol);
    items.push({
      id: preset.id,
      nameKey: preset.nameKey,
      baseUrl: endpoint.baseUrl,
      ...(model ? { model } : {}),
      ...(extras ? { extras } : {}),
    });
  }

  return items;
}

function harnessPresetExtras(
  harnessId: HarnessId,
  presetId: string,
  protocol: FavoriteProtocol,
): Record<string, string> | undefined {
  if (harnessId === 'claude-desktop') {
    return { authScheme: 'x-api-key' };
  }
  if (harnessId === 'kimi') {
    if (presetId === 'kimi') {
      return { providerType: 'kimi' };
    }
    return {
      providerType:
        protocol === 'anthropic-messages'
          ? 'anthropic'
          : protocol === 'openai-responses'
            ? 'openai_responses'
            : 'openai_legacy',
    };
  }
  if (harnessId === 'pi' || harnessId === 'dsh') {
    return {
      api:
        protocol === 'anthropic-messages'
          ? 'anthropic-messages'
          : protocol === 'openai-responses'
            ? 'openai-responses'
            : 'openai-completions',
    };
  }
  return undefined;
}
