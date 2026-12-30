import type { FavoriteInput } from '@seaveyon/harness-switch-shared';
import { SlidersHorizontal } from 'lucide-react';
import type { Dispatch, SetStateAction } from 'react';
import { Button } from '@/components/ui/button';
import { DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { TabList } from '@/components/ui/tabs';
import { useTranslation } from '@/lib/i18n';

export function EditorHeader({
  editing,
  draft,
  setDraft,
  tab,
  setTab,
  advanced,
  onAdvanced,
  busy,
  error,
}: {
  editing: boolean;
  draft: FavoriteInput;
  setDraft: Dispatch<SetStateAction<FavoriteInput>>;
  tab: string;
  setTab(value: string): void;
  /** Whether the capabilities tab and the secondary connection controls are shown. */
  advanced: boolean;
  onAdvanced(): void;
  busy: boolean;
  error?: string;
}) {
  const { t } = useTranslation();
  return (
    <DialogHeader className="shrink-0 border-b bg-muted/40 px-6 py-3.5 pr-14 text-left">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5">
        <div className="flex min-w-0 items-center gap-3">
          <DialogTitle className="shrink-0">
            {t(editing ? 'favorites.edit' : 'favorites.add')}
          </DialogTitle>
          <FormField
            id="favorite-name"
            label={t('favorites.name')}
            labelClassName="sr-only"
            className="w-56 max-w-full sm:w-64"
            error={error}
          >
            {(control) => (
              <Input
                {...control}
                disabled={busy}
                maxLength={120}
                placeholder={draft.connections[0]?.requestModelId || t('favorites.autoName')}
                value={draft.name}
                className="h-8 bg-card text-[13px] font-medium"
                onChange={(event) =>
                  setDraft((current) => ({ ...current, name: event.target.value }))
                }
              />
            )}
          </FormField>
        </div>
        {advanced ? (
          <TabList
            idPrefix="favorite-editor"
            label={t('favorites.editorSections')}
            items={[{ id: 'connections' }, { id: 'capabilities' }]}
            value={tab}
            onChange={setTab}
            className="flex gap-0.5 rounded-md border border-border/70 bg-muted p-0.5 sm:ml-auto"
            tabClassName="px-2.5 py-1 text-xs font-medium"
          >
            {(item) =>
              t(item.id === 'connections' ? 'favorites.connectionTab' : 'favorites.capabilitiesTab')
            }
          </TabList>
        ) : (
          <Button
            variant="ghost"
            size="sm"
            className="sm:ml-auto"
            title={t('favorites.advancedHint')}
            onClick={onAdvanced}
          >
            <SlidersHorizontal />
            {t('favorites.advanced')}
          </Button>
        )}
      </div>
      <DialogDescription className="text-xs">{t('favorites.scheme.editorHint')}</DialogDescription>
    </DialogHeader>
  );
}
