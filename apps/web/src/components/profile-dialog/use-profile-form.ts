import type {
  HarnessSummary,
  PreviewTarget,
  ProfilePublic,
  ProviderPreset,
} from '@seaveyon/harness-switch-shared';
import { useState } from 'react';
import { validateProviderDraft } from '@/components/provider-creator';
import { useTranslation } from '@/lib/i18n';
import { errorLine, fieldText, type MessageLine } from '@/lib/messages';
import { useEnsureLoaded } from '@/lib/use-probe';
import { useAppStore } from '@/stores/app-store';
import { CLAUDE_MODEL_FIELD_KEYS } from './claude-mapping';
import { DSH_OFFICIAL, initialExtras, nextCopyName, profilePayload } from './form-values';
import type { ProfileFieldErrors } from './types';
import { useModelCatalog } from './use-model-catalog';
import { useProfileConnection } from './use-profile-connection';
import { fieldError, useProfileProbe } from './use-profile-probe';
import { hasErrors, validateProfileForm } from './validation';

type ProfileFormOptions = {
  harness: HarnessSummary;
  /** null creates a new profile; otherwise the profile being edited. */
  profile: ProfilePublic | null;
  /** An existing profile used to prefill a new, independently editable profile. */
  copySource: ProfilePublic | null;
  onOpenChange: (open: boolean) => void;
};

/**
 * Everything the profile dialog holds and does. Where the credential comes from lives in
 * {@link useProfileConnection}; this adds the fields around it, the checks before saving
 * and the save itself.
 */
export function useProfileForm({ harness, profile, copySource, onOpenChange }: ProfileFormOptions) {
  const { t } = useTranslation();
  const createProfile = useAppStore((state) => state.createProfile);
  const updateProfile = useAppStore((state) => state.updateProfile);
  const previewProfile = useAppStore((state) => state.previewProfile);
  const createProvider = useAppStore((state) => state.createProvider);
  const providers = useAppStore((state) => state.providers);
  const providersError = useAppStore((state) => state.providersError);
  const loadProviders = useAppStore((state) => state.loadProviders);

  const isEdit = profile !== null;
  const isCopy = copySource !== null;
  const seed = profile ?? copySource;
  const [name, setNameValue] = useState(
    profile?.name ?? (copySource ? nextCopyName(copySource.name, harness.profiles) : ''),
  );
  const [baseUrl, setBaseUrlValue] = useState(seed?.baseUrl ?? '');
  const [apiKey, setApiKeyValue] = useState('');
  const [model, setModelValue] = useState(seed?.model ?? '');
  const [notes, setNotes] = useState(seed?.notes ?? '');
  const [extras, setExtras] = useState(() => initialExtras(harness.fields, seed));
  const [overrides, setOverrides] = useState<Record<string, string>>({});
  const [advanced, setAdvanced] = useState(false);
  const [targets, setTargets] = useState<PreviewTarget[] | null>(null);
  const [error, setError] = useState<MessageLine | null>(null);
  const [pending, setPending] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<ProfileFieldErrors>({});

  const isDshOfficial = harness.id === 'dsh' && extras.providerType === 'official';
  const dshProviderTypeField =
    harness.id === 'dsh' ? harness.fields.find((field) => field.key === 'providerType') : undefined;
  const claudeModelModeField =
    harness.id === 'claude' ? harness.fields.find((field) => field.key === 'modelMode') : undefined;
  const isClaudeListMode = Boolean(claudeModelModeField) && extras.modelMode !== 'tiers';
  // The official route's catalog and limits belong to DSH, which declares capabilities
  // there that nothing here could express, so an official profile has no fields of its own.
  const regularFields =
    harness.id === 'claude'
      ? harness.fields.filter(
          (field) =>
            !CLAUDE_MODEL_FIELD_KEYS.has(field.key) &&
            field.key !== 'modelMode' &&
            (isClaudeListMode || field.key !== 'models'),
        )
      : harness.id === 'dsh'
        ? harness.fields.filter((field) => field.key !== 'providerType' && !isDshOfficial)
        : harness.fields;
  const fieldsBeforeMapping = isDshOfficial
    ? []
    : harness.id === 'claude'
      ? regularFields.filter((field) => field.key === 'authVar' || field.key === 'models')
      : regularFields;
  const fieldsAfterMapping =
    harness.id === 'claude'
      ? regularFields.filter((field) => field.key !== 'authVar' && field.key !== 'models')
      : [];

  function clearFieldErrors(...keys: string[]) {
    setFieldErrors((current) => {
      if (!keys.some((key) => current[key])) {
        return current;
      }
      const next = { ...current };
      for (const key of keys) {
        delete next[key];
      }
      return next;
    });
  }

  function report(err: unknown) {
    setError(errorLine(err));
  }

  const connection = useProfileConnection({
    harness,
    profile,
    copySource,
    ownBaseUrl: baseUrl,
    active: !isDshOfficial,
    clearErrors: clearFieldErrors,
    report,
  });
  const { showDraft, selectedProvider, effectiveBaseUrl } = connection;

  /** What a probe and the save treat as the connection. */
  const probeConnection = showDraft
    ? { baseUrl: effectiveBaseUrl, apiKey: connection.creator.draft.apiKey, providerId: '' }
    : selectedProvider
      ? { baseUrl: effectiveBaseUrl, apiKey: '', providerId: connection.providerId }
      : { baseUrl, apiKey, providerId: '' };
  const signature = JSON.stringify(probeConnection);
  // A saved entry is the one connection that can be looked up with nothing typed.
  const catalog = useModelCatalog(
    signature,
    selectedProvider && effectiveBaseUrl.trim()
      ? { baseUrl: effectiveBaseUrl.trim(), providerId: connection.providerId }
      : null,
  );
  const catalogModels = catalog.models;
  const selectableModels =
    model && !catalogModels.includes(model) ? [model, ...catalogModels] : catalogModels;

  useEnsureLoaded(providers, loadProviders);

  async function loadPreview() {
    if (!profile) {
      return;
    }
    try {
      const loaded = await previewProfile(harness.id, profile.name);
      setTargets(loaded);
      setOverrides(
        Object.fromEntries(
          loaded
            .filter((target) => target.overridden)
            .map((target) => [target.key, target.content]),
        ),
      );
    } catch (err) {
      report(err);
    }
  }

  function toggleAdvanced() {
    const next = !advanced;
    setAdvanced(next);
    if (next && targets === null) {
      void loadPreview();
    }
  }

  /** A preset fills the connection and the tool fields it knows about, in either mode. */
  function applyPreset(preset: ProviderPreset) {
    const projected = connection.applyPreset(preset);
    if (!projected) {
      return;
    }
    if (connection.mode === 'inline') {
      setBaseUrlValue(projected.baseUrl);
      clearFieldErrors('baseUrl');
    }
    if (projected.model) {
      setModelValue(projected.model);
      clearFieldErrors('model');
    }
    if (projected.extras) {
      setExtras((current) => ({ ...current, ...projected.extras }));
    }
  }

  function setProviderType(value: string) {
    setExtras((current) => ({ ...current, providerType: value }));
    if (value !== 'official') {
      return;
    }
    setNameValue(DSH_OFFICIAL.name);
    setBaseUrlValue(DSH_OFFICIAL.baseUrl);
    setModelValue(DSH_OFFICIAL.model);
    connection.detach();
  }

  function validateForm(): boolean {
    const next = validateProfileForm({
      harness,
      name,
      editedName: profile?.name ?? null,
      baseUrl: isDshOfficial ? baseUrl || DSH_OFFICIAL.baseUrl : effectiveBaseUrl,
      apiKey,
      inlineKeyRequired: !isDshOfficial && connection.mode === 'inline' && !isEdit && !isCopy,
      providerRequired:
        !isDshOfficial && connection.mode === 'vault' && !showDraft && !selectedProvider,
      providerMissing: connection.providerMissing,
      endpointMissing: connection.endpointMissing,
      model,
      claudeListMode: isClaudeListMode,
      extras,
      fieldLabel: (field) => fieldText(t, field.labelCode, field.params),
      providerErrors: showDraft
        ? validateProviderDraft(connection.creator.draft, { requireApiKey: true })
        : undefined,
    });
    setFieldErrors(next);
    if (hasErrors(next)) {
      setError({ key: 'profile.error.checkFields' });
      return false;
    }
    return true;
  }

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!validateForm()) {
      return;
    }
    setPending(true);
    setError(null);
    try {
      // A local copy: the state set while an entry is being created is not visible to the
      // rest of this call, which still closes over the values it started with.
      // Inline means inline: a profile that referenced an entry stops doing so, whatever
      // the form still holds in case the user switches back before saving.
      const fromVault = connection.mode === 'vault';
      let bound = {
        providerId: fromVault ? connection.providerId : '',
        providerEndpoint: fromVault ? connection.providerEndpoint : '',
        baseUrl: fromVault ? effectiveBaseUrl : baseUrl,
      };
      if (showDraft) {
        const provider = await createProvider(connection.creator.createRequest());
        const endpoint = provider.endpoints.find(
          (entry) => entry.key === connection.creator.draft.primary,
        );
        const endpointKey = endpoint?.key ?? provider.endpoints[0]?.key ?? '';
        bound = {
          providerId: provider.id,
          providerEndpoint: endpointKey,
          baseUrl: endpoint?.baseUrl ?? provider.endpoints[0]?.baseUrl ?? '',
        };
        // Before the profile request: if that fails, the entry is already selected, so a
        // retry binds to it instead of creating a twin.
        connection.adoptCreated(provider, endpointKey);
      }
      const payload = profilePayload({
        name,
        baseUrl: bound.baseUrl,
        model,
        notes,
        extras,
        provider: bound,
        apiKey,
        copySourceName: isCopy ? copySource.name : undefined,
        detachProvider: isEdit || isCopy,
        official: isDshOfficial,
      });
      if (isEdit) {
        await updateProfile(harness.id, profile.name, { ...payload, overrides });
      } else {
        await createProfile(harness.id, payload);
      }
      onOpenChange(false);
    } catch (err) {
      report(err);
    } finally {
      setPending(false);
    }
  }

  const probe = useProfileProbe({
    harness,
    profile,
    catalog,
    connection: { ...probeConnection, signature },
    model,
    // A provider being created has its own key field, so that is where the error must show.
    failField: (key, errorKey) =>
      setFieldErrors((current) =>
        fieldError(current, showDraft && key === 'apiKey' ? 'providerApiKey' : key, errorKey),
      ),
    report,
  });

  return {
    harness,
    profile,
    copySource,
    isEdit,
    isCopy,
    isDshOfficial,
    dshProviderTypeField,
    claudeModelModeField,
    isClaudeListMode,
    fieldsBeforeMapping,
    fieldsAfterMapping,
    ...connection,
    applyPreset,
    name,
    setName(value: string) {
      setNameValue(value);
      clearFieldErrors('name');
    },
    baseUrl,
    setBaseUrl(value: string) {
      setBaseUrlValue(value);
      clearFieldErrors('baseUrl');
    },
    apiKey,
    setApiKey(value: string) {
      setApiKeyValue(value);
      clearFieldErrors('apiKey');
    },
    model,
    setModel(value: string) {
      setModelValue(value);
      clearFieldErrors('model');
    },
    notes,
    setNotes,
    extras,
    setExtra(key: string, value: string) {
      setExtras((current) => ({ ...current, [key]: value }));
      clearFieldErrors(`extra:${key}`);
    },
    overrides,
    setOverrides,
    setProviderType,
    advanced,
    targets,
    toggleAdvanced,
    reloadPreview: loadPreview,
    error,
    fieldErrors,
    pending,
    providersError,
    onSubmit,
    catalogModels,
    selectableModels,
    probe,
  };
}

export type ProfileForm = ReturnType<typeof useProfileForm>;
