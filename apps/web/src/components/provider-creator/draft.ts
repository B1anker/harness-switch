import type {
  CreateProviderRequest,
  ProviderEndpointRequest,
  ProviderPreset,
  ProviderPublic,
  UpdateProviderRequest,
} from '@seaveyon/harness-switch-shared';
import { LIMITS } from '@seaveyon/harness-switch-shared';
import type { MessageLine } from '@/lib/messages';

export type EndpointDraft = {
  key: string;
  baseUrl: string;
  label: string;
};

export type EndpointFieldErrors = {
  key?: MessageLine;
  baseUrl?: MessageLine;
};

export type ProviderDraftErrors = {
  name?: MessageLine;
  apiKey?: MessageLine;
  /** Keyed by the position of the endpoint row. */
  endpoints: Record<number, EndpointFieldErrors>;
};

export type ProviderDraft = {
  name: string;
  /**
   * Where the name came from. A preset fill may be replaced by the next pick and an
   * automatic one by the next change; a name the user typed is never touched. Absent
   * while the name is blank.
   */
  nameOrigin?: 'preset' | 'user';
  apiKey: string;
  notes: string;
  endpoints: EndpointDraft[];
  /** Key of the endpoint a caller binds to. The first endpoint stands in when unset or gone. */
  primary: string;
};

export function emptyProviderDraft(baseUrl = ''): ProviderDraft {
  return {
    name: '',
    apiKey: '',
    notes: '',
    endpoints: baseUrl ? [{ key: 'main', baseUrl, label: '' }] : [],
    primary: baseUrl ? 'main' : '',
  };
}

export function draftFromEntry(entry: ProviderPublic): ProviderDraft {
  return {
    name: entry.name,
    nameOrigin: 'user',
    // The server never returns key material, so an edit starts from an empty field.
    apiKey: '',
    notes: entry.notes ?? '',
    endpoints: entry.endpoints.map(({ key, baseUrl, label }) => ({ key, baseUrl, label })),
    primary: entry.endpoints[0]?.key ?? '',
  };
}

/** The endpoint a caller should bind to, whichever way the draft was edited since. */
export function primaryEndpoint(draft: ProviderDraft): EndpointDraft | undefined {
  return draft.endpoints.find((endpoint) => endpoint.key === draft.primary) ?? draft.endpoints[0];
}

const normalizedUrl = (url: string) => url.replace(/\/+$/, '');

/**
 * Fills the draft from a preset: its display name unless the user typed one, and every
 * endpoint it declares, so one key serves each protocol that speaks it.
 */
export function applyPreset(
  draft: ProviderDraft,
  preset: ProviderPreset,
  options: { name: string; preferredBaseUrl?: string },
): ProviderDraft {
  const preferred =
    preset.endpoints.find(
      (endpoint) =>
        normalizedUrl(endpoint.baseUrl) === normalizedUrl(options.preferredBaseUrl ?? ''),
    ) ?? preset.endpoints[0];
  return {
    ...draft,
    ...(draft.nameOrigin !== 'user' ? { name: options.name, nameOrigin: 'preset' as const } : {}),
    endpoints: preset.endpoints.map((endpoint) => ({
      key: endpoint.key,
      baseUrl: endpoint.baseUrl,
      label: '',
    })),
    primary: preferred?.key ?? '',
  };
}

export function normalizeEndpoints(endpoints: EndpointDraft[]): ProviderEndpointRequest[] {
  return endpoints.map((endpoint) => ({
    key: endpoint.key.trim(),
    label: endpoint.label.trim(),
    baseUrl: endpoint.baseUrl.trim(),
  }));
}

/** Endpoint ids are referenced by profiles and templates, so an unusable one is refused. */
export function validateEndpoints(endpoints: EndpointDraft[]): Record<number, EndpointFieldErrors> {
  const normalized = normalizeEndpoints(endpoints);
  const keyCounts = new Map<string, number>();
  for (const { key } of normalized) {
    if (key) {
      keyCounts.set(key, (keyCounts.get(key) ?? 0) + 1);
    }
  }
  return Object.fromEntries(
    normalized.flatMap((endpoint, index) => {
      const errors: EndpointFieldErrors = {};
      if (!endpoint.key) {
        errors.key = { key: 'vault.error.endpointKeyRequired' };
      } else if (
        endpoint.key.includes('/') ||
        endpoint.key.includes('\\') ||
        endpoint.key.length > LIMITS.endpointKey
      ) {
        errors.key = { key: 'vault.error.endpointKeyInvalid', params: { max: LIMITS.endpointKey } };
      } else if ((keyCounts.get(endpoint.key) ?? 0) > 1) {
        errors.key = { key: 'vault.error.endpointKeyDuplicate' };
      }
      if (!endpoint.baseUrl) {
        errors.baseUrl = { key: 'vault.error.endpointUrlRequired' };
      }
      return Object.keys(errors).length > 0 ? [[index, errors] as const] : [];
    }),
  );
}

/** An edit may leave the key blank to keep the stored one; a new entry cannot. */
export function validateProviderDraft(
  draft: ProviderDraft,
  options: { requireApiKey: boolean },
): ProviderDraftErrors {
  return {
    ...(!draft.name.trim() ? { name: { key: 'vault.error.nameRequired' } } : {}),
    ...(options.requireApiKey && !draft.apiKey.trim()
      ? { apiKey: { key: 'vault.error.apiKeyRequired' } }
      : {}),
    endpoints: validateEndpoints(draft.endpoints),
  };
}

export function hasProviderDraftErrors(errors: ProviderDraftErrors): boolean {
  return !!errors.name || !!errors.apiKey || Object.keys(errors.endpoints).length > 0;
}

export function toCreateRequest(draft: ProviderDraft): CreateProviderRequest {
  return {
    name: draft.name.trim(),
    apiKey: draft.apiKey.trim(),
    endpoints: normalizeEndpoints(draft.endpoints),
    notes: draft.notes.trim() || undefined,
  };
}

/** The same draft as an update: a blank key is left out so the stored one is kept. */
export function toUpdateRequest(draft: ProviderDraft): UpdateProviderRequest {
  const request = toCreateRequest(draft);
  return {
    name: request.name,
    ...(request.apiKey ? { apiKey: request.apiKey } : {}),
    endpoints: request.endpoints,
    notes: request.notes,
  };
}

/**
 * A readable name for a custom address: its hostname without the generic leading labels,
 * e.g. `api.example.com` becomes `example.com`. Only a starting point, since the name
 * field stays editable.
 */
export function providerNameFromUrl(baseUrl: string): string {
  let hostname: string;
  try {
    hostname = new URL(baseUrl.trim()).hostname;
  } catch {
    return '';
  }
  const labels = hostname.replace(/^www\./, '').split('.');
  const isAddress = labels.length === 1 || /^\d+$/.test(labels.at(-1) ?? '');
  if (isAddress) {
    return labels.join('.');
  }
  // A two-letter suffix under a short second label (`example.co.uk`) belongs to the same name.
  const sharedSuffix =
    (labels.at(-1)?.length ?? 0) <= 2 && (labels.at(-2)?.length ?? 0) <= 3 && labels.length >= 3;
  return labels.slice(sharedSuffix ? -3 : -2).join('.');
}
