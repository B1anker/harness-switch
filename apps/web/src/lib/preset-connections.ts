import {
  type FavoriteConnection,
  type FavoriteProtocol,
  type HarnessId,
  type HarnessPreset,
  harnessPresets,
  PROVIDER_PRESETS,
  type ProviderEndpoint,
  type ProviderPreset,
  type ProviderPublic,
} from '@seaveyon/harness-switch-shared';

const normalizedUrl = (url: string) => url.replace(/\/+$/, '');

const PROTOCOL_LABEL_KEYS = {
  'openai-chat': 'openaiChat',
  'openai-responses': 'openaiResponses',
  'anthropic-messages': 'anthropicMessages',
} as const;

/** The catalog key naming a wire protocol, for the forms that list endpoints by protocol. */
export function protocolLabelKey(protocol: FavoriteProtocol): string {
  return `favorites.protocolOptions.${PROTOCOL_LABEL_KEYS[protocol]}`;
}

/** The curated presets that can serve `harnessId`: those declaring one of its protocols. */
export function presetsForHarness(harnessId: HarnessId): ProviderPreset[] {
  const ids = new Set(harnessPresets(harnessId).map((preset) => preset.id));
  return PROVIDER_PRESETS.filter((preset) => ids.has(preset.id));
}

/** The projection of `preset` onto one harness: its address, default model and tool fields. */
export function harnessPresetFor(
  harnessId: HarnessId,
  preset: ProviderPreset,
): HarnessPreset | undefined {
  return harnessPresets(harnessId).find((item) => item.id === preset.id);
}

/**
 * The endpoint of `endpoints` that best serves `harnessId`: the one whose address the
 * harness's presets project onto, else the first. An address no preset knows carries no
 * protocol information, so for those the order the entry was saved in decides.
 */
export function preferredEndpointKey(harnessId: HarnessId, endpoints: ProviderEndpoint[]): string {
  const addresses = new Set(
    harnessPresets(harnessId).map((preset) => normalizedUrl(preset.baseUrl)),
  );
  return (
    endpoints.find((endpoint) => addresses.has(normalizedUrl(endpoint.baseUrl)))?.key ??
    endpoints[0]?.key ??
    ''
  );
}

export function presetProtocolForUrl(baseUrl: string): FavoriteConnection['protocol'] | undefined {
  return PROVIDER_PRESETS.flatMap((preset) => preset.endpoints).find(
    (endpoint) => normalizedUrl(endpoint.baseUrl) === normalizedUrl(baseUrl),
  )?.protocol;
}

/** Keep the chosen endpoint and its protocol together, including multiple saved accounts. */
export function matchPresetConnections(providers: ProviderPublic[], preset: ProviderPreset) {
  return providers.flatMap((provider) =>
    provider.endpoints.flatMap((endpoint) => {
      const match = preset.endpoints.find(
        (candidate) => normalizedUrl(candidate.baseUrl) === normalizedUrl(endpoint.baseUrl),
      );
      return match ? [{ provider, endpointKey: endpoint.key, protocol: match.protocol }] : [];
    }),
  );
}

/** Only exact endpoint and model matches supply declarations; aliases may route elsewhere. */
export function presetFactsForConnection(
  providers: ProviderPublic[],
  providerId: string,
  endpointKey: string,
  model: string,
) {
  const endpoint = providers
    .find((provider) => provider.id === providerId)
    ?.endpoints.find((entry) => entry.key === endpointKey);
  if (!endpoint) {
    return undefined;
  }
  return PROVIDER_PRESETS.find((preset) =>
    preset.endpoints.some(
      (entry) => normalizedUrl(entry.baseUrl) === normalizedUrl(endpoint.baseUrl),
    ),
  )?.modelCatalog?.find((entry) => entry.requestModelId === model)?.facts;
}
