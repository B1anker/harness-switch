import type {
  FavoritePlanRequest,
  HarnessId,
  HarnessSummary,
} from '@seaveyon/harness-switch-shared';
import type { FavoriteListItem } from '@/stores/slices/model-favorites';

/** One pending configuration: a linked profile that still lags the template's fields. */
export type PendingRef = {
  harness: HarnessId;
  profile: string;
  connectionId: string;
  inUse: boolean;
};

/**
 * Every pending reference, one per profile — unlike {@link favoriteUpdateItems}, which
 * collapses per harness. This is what the resume entry shows and applies sequentially.
 */
export function favoritePendingRefs(
  favorite: FavoriteListItem,
  harnesses: HarnessSummary[],
): PendingRef[] {
  return favorite.references.flatMap((ref) => {
    if (!ref.needsUpdate) {
      return [];
    }
    const harness = harnesses.find((item) => item.id === ref.harness);
    const profile = harness?.profiles.find((item) => item.name === ref.name);
    const connectionId = profile?.modelFavorite?.connectionId;
    if (!connectionId || !favorite.connections.some((item) => item.id === connectionId)) {
      return [];
    }
    const inUse = !!harness?.active && !harness.active.official && harness.active.name === ref.name;
    return [{ harness: ref.harness, profile: ref.name, connectionId, inUse }];
  });
}

/** One apply item per harness that still needs this template's update. */
export function favoriteUpdateItems(
  favorite: FavoriteListItem,
  harnesses: HarnessSummary[],
): FavoritePlanRequest['items'] {
  return favorite.references
    .filter((ref) => ref.needsUpdate)
    .flatMap((ref) => {
      const harness = harnesses.find((item) => item.id === ref.harness);
      const profile = harness?.profiles.find((item) => item.name === ref.name);
      const connection = favorite.connections.find(
        (item) => item.id === profile?.modelFavorite?.connectionId,
      );
      if (!connection) {
        return [];
      }
      return [
        {
          harness: ref.harness,
          connectionId: connection.id,
          profile: ref.name,
          existing: true,
          mode: 'activate' as const,
          ignorePreference: false,
          overwriteDiverged: false,
        },
      ];
    })
    .filter(
      (item, index, items) => items.findIndex((other) => other.harness === item.harness) === index,
    );
}
