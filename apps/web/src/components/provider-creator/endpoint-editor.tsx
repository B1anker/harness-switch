import { Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { controlProps, FieldError } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useTranslation } from '@/lib/i18n';
import { lineText, type MessageLine } from '@/lib/messages';
import type { EndpointDraft, EndpointFieldErrors } from './draft';

/** The named endpoints of a provider entry: one row each, added and removed in place. */
export function EndpointEditor({
  endpoints,
  errors,
  onAdd,
  onChange,
  onRemove,
}: {
  endpoints: EndpointDraft[];
  errors: Record<number, EndpointFieldErrors>;
  onAdd(): void;
  onChange(index: number, changes: Partial<EndpointDraft>): void;
  onRemove(index: number): void;
}) {
  const { t } = useTranslation();
  return (
    <div className="space-y-2">
      <Label>{t('vault.endpoints')}</Label>
      <p className="text-xs text-muted-foreground">{t('vault.endpointsHint')}</p>
      {endpoints.length === 0 ? (
        <p className="rounded-xl border border-dashed px-3 py-3 text-center text-xs text-muted-foreground">
          {t('vault.noEndpointDrafts')}
        </p>
      ) : (
        <div className="space-y-2">
          {endpoints.map((endpoint, index) => (
            <div
              key={index}
              className="grid items-start gap-2 sm:grid-cols-[10rem_minmax(0,1fr)_minmax(0,1fr)_auto]"
            >
              <EndpointCell
                id={`endpoint-${index}-key`}
                label={t('vault.endpointKeyLabel', { index: index + 1 })}
                value={endpoint.key}
                placeholder={t('vault.endpointKeyPlaceholder')}
                error={errors[index]?.key}
                onChange={(value) => onChange(index, { key: value })}
              />
              <EndpointCell
                id={`endpoint-${index}-url`}
                label={t('vault.endpointUrlLabel', { index: index + 1 })}
                value={endpoint.baseUrl}
                placeholder={t('vault.endpointUrlPlaceholder')}
                error={errors[index]?.baseUrl}
                inputClassName="font-mono text-xs"
                onChange={(value) => onChange(index, { baseUrl: value })}
              />
              <Input
                aria-label={t('vault.endpointLabelLabel', { index: index + 1 })}
                value={endpoint.label}
                onChange={(event) => onChange(index, { label: event.target.value })}
                placeholder={t('vault.endpointLabelPlaceholder')}
              />
              <Button
                type="button"
                size="icon"
                variant="ghost"
                aria-label={t('vault.removeEndpoint', { index: index + 1 })}
                onClick={() => onRemove(index)}
              >
                <Trash2 />
              </Button>
            </div>
          ))}
        </div>
      )}
      <Button type="button" size="sm" variant="outline" onClick={onAdd}>
        <Plus />
        {t('vault.addEndpoint')}
      </Button>
    </div>
  );
}

/**
 * An endpoint column. The label is carried by `aria-label` rather than a visible `<label>`
 * because the row's header sits in the grid above it, and repeating it per row would
 * triple the height of an editor that is mostly rows.
 */
function EndpointCell({
  id,
  label,
  value,
  placeholder,
  error,
  inputClassName,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  placeholder: string;
  error?: MessageLine;
  inputClassName?: string;
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="space-y-1.5">
      <Input
        {...controlProps(id, error)}
        aria-label={label}
        value={value}
        placeholder={placeholder}
        className={inputClassName}
        onChange={(event) => onChange(event.target.value)}
      />
      <FieldError id={id}>{error ? lineText(t, error) : undefined}</FieldError>
    </div>
  );
}
