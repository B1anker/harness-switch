import type { ProfilePublic } from '@seaveyon/harness-switch-shared';
import { useTranslation } from '@/lib/i18n';
import { useAppStore } from '@/stores/app-store';

export function FavoriteLinkStatus({ profile }: { profile: ProfilePublic }) {
  const { t } = useTranslation();
  const favorites = useAppStore((state) => state.favorites);
  const favorite = favorites?.find((item) => item.id === profile.modelFavorite?.favoriteId);
  const reference = favorite?.references.find(
    (item) => item.harness === profile.harness && item.name === profile.name,
  );
  if (!reference?.connectionMissing && !reference?.diverged) {
    return null;
  }
  return (
    <div className="mt-1.5 space-y-1 text-xs text-muted-foreground">
      {reference.connectionMissing ? <p>{t('favorites.connectionMissing')}</p> : null}
      {reference.diverged ? <p>{t('favorites.diverged')}</p> : null}
    </div>
  );
}
