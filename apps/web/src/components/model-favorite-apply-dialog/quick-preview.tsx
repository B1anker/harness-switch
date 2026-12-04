import type {
  FavoriteConnection,
  FavoritePlan,
  HarnessSummary,
} from '@seaveyon/harness-switch-shared';
import { catalogKey, ERROR_CODES } from '@seaveyon/harness-switch-shared';
import { CircleAlert } from 'lucide-react';
import { FavoriteSelect } from '@/components/model-favorites/fields';
import { TabList, TabPanel } from '@/components/ui/tabs';
import { SwitchMap } from '@/components/workspace/configuration-path';
import { useTranslation } from '@/lib/i18n';
import type { FavoriteSlice } from '@/stores/slices/model-favorites';
import { FavoritePreview } from './preview';

export function QuickPreview({
  connections,
  connection,
  selectedChannel,
  setChannel,
  targets,
  targetsLoaded,
  reviewTab,
  setReviewTab,
  quickHarness,
  templateName,
  quickReady,
  inspectUpdate,
  plan,
}: {
  connections: FavoriteConnection[];
  connection?: FavoriteConnection;
  selectedChannel: string;
  setChannel(value: string): void;
  targets?: FavoriteSlice['favoriteTargets'][string][number];
  targetsLoaded: boolean;
  reviewTab: string;
  setReviewTab(value: string): void;
  quickHarness: HarnessSummary;
  templateName: string;
  quickReady: boolean;
  inspectUpdate?: boolean;
  plan: FavoritePlan | null;
}) {
  const { t } = useTranslation();
  if (targetsLoaded && !connections.length) {
    const blockers = new Map(
      targets?.connections.flatMap((entry) =>
        entry.projection.blockers.map((blocker) => [blocker.code, blocker] as const),
      ),
    );
    if (blockers.size > 1) {
      blockers.delete(ERROR_CODES.favoriteProjectionUnsupported);
    }
    return (
      <div role="status" className="flex gap-3 rounded-xl border bg-card p-4">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-amber-500/10 text-amber-700 dark:text-amber-400">
          <CircleAlert className="size-5" aria-hidden="true" />
        </span>
        <div className="min-w-0 space-y-2">
          <p className="font-medium">
            {t('favorites.noChannelForTool', { tool: quickHarness.label })}
          </p>
          <p className="text-sm text-muted-foreground">{t('favorites.noChannelNextStep')}</p>
          {blockers.size ? (
            <ul className="list-disc space-y-1 ps-4 text-sm text-muted-foreground">
              {[...blockers.values()].map((blocker) => (
                <li key={blocker.code}>{t(catalogKey(blocker.code), blocker.data)}</li>
              ))}
            </ul>
          ) : null}
        </div>
      </div>
    );
  }
  return (
    <>
      {!inspectUpdate && (connections.length > 1 || (connections.length === 1 && !connection)) ? (
        <FavoriteSelect
          id="quick-channel"
          label={t('favorites.connection')}
          placeholder={t('workspace.chooseChannel')}
          value={selectedChannel}
          options={connections.map((entry) => ({
            value: entry.id,
            label: entry.label + ' · ' + entry.requestModelId,
          }))}
          onChange={setChannel}
        />
      ) : null}
      {!connection ? (
        <p role="status">
          {t(connections.length ? 'workspace.chooseChannel' : 'workspace.checking')}
        </p>
      ) : (
        <>
          <TabList
            idPrefix="quick-preview"
            label={t('favorites.reviewChanges')}
            items={[
              { id: 'route', label: t('workspace.switchMap') },
              { id: 'diff', label: t('workspace.fileDiffTab') },
            ]}
            value={reviewTab}
            onChange={setReviewTab}
            className="flex gap-2"
            tabClassName="px-4 py-2 text-sm"
          >
            {(item) => item.label}
          </TabList>
          <TabPanel idPrefix="quick-preview" value={reviewTab} className="min-h-80 shrink-0">
            {reviewTab === 'route' ? (
              <SwitchMap
                connection={connection}
                harness={quickHarness}
                templateName={templateName}
              />
            ) : quickReady && plan ? (
              <div className="space-y-4">
                {plan.items.map((item) => (
                  <FavoritePreview
                    key={item.harness}
                    item={item}
                    expandSavedDiff={!!inspectUpdate}
                  />
                ))}
              </div>
            ) : (
              <p role="status">{t('activate.loading')}</p>
            )}
          </TabPanel>
        </>
      )}
    </>
  );
}
