import type { HarnessSummary } from '@seaveyon/harness-switch-shared';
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
import { useTranslation } from '@/lib/i18n';
import { lineText, type MessageLine } from '@/lib/messages';
import { ClaudeModelMappingFields } from './claude-mapping';
import { ExtraField } from './extra-field';
import type { ProfileForm } from './use-profile-form';

/** The profile's own fields: name, model, the tool's extras and notes. */
export function ProfileFields({ harness, form }: { harness: HarnessSummary; form: ProfileForm }) {
  const { t } = useTranslation();
  const errorText = (error: MessageLine | undefined) => (error ? lineText(t, error) : undefined);
  const fetchModelsAction = (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="h-6 px-2 text-xs"
      onClick={() => void form.probe.run()}
      disabled={form.probe.pending}
    >
      {form.probe.pending && form.probe.action === 'models' ? (
        <Loader2 className="animate-spin" />
      ) : null}
      {form.probe.pending && form.probe.action === 'models'
        ? t('probe.fetchingModels')
        : t('probe.fetchModels')}
    </Button>
  );
  const modelPlaceholder =
    harness.id === 'claude' ? t('profile.fallbackModelPlaceholder') : t('profile.modelPlaceholder');
  return (
    <div className="grid gap-x-4 gap-y-3 sm:grid-cols-2">
      {!form.isDshOfficial ? (
        <FormField
          id="name"
          className="sm:col-span-2"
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
          <div className="space-y-2">
            <FormField
              id="model"
              label={harness.id === 'claude' ? t('profile.fallbackModel') : t('profile.model')}
              error={errorText(form.fieldErrors.model)}
              hint={harness.id === 'claude' ? t('profile.claudeModelHint') : null}
            >
              {(control) =>
                form.catalogModels.length > 0 ? (
                  <Select value={form.model} onValueChange={form.setModel}>
                    <SelectTrigger {...control} aria-label={t('profile.model')}>
                      <SelectValue placeholder={modelPlaceholder} />
                    </SelectTrigger>
                    <SelectContent>
                      {form.selectableModels.map((id) => (
                        <SelectItem key={id} value={id}>
                          {id}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : (
                  <Input
                    {...control}
                    value={form.model}
                    onChange={(event) => form.setModel(event.target.value)}
                    placeholder={modelPlaceholder}
                  />
                )
              }
            </FormField>
            {harness.id !== 'claude' ? fetchModelsAction : null}
          </div>
          <div className="space-y-2 sm:col-span-2">
            <div className="flex flex-wrap items-center gap-2">
              {form.probe.result ? <ProbeResultLine result={form.probe.result} /> : null}
            </div>
            {form.probe.result?.ok && form.catalogModels.length > 0 ? (
              <Alert variant="muted" size="sm">
                {t('probe.catalogHint', { count: form.catalogModels.length })}
              </Alert>
            ) : null}
          </div>
        </>
      ) : null}

      {form.fieldsBeforeMapping.map((field) => (
        <ExtraField
          key={field.key}
          field={field}
          value={form.extras[field.key] ?? ''}
          error={form.fieldErrors[`extra:${field.key}`]}
          onChange={(value) => form.setExtra(field.key, value)}
        />
      ))}

      {harness.id === 'claude' ? (
        <ClaudeModelMappingFields
          fields={harness.fields}
          values={form.extras}
          errors={form.fieldErrors}
          modelOptions={form.catalogModels}
          fetchAction={fetchModelsAction}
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
