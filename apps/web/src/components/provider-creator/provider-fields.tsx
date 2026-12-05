import { LIMITS } from '@seaveyon/harness-switch-shared';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useTranslation } from '@/lib/i18n';
import { lineText, type MessageLine } from '@/lib/messages';

type FieldProps = {
  id?: string;
  value: string;
  error?: MessageLine;
  onChange(value: string): void;
  className?: string;
};

/** The entry's display name. `label` is overridden where the form names it differently. */
export function ProviderNameField({
  id = 'provider-name',
  label,
  value,
  error,
  onChange,
  className,
}: FieldProps & { label?: string }) {
  const { t } = useTranslation();
  return (
    <FormField
      id={id}
      className={className}
      label={label ?? t('vault.name')}
      error={error ? lineText(t, error) : undefined}
    >
      {(control) => (
        <Input
          {...control}
          maxLength={LIMITS.name}
          autoComplete="off"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={t('vault.namePlaceholder')}
        />
      )}
    </FormField>
  );
}

export function ProviderKeyField({
  id = 'provider-api-key',
  value,
  error,
  onChange,
  placeholder,
  hint,
  className,
}: FieldProps & { placeholder?: string; hint?: string }) {
  const { t } = useTranslation();
  return (
    <FormField
      id={id}
      className={className}
      label={t('vault.apiKey')}
      error={error ? lineText(t, error) : undefined}
      hint={hint}
    >
      {(control) => (
        <Input
          {...control}
          type="password"
          autoComplete="off"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={placeholder}
        />
      )}
    </FormField>
  );
}

export function ProviderNotesField({ id = 'provider-notes', value, onChange }: FieldProps) {
  const { t } = useTranslation();
  return (
    <FormField id={id} className="sm:col-span-2" label={t('vault.notes')}>
      {(control) => (
        <Textarea
          {...control}
          rows={2}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
    </FormField>
  );
}
