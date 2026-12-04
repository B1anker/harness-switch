import type {
  FavoritePlanRequest,
  HarnessSummary,
  ModelFavorite,
} from '@seaveyon/harness-switch-shared';
import type { FavoriteSlice } from '@/stores/slices/model-favorites';

export function compatibleConnections(
  favorite: ModelFavorite,
  harness: string,
  targets: FavoriteSlice['favoriteTargets'][string] | undefined,
) {
  return favorite.connections.filter((connection) =>
    targets
      ?.find((target) => target.harness === harness)
      ?.connections.some(
        (entry) => entry.id === connection.id && !entry.projection.blockers.length,
      ),
  );
}

export function favoriteSelection(
  favorite: ModelFavorite,
  harness: HarnessSummary,
  targets: FavoriteSlice['favoriteTargets'][string] | undefined,
): FavoritePlanRequest['items'][number] {
  const connections = compatibleConnections(favorite, harness.id, targets);
  const linked = harness.profiles.filter(
    (profile) =>
      profile.modelFavorite?.favoriteId === favorite.id &&
      !profile.toolModelId &&
      !profile.modelFavorite.collectionOverrides,
  );
  const current = linked.find(
    (profile) => !harness.active?.official && profile.name === harness.active?.name,
  );
  const sameName = harness.profiles.find(
    (profile) =>
      profile.name === favorite.name.replace(/[\\/]/g, '-') &&
      !profile.modelFavorite &&
      !profile.toolModelId,
  );
  const existing = current ?? (linked.length === 1 ? linked[0] : sameName);
  const remembered = existing?.modelFavorite?.connectionId;
  const toolDefault = favorite.toolBindings?.[harness.id]?.defaultModelId;
  const inherited = favorite.defaultConnectionId;
  const preferred =
    toolDefault ??
    (harness.id !== 'claude-desktop' || connections.some((entry) => entry.id === inherited)
      ? inherited
      : undefined);
  return {
    harness: harness.id,
    connectionId: preferred
      ? connections.some((connection) => connection.id === preferred)
        ? preferred
        : ''
      : connections.some((connection) => connection.id === remembered)
        ? remembered!
        : connections.length === 1
          ? connections[0]!.id
          : '',
    existing: !!existing,
    profile: existing?.name,
    mode: 'activate',
    ignorePreference: false,
    overwriteDiverged: false,
  };
}
