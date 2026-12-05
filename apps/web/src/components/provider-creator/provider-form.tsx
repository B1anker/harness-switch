import type {
  LocalizedMessage,
  ProviderPreset,
  ProviderPublic,
} from '@seaveyon/harness-switch-shared';
import { useEffect, useState } from 'react';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { DialogFooter } from '@/components/ui/dialog';
import { useTranslation } from '@/lib/i18n';
import { errorLineWith, lineText, type MessageLine } from '@/lib/messages';
import { useProbe } from '@/lib/use-probe';
import { useAppStore } from '@/stores/app-store';
import { ConnectEndpointSelect } from './connect-endpoint-select';
import { EndpointEditor } from './endpoint-editor';
import { PresetPickerBar } from './preset-picker-bar';
import { VaultProbeRow } from './probe-row';
import { ProviderKeyField, ProviderNameField, ProviderNotesField } from './provider-fields';
import { useProviderDraft } from './use-provider-draft';

/**
 * `full` is the vault editor, which maintains an entry: its notes and every endpoint.
 * `quick` is the same form where a provider is a means to an end, so it also asks which
 * endpoint the caller should connect through.
 */
export type ProviderFormMode = 'full' | 'quick';

export type ProviderFormResult = {
  provider: ProviderPublic;
  /** The endpoint a caller should bind to. */
  endpointKey: string;
  /** Non-fatal problems reported while the entry was saved. */
  warnings: LocalizedMessage[];
  /** True when this save created the entry rather than editing it. */
  created: boolean;
  /** The last preset that was picked while filling the form in, if any. */
  presetId?: string;
};

type ProviderFormProps = {
  /** null creates a new entry; otherwise the entry being edited. */
  entry: ProviderPublic | null;
  onCancel: () => void;
  onSaved: (result: ProviderFormResult) => void;
  mode?: ProviderFormMode;
  /** Presets the quick-fill bar offers while creating. Omitted or empty hides the bar. */
  presets?: readonly ProviderPreset[];
  /** A preset applied the moment the form mounts, as if its button had been clicked. */
  initialPreset?: ProviderPreset;
  cancelLabel?: string;
  submitLabel?: string;
  /** Reports whether anything was typed, for a host that confirms before discarding. */
  onDirtyChange?: (dirty: boolean) => void;
};

/**
 * The one form that creates and edits provider entries. The vault dialog, the template
 * editor's quick-create dialog and the template wizard all render it, so preset filling,
 * endpoint editing and validation cannot drift apart between them.
 */
export function ProviderForm({
  entry,
  onCancel,
  onSaved,
  mode = 'full',
  presets = [],
  initialPreset,
  cancelLabel,
  submitLabel,
  onDirtyChange,
}: ProviderFormProps) {
  const { t } = useTranslation();
  const createProvider = useAppStore((state) => state.createProvider);
  const updateProvider = useAppStore((state) => state.updateProvider);
  const probeDraft = useAppStore((state) => state.probeDraft);
  const creator = useProviderDraft({ entry, initialPreset });
  const { draft, errors, isEdit } = creator;
  const [pickedPresetId, setPickedPresetId] = useState(initialPreset?.id);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<MessageLine | null>(null);
  const [probeError, setProbeError] = useState<MessageLine | null>(null);
  /** Which drafted endpoint the probe section targets; defaults to the first. */
  const [probeTarget, setProbeTarget] = useState(0);
  const [probeAction, setProbeAction] = useState<'models' | 'completion' | null>(null);

  const endpointsSignature = JSON.stringify(draft.endpoints);
  const probe = useProbe(JSON.stringify([draft.apiKey, endpointsSignature]));
  useEffect(() => setProbeError(null), [draft.apiKey, endpointsSignature]);
  useEffect(() => onDirtyChange?.(creator.dirty), [creator.dirty, onDirtyChange]);

  /**
   * Tests the credential against one of the drafted endpoint URLs without saving.
   * A typed key is tested as a draft; editing without retyping tests the stored
   * credential by referencing this entry's vault id.
   */
  async function runProbe(completion = false) {
    // Mirror VaultProbeRow's selection: candidates keep their original endpoint
    // index, so the selector's reported index resolves to the same URL here.
    const candidates = draft.endpoints
      .map((endpoint, index) => ({ endpoint, index }))
      .filter(({ endpoint }) => endpoint.baseUrl.trim() !== '');
    const selected = candidates.find((item) => item.index === probeTarget) ?? candidates[0];
    if (!selected) {
      setProbeError({ key: 'probe.missingBaseUrl' });
      return;
    }
    if (!isEdit && !draft.apiKey.trim()) {
      setProbeError(null);
      creator.flagApiKeyMissing();
      return;
    }
    setProbeError(null);
    setProbeAction(completion ? 'completion' : 'models');
    try {
      await probe.run(() =>
        probeDraft({
          baseUrl: selected.endpoint.baseUrl,
          ...(draft.apiKey.trim() ? { apiKey: draft.apiKey } : { providerId: entry?.id ?? '' }),
          // No model is named: a vault entry owns a credential, not a model, so the
          // completion goes to whatever the catalog listed first.
          ...(completion ? { completion: true } : {}),
        }),
      );
    } catch (err) {
      setProbeError(errorLineWith(err, 'vault.probeFailed'));
    } finally {
      setProbeAction(null);
    }
  }

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!creator.validate({ requireApiKey: !isEdit })) {
      setError({ key: 'vault.error.checkFields' });
      return;
    }
    setPending(true);
    setError(null);
    try {
      if (isEdit && entry) {
        const result = await updateProvider(entry.id, creator.updateRequest());
        onSaved({
          provider: result.provider,
          endpointKey: creator.primary?.key ?? '',
          warnings: result.warnings,
          created: false,
          presetId: pickedPresetId,
        });
      } else {
        const provider = await createProvider(creator.createRequest());
        onSaved({
          provider,
          // The server keeps the endpoint order it was given, so the key survives as is.
          endpointKey:
            provider.endpoints.find((endpoint) => endpoint.key === draft.primary)?.key ?? '',
          warnings: [],
          created: true,
          presetId: pickedPresetId,
        });
      }
    } catch (err) {
      setError(errorLineWith(err, 'vault.saveFailed'));
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={onSubmit} noValidate className="space-y-4">
      {!isEdit && presets.length > 0 ? (
        <PresetPickerBar
          label={t('vault.quickFillPreset')}
          presets={presets}
          activeId={pickedPresetId}
          onPick={(preset) => {
            creator.applyPreset(preset);
            setPickedPresetId(preset.id);
          }}
        />
      ) : null}

      <div className="grid gap-x-4 gap-y-3 sm:grid-cols-2">
        <ProviderNameField
          className="sm:col-span-2"
          value={draft.name}
          error={errors.name}
          onChange={creator.setName}
        />
        <ProviderKeyField
          className="sm:col-span-2"
          value={draft.apiKey}
          error={errors.apiKey}
          onChange={creator.setApiKey}
          placeholder={isEdit ? t('vault.apiKeyKeep') : t('vault.apiKeyRequiredPlaceholder')}
        />
        {mode === 'full' ? (
          <ProviderNotesField value={draft.notes} onChange={creator.setNotes} />
        ) : null}
      </div>

      <div className="space-y-2">
        <EndpointEditor
          endpoints={draft.endpoints}
          errors={errors.endpoints}
          onAdd={() =>
            creator.setEndpoints([...draft.endpoints, { key: '', baseUrl: '', label: '' }])
          }
          onChange={creator.updateEndpoint}
          onRemove={(index) => creator.setEndpoints(draft.endpoints.filter((_, i) => i !== index))}
        />
        {mode === 'quick' ? (
          <ConnectEndpointSelect
            endpoints={draft.endpoints}
            value={draft.primary}
            onChange={creator.setPrimary}
          />
        ) : null}
        <VaultProbeRow
          options={draft.endpoints
            .map((endpoint, index) => ({ index, key: endpoint.key, baseUrl: endpoint.baseUrl }))
            .filter((option) => option.baseUrl.trim())}
          targetIndex={probeTarget}
          onTargetChange={setProbeTarget}
          hasStoredKey={isEdit}
          hasTypedKey={draft.apiKey.trim().length > 0}
          onMissingKey={creator.flagApiKeyMissing}
          probing={probe.pending}
          probeAction={probeAction}
          result={probe.result}
          probeError={probeError}
          onProbe={runProbe}
        />
      </div>

      {error ? <Alert>{lineText(t, error)}</Alert> : null}

      <DialogFooter className="flex-row justify-end gap-2 space-x-0">
        <Button type="button" variant="outline" className="min-w-24" onClick={onCancel}>
          {cancelLabel ?? t('common.cancel')}
        </Button>
        <Button type="submit" className="min-w-24" disabled={pending}>
          {pending
            ? t('vault.saving')
            : (submitLabel ?? (isEdit ? t('vault.saveChanges') : t('vault.add')))}
        </Button>
      </DialogFooter>
    </form>
  );
}
