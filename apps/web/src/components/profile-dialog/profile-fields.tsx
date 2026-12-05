import type { FieldSpec, HarnessSummary } from '@seaveyon/harness-switch-shared';
import { Loader2 } from 'lucide-react';
import { ProbeResultLine } from '@/components/probe-result-line';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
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

/** The profile's own fields: name, model, the tool's extras and notes. */
export function ProfileFields({ harness, form }: { harness: HarnessSummary; form: ProfileForm }) {
  const { t } = useTranslation();
  const errorText = (error: MessageLine | undefined) => (error ? lineText(t, error) : undefined);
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
  const modelPlaceholder =
    harness.id === 'claude'
      ? t('profile.fallbackModelPlaceholder')
      : t('profile.modelExample', { example: modelExampleFor(harness.id) });
  // Pair single-column fields together before full-width fields so no half-empty hole appears.
  const compactBefore = form.fieldsBeforeMapping.filter((field) => !isWideField(field));
  const wideBefore = form.fieldsBeforeMapping.filter(isWideField);
  const orderedBefore = [...compactBefore, ...wideBefore];
  const oddLastCompactKey =
    compactBefore.length % 2 === 1 ? compactBefore[compactBefore.length - 1]?.key : undefined;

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
            label={harness.id === 'claude' ? t('profile.fallbackModel') : t('profile.model')}
            error={errorText(form.fieldErrors.model)}
            hint={harness.id === 'claude' ? t('profile.claudeModelHint') : null}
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
              if (harness.id === 'claude') {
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

      {orderedBefore.map((field) => (
        <ExtraField
          key={field.key}
          field={field}
          value={form.extras[field.key] ?? ''}
          error={form.fieldErrors[`extra:${field.key}`]}
          className={field.key === oddLastCompactKey ? 'sm:col-span-2' : undefined}
          onChange={(value) => form.setExtra(field.key, value)}
        />
      ))}

      {harness.id === 'claude' ? (
        <ClaudeModelMappingFields
          fields={harness.fields}
          values={form.extras}
          errors={form.fieldErrors}
          modelOptions={form.catalogModels}
          fetchAction={mappingFetchAction}
          onChange={form.setExtra}
        />
      ) : null}

      {form.fieldsAfterMapping.map((field) => (
        <ExtraField
          key={field.key}
          field={field}
          value={form.extras[field.key] ?? ''}
          error={form.fieldErrors[`extra:${field.key}`]}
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
  );
}
