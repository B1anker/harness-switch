import type { FavoritePlanRequest } from '@seaveyon/harness-switch-shared';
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
  const configurationKey = (ref: FavoriteListItem['references'][number]) => {
    const profile = harnesses
      .find((entry) => entry.id === ref.harness)
      ?.profiles.find((entry) => entry.name === ref.name);
    return (ref.harness === 'kimi' || ref.harness === 'dsh') &&
      profile?.modelFavorite?.collectionOverrides
      ? `${ref.harness}/collection/${favorite.id}`
      : `${ref.harness}/${ref.name}`;
  };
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
  const updateCount = new Set(
    favorite.references.filter((ref) => ref.needsUpdate).map(configurationKey),
  ).size;
  return (
    <div className="space-y-3 rounded-xl border bg-primary/5 p-4" role="status">
      <div className="flex flex-wrap gap-x-4 gap-y-2 text-sm font-medium">
        <span>{t('favorites.onboarding.savedCount', { count: configurationCount })}</span>
        <span>{t('favorites.onboarding.activeCount', { count: activeCount })}</span>
        {updateCount ? (
          <span>{t('favorites.onboarding.updateCount', { count: updateCount })}</span>
        ) : null}
      </div>
      <p className="text-sm leading-relaxed text-muted-foreground">
        {t(
          favorite.references.length
            ? 'favorites.onboarding.connectedHint'
            : 'favorites.onboarding.savedHint',
        )}
      </p>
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
      {updates.length ? (
        updates.length < favoritePendingRefs(favorite, harnesses).length && onResume ? (
          // Pending references the per-harness apply dialog would silently drop go to
          // the per-profile continue flow instead.
          <Button
            variant="outline"
            className="h-auto max-w-full whitespace-normal py-2"
            onClick={() => onResume(favoritePendingRefs(favorite, harnesses))}
          >
            {t('favorites.overwrite.resumeButton', {
              count: favoritePendingRefs(favorite, harnesses).length,
            })}
          </Button>
        ) : (
          <Button
            variant="outline"
            className="h-auto max-w-full whitespace-normal py-2"
            onClick={() => onApply(updates)}
          >
            {t('favorites.onboarding.reviewUpdates', { count: updates.length })}
          </Button>
        )
      ) : null}
      {updateCount ? <IgnoreUpdates favorite={favorite} /> : null}
    </div>
  );
}
