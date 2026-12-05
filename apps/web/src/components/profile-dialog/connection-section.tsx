import type { HarnessSummary } from '@seaveyon/harness-switch-shared';
import { PresetPickerBar, ProviderKeyField } from '@/components/provider-creator';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { SegmentedControl } from '@/components/ui/tabs';
import { useTranslation } from '@/lib/i18n';
import { lineText, type MessageLine } from '@/lib/messages';
import { presetsForHarness } from '@/lib/preset-connections';
import { InlineProviderPanel } from './inline-provider-panel';
import { type ConnectionMode, NEW_PROVIDER_OPTION } from './use-profile-connection';
import type { ProfileForm } from './use-profile-form';

const CONNECTION_MODES: readonly ConnectionMode[] = ['vault', 'inline'];

type Props = {
  harness: HarnessSummary;
  form: ProfileForm;
};

/**
 * Where the profile's key comes from.
 *
 * The vault is the default and takes the whole card: an entry to pick, or one to create
 * right here. "Inline for this profile only" swaps the card for an address and a key, and
 * is also where an older inline profile opens, with the move to the vault one click away.
 */
export function ConnectionSection({ harness, form }: Props) {
  const { t } = useTranslation();
  // DSH's official route is a single key with nothing to choose, so it has no card.
  if (form.isDshOfficial) {
    return null;
  }
  const extracted = form.extracted;
  return (
    <div data-slot="provider-reference-fields" className="space-y-4 rounded-xl border p-3">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <Label className="font-medium">{t('profile.connectionTitle')}</Label>
        <div
          role="group"
          aria-label={t('profile.connectionModeLabel')}
          className="w-full sm:ml-auto sm:w-auto sm:min-w-80"
        >
          <SegmentedControl options={CONNECTION_MODES} value={form.mode} onChange={form.switchMode}>
            {(option) => t(`profile.connectionMode.${option}`)}
          </SegmentedControl>
        </div>
      </div>
      {form.providersError ? <Alert size="sm">{lineText(t, form.providersError)}</Alert> : null}
      {extracted ? (
        <Alert
          variant="muted"
          role="status"
          className="rounded-xl bg-emerald-500/10 px-3 py-2 text-emerald-600 dark:text-emerald-400"
        >
          {t('profile.extractedSuccess', { name: extracted })}
        </Alert>
      ) : null}
      {form.mode === 'vault' ? (
        <SavedProvider form={form} />
      ) : (
        <InlineKey harness={harness} form={form} />
      )}
    </div>
  );
}

/** An entry picked from the vault, or — when there is none to pick — one being created. */
function SavedProvider({ form }: { form: ProfileForm }) {
  const { t } = useTranslation();
  const provider = form.selectedProvider;
  const endpoint = form.selectedEndpoint;
  const errorText = (error: MessageLine | undefined) => (error ? lineText(t, error) : undefined);
  if (form.showDraft) {
    return <InlineProviderPanel harness={form.harness} form={form} />;
  }
  return (
    <div className="space-y-3">
      <div className="grid gap-x-4 gap-y-3 sm:grid-cols-2">
        <FormField
          id="provider-select"
          label={t('profile.providerLabel')}
          error={errorText(form.fieldErrors.providerId)}
        >
          {(control) => (
            <Select
              value={form.providerId}
              onValueChange={form.selectProvider}
              disabled={form.providers === null}
            >
              <SelectTrigger {...control} aria-label={t('profile.providerLabel')}>
                <SelectValue placeholder={t('profile.providerPlaceholder')} />
              </SelectTrigger>
              <SelectContent>
                {form.providerEntries.map((entry) => (
                  <SelectItem key={entry.id} value={entry.id}>
                    {entry.name}
                  </SelectItem>
                ))}
                <SelectItem value={NEW_PROVIDER_OPTION}>
                  {t('profile.createNewProviderOption')}
                </SelectItem>
              </SelectContent>
            </Select>
          )}
        </FormField>
        {provider ? (
          <FormField
            id="provider-endpoint"
            label={t('profile.namedEndpoint')}
            error={errorText(form.fieldErrors.providerEndpoint)}
          >
            {(control) => (
              <Select value={form.providerEndpoint} onValueChange={form.selectEndpoint}>
                <SelectTrigger {...control} aria-label={t('profile.namedEndpointLabel')}>
                  <SelectValue placeholder={t('profile.endpointNone')} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="">{t('profile.endpointNone')}</SelectItem>
                  {provider.endpoints.map((item) => (
                    <SelectItem key={item.key} value={item.key}>
                      {item.label
                        ? t('profile.endpointOption', { label: item.label, key: item.key })
                        : item.key}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </FormField>
        ) : null}
      </div>
      {provider ? (
        <>
          <div className="space-y-0.5 text-xs text-muted-foreground">
            <p>{t('profile.keyFromVault')}</p>
            <p>{t('profile.apiKeySharedHint')}</p>
          </div>
          {endpoint ? (
            // Read-only, not disabled: the address stays selectable for copying.
            <FormField
              id="provider-base-url"
              label={t('profile.baseUrl')}
              hint={t('profile.baseUrlFromVault', { endpoint: endpoint.key })}
            >
              {(control) => (
                <Input
                  {...control}
                  readOnly
                  value={endpoint.baseUrl}
                  className="read-only:bg-muted/40"
                />
              )}
            </FormField>
          ) : (
            <FormField
              id="baseUrl"
              label={t('profile.baseUrl')}
              error={errorText(form.fieldErrors.baseUrl)}
              hint={provider.endpoints.length === 0 ? t('profile.noEndpoints') : undefined}
            >
              {(control) => (
                <Input
                  {...control}
                  value={form.baseUrl}
                  onChange={(event) => form.setBaseUrl(event.target.value)}
                  placeholder={t('profile.baseUrlPlaceholder')}
                />
              )}
            </FormField>
          )}
        </>
      ) : null}
    </div>
  );
}

/** The key stays on this profile: an address, the key, and the presets for this tool. */
function InlineKey({ harness, form }: Props) {
  const { t } = useTranslation();
  // The stored key stays on offer for extraction until a new one is typed: from then on
  // the hint would describe a key that is about to be replaced. Nor after it was moved.
  const legacy = form.isEdit && !form.profile?.providerId && !form.apiKey.trim() && !form.extracted;
  return (
    <div className="space-y-4">
      {legacy ? (
        <Alert variant="muted" size="sm" className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span>{t('profile.inlineLegacyHint')}</span>
          <Button
            type="button"
            variant="link"
            size="sm"
            className="h-auto p-0 text-xs"
            disabled={form.pending || form.extracting}
            onClick={() => void form.extractInline()}
          >
            {form.extracting ? t('profile.extracting') : t('profile.extractToVault')}
          </Button>
        </Alert>
      ) : null}
      <PresetPickerBar
        label={t('profile.quickFill')}
        presets={presetsForHarness(harness.id)}
        activeId={form.pickedPresetId}
        onPick={form.applyPreset}
      />
      <FormField
        id="baseUrl"
        label={t('profile.baseUrl')}
        error={form.fieldErrors.baseUrl ? lineText(t, form.fieldErrors.baseUrl) : undefined}
      >
        {(control) => (
          <Input
            {...control}
            value={form.baseUrl}
            onChange={(event) => form.setBaseUrl(event.target.value)}
            placeholder={t('profile.baseUrlPlaceholder')}
          />
        )}
      </FormField>
      <ProviderKeyField
        id="apiKey"
        value={form.apiKey}
        error={form.fieldErrors.apiKey}
        onChange={form.setApiKey}
        placeholder={
          form.isEdit || form.isCopy
            ? t('profile.apiKeyKeep')
            : t('profile.apiKeyRequiredPlaceholder')
        }
        hint={
          form.isCopy ? t('profile.copyKeyHint', { name: form.copySource?.name ?? '' }) : undefined
        }
      />
    </div>
  );
}
