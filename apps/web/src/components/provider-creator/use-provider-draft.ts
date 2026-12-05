import type { ProviderPreset, ProviderPublic } from '@seaveyon/harness-switch-shared';
import { useRef, useState } from 'react';
import { useTranslation } from '@/lib/i18n';
import {
  applyPreset,
  draftFromEntry,
  type EndpointDraft,
  emptyProviderDraft,
  hasProviderDraftErrors,
  type ProviderDraft,
  type ProviderDraftErrors,
  primaryEndpoint,
  toCreateRequest,
  toUpdateRequest,
  validateProviderDraft,
} from './draft';

const NO_ERRORS: ProviderDraftErrors = { endpoints: {} };

export type ProviderDraftOptions = {
  /** null starts a new entry; otherwise the entry being edited. */
  entry: ProviderPublic | null;
  /** A preset applied on mount, as if its button had been clicked. */
  initialPreset?: ProviderPreset;
  /** A first endpoint for a new draft that should start with one. */
  initialBaseUrl?: string;
};

/**
 * The state behind every provider form: the vault editor, the quick-create dialog and the
 * panel inside the profile dialog. Validation and preset filling live here so the three
 * cannot drift apart.
 */
export function useProviderDraft({ entry, initialPreset, initialBaseUrl }: ProviderDraftOptions) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<ProviderDraft>(() => {
    const base = entry ? draftFromEntry(entry) : emptyProviderDraft(initialBaseUrl);
    return initialPreset
      ? applyPreset(base, initialPreset, { name: t(initialPreset.nameKey) })
      : base;
  });
  const [errors, setErrors] = useState<ProviderDraftErrors>(NO_ERRORS);
  const baseline = useRef(JSON.stringify(draft));

  function setName(name: string, origin: 'user' | undefined = 'user') {
    setDraft((current) => ({ ...current, name, nameOrigin: origin }));
    setErrors((current) => (current.name ? { ...current, name: undefined } : current));
  }

  function setApiKey(apiKey: string) {
    setDraft((current) => ({ ...current, apiKey }));
    setErrors((current) => (current.apiKey ? { ...current, apiKey: undefined } : current));
  }

  function updateEndpoint(index: number, changes: Partial<EndpointDraft>) {
    setDraft((current) => ({
      ...current,
      endpoints: current.endpoints.map((endpoint, position) =>
        position === index ? { ...endpoint, ...changes } : endpoint,
      ),
    }));
    const touched = (['key', 'baseUrl'] as const).filter((field) => changes[field] !== undefined);
    setErrors((current) => clearEndpointErrors(current, index, touched));
  }

  /** Adding or removing a row moves the rows after it, so their errors point nowhere now. */
  function setEndpoints(endpoints: EndpointDraft[]) {
    setDraft((current) => ({ ...current, endpoints }));
    setErrors((current) => ({ ...current, endpoints: {} }));
  }

  /** Edits the address a caller will bind to, creating that endpoint when none exists. */
  function setPrimaryBaseUrl(baseUrl: string) {
    setDraft((current) => {
      const target = primaryEndpoint(current);
      if (!target) {
        return { ...current, endpoints: [{ key: 'main', baseUrl, label: '' }], primary: 'main' };
      }
      return {
        ...current,
        endpoints: current.endpoints.map((endpoint) =>
          endpoint === target ? { ...endpoint, baseUrl } : endpoint,
        ),
      };
    });
    setErrors((current) =>
      clearEndpointErrors(
        current,
        draft.endpoints.findIndex((endpoint) => endpoint.key === draft.primary),
        ['baseUrl'],
      ),
    );
  }

  function applyPickedPreset(preset: ProviderPreset, preferredBaseUrl?: string) {
    setDraft((current) =>
      applyPreset(current, preset, { name: t(preset.nameKey), preferredBaseUrl }),
    );
    setErrors(NO_ERRORS);
  }

  /** Back to a blank draft, for a host that has just saved one and holds no reason to keep it. */
  function reset() {
    setDraft(emptyProviderDraft());
    setErrors(NO_ERRORS);
  }

  /** Marks the key missing without a full validation, for a probe that cannot run without it. */
  function flagApiKeyMissing() {
    setErrors((current) => ({ ...current, apiKey: { key: 'vault.error.apiKeyRequired' } }));
  }

  /** Records what is wrong with the draft and says whether it can be saved. */
  function validate(options: { requireApiKey: boolean }): boolean {
    const next = validateProviderDraft(draft, options);
    setErrors(next);
    return !hasProviderDraftErrors(next);
  }

  return {
    draft,
    errors,
    isEdit: entry !== null,
    dirty: JSON.stringify(draft) !== baseline.current,
    primary: primaryEndpoint(draft),
    setName,
    setApiKey,
    setNotes: (notes: string) => setDraft((current) => ({ ...current, notes })),
    setEndpoints,
    updateEndpoint,
    setPrimaryBaseUrl,
    setPrimary: (key: string) => setDraft((current) => ({ ...current, primary: key })),
    applyPreset: applyPickedPreset,
    reset,
    flagApiKeyMissing,
    validate,
    createRequest: () => toCreateRequest(draft),
    updateRequest: () => toUpdateRequest(draft),
  };
}

export type ProviderDraftApi = ReturnType<typeof useProviderDraft>;

function clearEndpointErrors(
  errors: ProviderDraftErrors,
  index: number,
  fields: ReadonlyArray<'key' | 'baseUrl'>,
): ProviderDraftErrors {
  const row = errors.endpoints[index];
  if (!row || !fields.some((field) => row[field])) {
    return errors;
  }
  const rest = { ...row };
  for (const field of fields) {
    delete rest[field];
  }
  const endpoints = { ...errors.endpoints };
  if (Object.keys(rest).length === 0) {
    delete endpoints[index];
  } else {
    endpoints[index] = rest;
  }
  return { ...errors, endpoints };
}
