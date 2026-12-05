import type { HarnessSummary } from '@seaveyon/harness-switch-shared';
import type { FavoriteListItem } from '@/stores/slices/model-favorites';

export type ProviderUsage = {
  /** Templates whose channels point at the entry. */
  templates: string[];
  /** Tool profiles bound to it, each as `tool / profile`. */
  profiles: string[];
  /**
   * Whether anything references the entry. The server's delete guard counts every
   * profile, so this is what the delete button waits on, while the lists above only
   * name what the user can go and edit.
   */
  referenced: boolean;
};

/**
 * Who uses a vault entry.
 *
 * Null until the templates have loaded: "unused" is a claim about every template, so it
 * is not made on partial data. The delete button then stays enabled and the server's own
 * refusal is what the user sees, exactly as before this existed.
 */
export function providerUsage(
  providerId: string,
  favorites: FavoriteListItem[] | null,
  harnesses: HarnessSummary[],
): ProviderUsage | null {
  if (!favorites) {
    return null;
  }
  const referencing = favorites.filter((favorite) =>
    favorite.connections.some((link) => link.providerId === providerId),
  );
  const templates = referencing.map((favorite) => favorite.name);
  const referencingIds = new Set(referencing.map((favorite) => favorite.id));
  const profiles: string[] = [];
  for (const harness of harnesses) {
    for (const profile of harness.profiles) {
      if (profile.providerId !== providerId) {
        continue;
      }
      // A profile the template owns is that template's reference showing up a second
      // time. It only counts on its own once its template no longer points here, and
      // then it is the one reference the template list above does not explain.
      if (!profile.modelFavorite || !referencingIds.has(profile.modelFavorite.favoriteId)) {
        profiles.push(`${harness.label} / ${profile.name}`);
      }
    }
  }
  return {
    templates,
    profiles,
    referenced: templates.length > 0 || profiles.length > 0,
  };
}
