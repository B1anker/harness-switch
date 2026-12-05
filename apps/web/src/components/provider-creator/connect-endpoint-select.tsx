import { FormField } from '@/components/ui/form-field';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useTranslation } from '@/lib/i18n';
import { presetProtocolForUrl, protocolLabelKey } from '@/lib/preset-connections';
import type { EndpointDraft } from './draft';

/**
 * Which endpoint the caller connects through. Only meaningful once an entry offers more
 * than one, which is exactly what a dual-protocol preset produces.
 */
export function ConnectEndpointSelect({
  endpoints,
  value,
  onChange,
}: {
  endpoints: EndpointDraft[];
  value: string;
  onChange: (key: string) => void;
}) {
  const { t } = useTranslation();
  const seen = new Set<string>();
  const options = endpoints.filter((endpoint) => {
    const key = endpoint.key.trim();
    if (!key || seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
  if (options.length < 2) {
    return null;
  }
  const selected = options.some((endpoint) => endpoint.key === value) ? value : options[0]!.key;
  return (
    <FormField
      id="provider-connect-endpoint"
      label={t('favorites.presets.chooseEndpoint')}
      hint={t('favorites.presets.endpointHint')}
    >
      {(control) => (
        <Select value={selected} onValueChange={onChange}>
          <SelectTrigger {...control} aria-label={t('favorites.presets.chooseEndpoint')}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {options.map((endpoint) => {
              const protocol = presetProtocolForUrl(endpoint.baseUrl);
              return (
                <SelectItem key={endpoint.key} value={endpoint.key}>
                  <span className="flex flex-col">
                    <span>{protocol ? t(protocolLabelKey(protocol)) : endpoint.key}</span>
                    <span className="font-mono text-muted-foreground text-xs">
                      {endpoint.key} · {endpoint.baseUrl}
                    </span>
                  </span>
                </SelectItem>
              );
            })}
          </SelectContent>
        </Select>
      )}
    </FormField>
  );
}
