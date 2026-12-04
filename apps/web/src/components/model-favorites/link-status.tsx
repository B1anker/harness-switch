import type { ProfilePublic } from '@seaveyon/harness-switch-shared';
import { useEffect } from 'react';
import { useTranslation } from '@/lib/i18n';
import { useAppStore } from '@/stores/app-store';

export function FavoriteLinkStatus({ profile }: { profile: ProfilePublic }) {
  const { t } = useTranslation();
  const favorites = useAppStore((state) => state.favorites);
  const load = useAppStore((state) => state.loadFavorites);
  useEffect(() => {
    if (favorites === null) {
      void load();
    }
  }, [favorites, load]);
  const favorite = favorites?.find((item) => item.id === profile.modelFavorite?.favoriteId);
  const reference = favorite?.references.find(
    (item) => item.harness === profile.harness && item.name === profile.name,
  );
  return (
    <div className="mt-1.5 space-y-1 text-xs text-muted-foreground">
      <p className="min-w-0 break-words">
        {t('favorites.linked')}:{' '}
        {favorite?.name ?? (favorites ? t('favorites.sourceMissing') : t('favorites.loading'))}
      </p>
      {reference?.connectionMissing ? <p>{t('favorites.connectionMissing')}</p> : null}
      {reference?.needsUpdate ? <p>{t('favorites.needsUpdate')}</p> : null}
      {reference?.diverged ? <p>{t('favorites.diverged')}</p> : null}
    </div>
  );
}
