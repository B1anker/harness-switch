import type { ProviderPreset } from '@seaveyon/harness-switch-shared';
import { ExternalLink } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useTranslation } from '@/lib/i18n';

/**
 * One button per curated preset, for any form that creates a provider.
 *
 * The bar only picks; what a pick fills in is the caller's business, because the vault
 * editor wants every endpoint while a single tool's form wants the address that tool
 * speaks. `activeId` marks the last pick so the preset's own "get a key" link shows.
 */
export function PresetPickerBar({
  label,
  presets,
  activeId,
  onPick,
}: {
  label: string;
  presets: readonly ProviderPreset[];
  activeId?: string;
  onPick: (preset: ProviderPreset) => void;
}) {
  const { t } = useTranslation();
  const active = presets.find((preset) => preset.id === activeId);
  if (presets.length === 0) {
    return null;
  }
  return (
    <div className="space-y-1.5" data-slot="preset-picker-bar">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="mr-0.5 text-xs font-medium text-muted-foreground">{label}</span>
        {presets.map((preset) => (
          <Button
            key={preset.id}
            type="button"
            size="sm"
            variant="outline"
            aria-pressed={preset.id === activeId}
            className="h-7 rounded-md bg-background px-2.5 text-xs font-normal aria-pressed:border-primary/50 aria-pressed:bg-primary/[0.08] aria-pressed:font-medium aria-pressed:text-primary"
            onClick={() => onPick(preset)}
          >
            {t(preset.nameKey)}
          </Button>
        ))}
      </div>
      {active?.getKeyUrl ? (
        <a
          href={active.getKeyUrl}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 text-xs text-primary underline underline-offset-4"
        >
          {t('favorites.presets.getKey')}
          <ExternalLink className="size-3" aria-hidden />
        </a>
      ) : null}
    </div>
  );
}
