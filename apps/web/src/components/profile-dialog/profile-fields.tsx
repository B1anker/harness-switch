import type { FieldSpec, HarnessSummary } from '@seaveyon/harness-switch-shared';
import { Loader2 } from 'lucide-react';
import { ProbeResultLine } from '@/components/probe-result-line';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Disclosure } from '@/components/ui/disclosure';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { modelExampleFor } from '@/lib/harness-words';
import { useTranslation } from '@/lib/i18n';
import { lineText, type MessageLine } from '@/lib/messages';
import { ClaudeModelMappingFields } from './claude-mapping';
import { ExtraField } from './extra-field';
import type { ProfileForm } from './use-profile-form';

function isWideField(field: FieldSpec): boolean {
  return field.kind === 'textarea' || Boolean(field.fullWidth);
}

/** Fields kept above the fold; defaulted technical knobs fold into "More options". */
function isPrimaryField(harnessId: HarnessSummary['id'], field: FieldSpec): boolean {
  if (field.required) {
    return true;
  }
  if (harnessId === 'claude' && (field.key === 'authVar' || field.key === 'models')) {
    return true;
  }
  if (harnessId === 'claude-desktop' && field.key === 'models') {
    return true;
  }
  return false;
}

function packGridFields(fields: FieldSpec[]) {
  const compact = fields.filter((field) => !isWideField(field));
  const wide = fields.filter(isWideField);
  return {
    ordered: [...compact, ...wide],
    oddLastCompactKey: compact.length % 2 === 1 ? compact[compact.length - 1]?.key : undefined,
  };
}

/** The profile's own fields: name, model, the tool's extras and notes. */
export function ProfileFields({ harness, form }: { harness: HarnessSummary; form: ProfileForm }) {
  const { t } = useTranslation();
  const errorText = (error: MessageLine | undefined) => (error ? lineText(t, error) : undefined);
  const claudeTiersMode = harness.id === 'claude' && !form.isClaudeListMode;
  const fetchLabel =
    form.probe.pending && form.probe.action === 'models'
      ? t('probe.fetchingModels')
      : t('probe.fetchModels');
  const fetchSpinner =
    form.probe.pending && form.probe.action === 'models' ? (
      <Loader2 className="animate-spin" />
    ) : null;
  const mappingFetchAction = (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="h-7 rounded-lg px-2.5 text-xs"
      onClick={() => void form.probe.run()}
      disabled={form.probe.pending}
    >
      {fetchSpinner}
      {fetchLabel}
    </Button>
  );
  const modelPlaceholder = claudeTiersMode
    ? t('profile.fallbackModelPlaceholder')
    : t('profile.modelExample', { example: modelExampleFor(harness.id) });

  const allExtraFields = [...form.fieldsBeforeMapping, ...form.fieldsAfterMapping];
  const primaryExtras = packGridFields(
    form.fieldsBeforeMapping.filter((field) => isPrimaryField(harness.id, field)),
  );
  const optionalExtras = packGridFields(
    allExtraFields.filter((field) => !isPrimaryField(harness.id, field)),
  );
  const customizedCount =
    optionalExtras.ordered.filter(
      (field) => (form.extras[field.key] ?? '') !== (field.defaultValue ?? ''),
    ).length + (form.notes.trim() ? 1 : 0);
  const hasOptionalErrors = optionalExtras.ordered.some((field) =>
    Boolean(form.fieldErrors[`extra:${field.key}`]),
  );

  return (
    <div className="grid items-start gap-x-4 gap-y-3.5 sm:grid-cols-2">
      {!form.isDshOfficial ? (
        <FormField
          id="name"
          label={t('profile.name')}
          error={errorText(form.fieldErrors.name)}
          hint={form.isEdit ? t('profile.renameHint') : null}
        >
          {(control) => (
            <Input
              {...control}
              value={form.name}
              onChange={(event) => form.setName(event.target.value)}
              placeholder={t('profile.namePlaceholder')}
            />
          )}
        </FormField>
      ) : null}

      {/* DSH's official route has no connection card, so its key field stands alone. */}
      {form.isDshOfficial ? (
        <FormField
          id="apiKey"
          className="sm:col-span-2"
          label={t('profile.apiKey')}
          error={errorText(form.fieldErrors.apiKey)}
          hint={t('profile.dshOfficialApiKeyHint')}
        >
          {(control) => (
            <Input
              {...control}
              type="password"
              value={form.apiKey}
              onChange={(event) => form.setApiKey(event.target.value)}
              placeholder={
                form.isEdit ? t('profile.apiKeyKeep') : t('profile.apiKeyRequiredPlaceholder')
              }
            />
          )}
        </FormField>
      ) : null}

      {!form.isDshOfficial ? (
        <>
          <FormField
            id="model"
            label={claudeTiersMode ? t('profile.fallbackModel') : t('profile.model')}
            error={errorText(form.fieldErrors.model)}
            hint={claudeTiersMode ? t('profile.claudeModelHint') : null}
          >
            {(control) => {
              const modelControl =
                form.catalogModels.length > 0 ? (
                  <Select value={form.model} onValueChange={form.setModel}>
                    <SelectTrigger
                      {...control}
                      aria-label={t('profile.model')}
                      className="min-w-0 flex-1 font-mono"
                    >
                      <SelectValue placeholder={modelPlaceholder} />
                    </SelectTrigger>
                    <SelectContent>
                      {form.selectableModels.map((id) => (
                        <SelectItem key={id} value={id} className="font-mono">
                          {id}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : (
                  <Input
                    {...control}
                    value={form.model}
                    className="min-w-0 flex-1 font-mono"
                    onChange={(event) => form.setModel(event.target.value)}
                    placeholder={modelPlaceholder}
                  />
                );
              if (claudeTiersMode) {
                return modelControl;
              }
              return (
                <div className="flex gap-2">
                  {modelControl}
                  <Button
                    type="button"
                    variant="outline"
                    className="shrink-0 px-3 text-xs"
                    onClick={() => void form.probe.run()}
                    disabled={form.probe.pending}
                  >
                    {fetchSpinner}
                    {fetchLabel}
                  </Button>
                </div>
              );
            }}
          </FormField>
          {form.probe.result ? (
            <div className="space-y-2 sm:col-span-2">
              <div className="flex flex-wrap items-center gap-2">
                <ProbeResultLine result={form.probe.result} />
              </div>
              {form.probe.result.ok && form.catalogModels.length > 0 ? (
                <Alert variant="muted" size="sm">
                  {t('probe.catalogHint', { count: form.catalogModels.length })}
                </Alert>
              ) : null}
            </div>
          ) : null}
        </>
      ) : null}

      {primaryExtras.ordered.map((field) => (
        <ExtraField
          key={field.key}
          field={field}
          value={form.extras[field.key] ?? ''}
          error={form.fieldErrors[`extra:${field.key}`]}
          className={field.key === primaryExtras.oddLastCompactKey ? 'sm:col-span-2' : undefined}
          onChange={(value) => form.setExtra(field.key, value)}
        />
      ))}

      {claudeTiersMode ? (
        <ClaudeModelMappingFields
          fields={harness.fields}
          values={form.extras}
          errors={form.fieldErrors}
          modelOptions={form.catalogModels}
          fetchAction={mappingFetchAction}
          onChange={form.setExtra}
        />
      ) : null}

      <div className="rounded-xl border px-3 py-1.5 sm:col-span-2">
        <Disclosure
          title={t('profile.moreOptions')}
          forceOpen={hasOptionalErrors}
          summary={
            customizedCount > 0
              ? t('profile.customizedCount', { count: customizedCount })
              : undefined
          }
          triggerClassName="-mx-2 h-8 w-[calc(100%+1rem)] justify-between px-2 text-sm font-medium"
        >
          <div className="grid items-start gap-x-4 gap-y-3.5 border-t pt-3.5 pb-2 sm:grid-cols-2">
            {optionalExtras.ordered.map((field) => (
              <ExtraField
                key={field.key}
                field={field}
                value={form.extras[field.key] ?? ''}
                error={form.fieldErrors[`extra:${field.key}`]}
                className={
                  field.key === optionalExtras.oddLastCompactKey ? 'sm:col-span-2' : undefined
                }
                onChange={(value) => form.setExtra(field.key, value)}
              />
            ))}
            <FormField id="notes" className="sm:col-span-2" label={t('profile.notes')}>
              {(control) => (
                <Textarea
                  {...control}
                  rows={2}
                  value={form.notes}
                  onChange={(event) => form.setNotes(event.target.value)}
                />
              )}
            </FormField>
          </div>
        </Disclosure>
      </div>
    </div>
  );
}
