import {
  PROVIDER_PRESETS,
  type ProviderPreset,
  type ProviderPublic,
} from '@seaveyon/harness-switch-shared';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useTranslation } from '@/lib/i18n';
import { ProviderForm } from './provider-form';

/**
 * The provider form on its own, opening straight into a new entry.
 *
 * For the places a provider is wanted as part of something else — a template channel —
 * where sending the user to the full vault and back would lose the thread. The entry is
 * saved before {@link onCreated} runs, so the caller can bind to an id the server knows.
 */
export function QuickCreateProviderDialog({
  open,
  onOpenChange,
  onCreated,
  presets = PROVIDER_PRESETS,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Receives the saved entry and the endpoint the form settled on. */
  onCreated: (provider: ProviderPublic, endpointKey: string) => void;
  presets?: readonly ProviderPreset[];
}) {
  const { t } = useTranslation();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t('vault.quickCreateTitle')}</DialogTitle>
          <DialogDescription>{t('vault.quickCreateIntro')}</DialogDescription>
        </DialogHeader>
        <ProviderForm
          mode="quick"
          entry={null}
          presets={presets}
          onCancel={() => onOpenChange(false)}
          onSaved={({ provider, endpointKey }) => {
            onOpenChange(false);
            onCreated(provider, endpointKey);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}
