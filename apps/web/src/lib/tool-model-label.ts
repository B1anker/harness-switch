import type { ModelFavorite, ToolModelItem } from '@seaveyon/harness-switch-shared';

/** User-facing model identity; UUIDs never leak into labels or activation decisions. */
export function toolModelLabel(
  item: ToolModelItem,
  favorites: ModelFavorite[] | null | undefined,
  missing: string,
): string {
  const source = item.source;
  if (source.kind === 'profile') {
    return source.name;
  }
  const favorite = favorites?.find((entry) => entry.id === source.favoriteId);
  const connection = favorite?.connections.find((entry) => entry.id === source.connectionId);
  return favorite && connection
    ? `${favorite.name} · ${connection.label} · ${connection.requestModelId}`
    : missing;
}
