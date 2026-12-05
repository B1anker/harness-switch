import type {
  HarnessPreset,
  HarnessSummary,
  ProfilePublic,
  ProviderPreset,
  ProviderPublic,
} from '@seaveyon/harness-switch-shared';
import { useState } from 'react';
import {
  type ProviderDraftApi,
  providerNameFromUrl,
  useProviderDraft,
} from '@/components/provider-creator';
import { harnessPresetFor, preferredEndpointKey } from '@/lib/preset-connections';
import { useAppStore } from '@/stores/app-store';

/** `vault` binds the profile to a provider entry; `inline` keeps the key on the profile. */
export type ConnectionMode = 'vault' | 'inline';

/** The provider select's option that starts a new entry instead of choosing one. */
export const NEW_PROVIDER_OPTION = ':new';

type Options = {
  harness: HarnessSummary;
  profile: ProfilePublic | null;
  copySource: ProfilePublic | null;
  /** The profile's own address, which applies whenever no endpoint supplies one. */
  ownBaseUrl: string;
  /** False for a route with no connection of its own, such as DSH's official one. */
  active: boolean;
  /** Forgets the field errors an action has just made stale. */
  clearErrors(...keys: string[]): void;
  /** Reports a failed extraction where the rest of the form reports its failures. */
  report(error: unknown): void;
};

/**
 * Where a profile's credential comes from, and everything done about it in the dialog.
 *
 * The vault is the default. An inline key is the explicit exception, and also where an
 * older inline profile starts, with the move to the vault on offer but never automatic.
 */
export function useProfileConnection({
  harness,
  profile,
  copySource,
  ownBaseUrl,
  active,
  clearErrors,
  report,
}: Options) {
  const extractProvider = useAppStore((state) => state.extractProfileProvider);
  const providers = useAppStore((state) => state.providers);
  const seed = profile ?? copySource;
  const [providerId, setProviderId] = useState(seed?.providerId ?? '');
  const [providerEndpoint, setProviderEndpoint] = useState(seed?.providerEndpoint ?? '');
  // A copy of an inline profile stays inline: its key is copied server-side, so there is
  // nothing for the user to file under a new entry.
  const [mode, setMode] = useState<ConnectionMode>(() =>
    seed?.providerId || (!profile && !copySource) ? 'vault' : 'inline',
  );
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<ProviderPublic | null>(null);
  const [pickedPresetId, setPickedPresetId] = useState<string | undefined>();
  const creator: ProviderDraftApi = useProviderDraft({ entry: null });
  const [extracting, setExtracting] = useState(false);
  const [extracted, setExtracted] = useState<string | null>(null);

  /** An entry created here is bound at once, before the list has had time to include it. */
  const providerEntries = [
    ...(providers ?? []),
    ...(created && !(providers ?? []).some((entry) => entry.id === created.id) ? [created] : []),
  ];
  const selectedProvider =
    mode === 'vault' ? (providerEntries.find((entry) => entry.id === providerId) ?? null) : null;
  const selectedEndpoint = selectedProvider?.endpoints.find(
    (endpoint) => endpoint.key === providerEndpoint,
  );
  /** With nothing to choose from, creating an entry is the only way forward, so it opens there. */
  const showDraft =
    active &&
    mode === 'vault' &&
    (creating || (providers !== null && !selectedProvider && providerEntries.length === 0));
  const providerMissing =
    active &&
    mode === 'vault' &&
    !showDraft &&
    providers !== null &&
    providerId !== '' &&
    selectedProvider === null;
  const endpointMissing =
    selectedProvider !== null && providerEndpoint !== '' && selectedEndpoint === undefined;
  /** The address the profile is saved with, whichever side it comes from. */
  const effectiveBaseUrl = showDraft
    ? (creator.primary?.baseUrl ?? '')
    : selectedProvider && providerEndpoint
      ? (selectedEndpoint?.baseUrl ?? ownBaseUrl)
      : ownBaseUrl;

  function switchMode(next: ConnectionMode) {
    setMode(next);
    clearErrors(
      'providerId',
      'providerEndpoint',
      'baseUrl',
      'apiKey',
      'providerName',
      'providerApiKey',
    );
  }

  function selectProvider(value: string) {
    clearErrors('providerId', 'providerEndpoint', 'baseUrl');
    if (value === NEW_PROVIDER_OPTION) {
      setCreating(true);
      setProviderId('');
      setProviderEndpoint('');
      return;
    }
    setCreating(false);
    setProviderId(value);
    const entry = providerEntries.find((item) => item.id === value);
    // Prefer the endpoint the current tool can actually speak; an address no preset knows
    // keeps the order the entry was saved in.
    setProviderEndpoint(preferredEndpointKey(harness.id, entry?.endpoints ?? []));
  }

  function selectEndpoint(value: string) {
    setProviderEndpoint(value);
    clearErrors('providerEndpoint', 'baseUrl');
  }

  /** Fills the connection from a preset and returns what else the tool should take from it. */
  function applyPreset(preset: ProviderPreset): HarnessPreset | undefined {
    const projected = harnessPresetFor(harness.id, preset);
    setPickedPresetId(preset.id);
    if (showDraft) {
      creator.applyPreset(preset, projected?.baseUrl);
      clearErrors('providerName', 'providerApiKey', 'baseUrl');
    }
    return projected;
  }

  /** The draft's address. A name nobody has chosen yet follows the address being typed. */
  function setDraftBaseUrl(value: string) {
    creator.setPrimaryBaseUrl(value);
    clearErrors('baseUrl');
    if (creator.draft.nameOrigin === undefined) {
      creator.setName(providerNameFromUrl(value), undefined);
    }
  }

  /**
   * Binds the form to an entry that now exists, whether it was just created here or the
   * stored key was just moved into it. Called before the profile is saved, so a failure
   * there leaves the entry selected instead of inviting a second one.
   */
  function adoptCreated(provider: ProviderPublic, endpointKey: string) {
    setCreated(provider);
    setProviderId(provider.id);
    setProviderEndpoint(endpointKey);
    // An extraction starts from the inline mode; the entry is what the form shows now.
    setMode('vault');
    setCreating(false);
    setPickedPresetId(undefined);
    // The key lives in the vault now; the typed copy has no reason to stay in memory.
    creator.reset();
    clearErrors('providerName', 'providerApiKey', 'baseUrl');
  }

  /** Forgets the chosen entry without picking another, for a route that has none. */
  function detach() {
    setCreating(false);
    setProviderId('');
    setProviderEndpoint('');
  }

  /** Moves this profile's stored inline key into a new provider entry, then binds to it. */
  async function extractInline(): Promise<void> {
    if (!profile) {
      return;
    }
    setExtracting(true);
    try {
      const result = await extractProvider(harness.id, profile.name, {});
      adoptCreated(result.provider, result.profile.providerEndpoint ?? '');
      setExtracted(result.provider.name);
    } catch (err) {
      report(err);
    } finally {
      setExtracting(false);
    }
  }

  return {
    mode,
    switchMode,
    creating,
    setCreating,
    showDraft,
    providers,
    providerEntries,
    providerId,
    providerEndpoint,
    selectProvider,
    selectEndpoint,
    selectedProvider,
    selectedEndpoint,
    providerMissing,
    endpointMissing,
    effectiveBaseUrl,
    creator,
    pickedPresetId,
    applyPreset,
    setDraftBaseUrl,
    adoptCreated,
    detach,
    extractInline,
    extracting,
    extracted,
  };
}

export type ProfileConnection = ReturnType<typeof useProfileConnection>;
