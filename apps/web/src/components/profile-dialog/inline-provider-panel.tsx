import type { HarnessSummary } from '@seaveyon/harness-switch-shared';
import {
  PresetPickerBar,
  ProviderKeyField,
  ProviderNameField,
} from '@/components/provider-creator';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { effectiveEndpointUrl } from '@/lib/effective-endpoint';
import { useTranslation } from '@/lib/i18n';
import { lineText } from '@/lib/messages';
import { presetsForHarness } from '@/lib/preset-connections';
import type { ProfileForm } from './use-profile-form';

/**
 * A provider created as part of saving this profile.
 *
 * The compact face of the shared provider draft: one address and one key, because that is
 * all this tool needs. A preset still files every endpoint it declares, and the rest are
 * listed here so nothing is saved without saying so.
 */
export function InlineProviderPanel({
  harness,
  form,
}: {
  harness: HarnessSummary;
  form: ProfileForm;
}) {
  const { t } = useTranslation();
  const draft = form.creator.draft;
  const primary = form.creator.primary;
  const others = draft.endpoints.filter((endpoint) => endpoint.key !== primary?.key);
  const previewUrl = effectiveEndpointUrl(harness.id, primary?.baseUrl ?? '', form.extras);
  return (
    <div data-slot="inline-provider-panel" className="space-y-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted-foreground">
          {form.providerEntries.length === 0 ? <span>{t('profile.vaultEmpty')}</span> : null}
          <span>{t('profile.newProviderIntro')}</span>
        </p>
        {form.providerEntries.length > 0 ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 shrink-0 px-2.5 text-xs"
            onClick={() => form.setCreating(false)}
          >
            {t('profile.pickExistingProvider')}
          </Button>
        ) : null}
      </div>
      <div className="rounded-lg border bg-muted/25 px-3 py-2.5">
        <PresetPickerBar
          label={t('profile.quickFill')}
          presets={presetsForHarness(harness.id)}
          activeId={form.pickedPresetId}
          onPick={form.applyPreset}
        />
      </div>
      <div className="grid gap-x-4 gap-y-3.5 sm:grid-cols-2">
        <ProviderNameField
          id="provider-name"
          label={t('profile.newProviderName')}
          value={draft.name}
          error={form.fieldErrors.providerName}
          onChange={form.creator.setName}
        />
        <ProviderKeyField
          id="provider-api-key"
          value={draft.apiKey}
          error={form.fieldErrors.providerApiKey}
          onChange={form.creator.setApiKey}
          placeholder={t('profile.apiKeyRequiredPlaceholder')}
        />
        <FormField
          id="baseUrl"
          className="sm:col-span-2"
          label={t('profile.baseUrl')}
          error={form.fieldErrors.baseUrl ? lineText(t, form.fieldErrors.baseUrl) : undefined}
          hint={
            others.length > 0 || previewUrl ? (
              <span className="flex flex-col gap-0.5">
                {previewUrl ? (
                  <span className="break-all font-mono text-[11px]">
                    {t('profile.effectiveEndpoint', { url: previewUrl })}
                  </span>
                ) : null}
                {others.length > 0 ? (
                  <span>{t('profile.alsoSavedEndpoints', { count: others.length })}</span>
                ) : null}
              </span>
            ) : undefined
          }
        >
          {(control) => (
            <Input
              {...control}
              value={primary?.baseUrl ?? ''}
              className="font-mono text-xs"
              onChange={(event) => form.setDraftBaseUrl(event.target.value)}
              placeholder={t('profile.baseUrlPlaceholder')}
            />
          )}
        </FormField>
        {others.length > 0 ? (
          <ul className="space-y-0.5 font-mono text-xs text-muted-foreground sm:col-span-2">
            {others.map((endpoint) => (
              <li key={endpoint.key} className="flex flex-wrap gap-x-2">
                <code>{endpoint.key}</code>
                <span className="break-all">{endpoint.baseUrl}</span>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </div>
  );
}
