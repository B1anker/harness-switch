import type { FavoritePlanRequest } from '@seaveyon/harness-switch-shared';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useTranslation } from '@/lib/i18n';
import { useAppStore } from '@/stores/app-store';
import type { FavoriteListItem } from '@/stores/slices/model-favorites';
import { IgnoreUpdates } from './ignore-updates';
import { favoritePendingRefs, favoriteUpdateItems, type PendingRef } from './update-items';

export function FavoriteNextStep({
  favorite,
  onConfigure,
  onConnect,
  onApply,
  onResume,
}: {
  favorite: FavoriteListItem;
  onConfigure(): void;
  onConnect(): void;
  onApply(items: FavoritePlanRequest['items']): void;
  /** The per-profile continue flow, for pending sets the per-harness dialog cannot express. */
  onResume?(pending: PendingRef[]): void;
}) {
  const { t } = useTranslation();
  const harnesses = useAppStore((state) => state.harnesses);
  const collectionManaged = (ref: FavoriteListItem['references'][number]) => {
    const profile = harnesses
      .find((entry) => entry.id === ref.harness)
      ?.profiles.find((entry) => entry.name === ref.name);
    return (
      (ref.harness === 'kimi' || ref.harness === 'dsh') &&
      profile?.modelFavorite?.collectionOverrides !== undefined
    );
  };
  const configurationKey = (ref: FavoriteListItem['references'][number]) =>
    collectionManaged(ref)
      ? `${ref.harness}/collection/${favorite.id}`
      : `${ref.harness}/${ref.name}`;
  const configurationCount = new Set(favorite.references.map(configurationKey)).size;
  const activeCount = new Set(
    favorite.references
      .filter((ref) => {
        const harness = harnesses.find((item) => item.id === ref.harness);
        return harness?.active && !harness.active.official && harness.active.name === ref.name;
      })
      .map(configurationKey),
  ).size;
  const updates = favoriteUpdateItems(favorite, harnesses);
  const pending = favoritePendingRefs(favorite, harnesses);
  const collectionHarnesses = new Set(
    favorite.references
      .filter((ref) => ref.needsUpdate && collectionManaged(ref))
      .map((ref) => ref.harness),
  );
  const collectionUpdates = updates.filter((item) => collectionHarnesses.has(item.harness));
  const regularUpdates = updates.filter((item) => !collectionHarnesses.has(item.harness));
  const regularPending = pending.filter((ref) => !collectionHarnesses.has(ref.harness));
  const updateCount = new Set(
    favorite.references.filter((ref) => ref.needsUpdate).map(configurationKey),
  ).size;
  const hasAction = !favorite.references.length || updateCount > 0;
  if (!hasAction) {
    return (
      <div className="flex flex-wrap items-center gap-2" role="status">
        <Badge variant="secondary">
          {t('favorites.onboarding.savedCount', { count: configurationCount })}
        </Badge>
        <Badge variant="secondary">
          {t('favorites.onboarding.activeCount', { count: activeCount })}
        </Badge>
      </div>
    );
  }
  return (
    <div className="space-y-2.5 rounded-xl border bg-primary/5 px-4 py-3" role="status">
      <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-sm font-medium">
        <span>{t('favorites.onboarding.savedCount', { count: configurationCount })}</span>
        <span>{t('favorites.onboarding.activeCount', { count: activeCount })}</span>
        {updateCount ? (
          <span className="text-amber-700 dark:text-amber-300">
            {t('favorites.onboarding.updateCount', { count: updateCount })}
          </span>
        ) : null}
      </div>
      {!favorite.references.length ? (
        <p className="text-sm leading-relaxed text-muted-foreground">
          {t('favorites.onboarding.savedHint')}
        </p>
      ) : null}
      {!favorite.references.length ? (
        <Button
          variant="outline"
          className="h-auto max-w-full whitespace-normal py-2"
          onClick={favorite.connections.length ? onConfigure : onConnect}
        >
          {t(
            favorite.connections.length
              ? 'favorites.onboarding.configureNext'
              : 'favorites.onboarding.connectNext',
          )}
        </Button>
      ) : null}
      {collectionUpdates.length ? (
        <div className="space-y-2">
          {collectionUpdates.map((item) => (
            <Button
              key={item.harness}
              variant="outline"
              className="h-auto max-w-full whitespace-normal py-2"
              onClick={() => onApply([item])}
            >
              {t('favorites.overwrite.reviewCollection', {
                tool: t(`favorites.toolNames.${item.harness}`),
              })}
            </Button>
          ))}
          <p className="text-xs text-muted-foreground">
            {t('favorites.overwrite.reviewCollectionHint')}
          </p>
        </div>
      ) : null}
      {regularUpdates.length ? (
        regularUpdates.length < regularPending.length && onResume ? (
          // Pending references the per-harness apply dialog would silently drop go to
          // the per-profile continue flow instead.
          <Button
            variant="outline"
            className="h-auto max-w-full whitespace-normal py-2"
            onClick={() => onResume(regularPending)}
          >
            {t('favorites.overwrite.resumeButton', {
              count: regularPending.length,
            })}
          </Button>
        ) : (
          <Button
            variant="outline"
            className="h-auto max-w-full whitespace-normal py-2"
            onClick={() => onApply(regularUpdates)}
          >
            {t('favorites.onboarding.reviewUpdates', { count: regularUpdates.length })}
          </Button>
        )
      ) : null}
      {updateCount ? <IgnoreUpdates favorite={favorite} /> : null}
    </div>
  );
}
