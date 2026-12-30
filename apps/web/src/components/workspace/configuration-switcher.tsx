import type { HarnessSummary, ProfilePublic } from '@seaveyon/harness-switch-shared';
import { Lightbulb, Plus, Sparkles } from 'lucide-react';
import { useEffect, useState } from 'react';
import { HarnessCard } from '@/components/harness-card';
import { HarnessIcon } from '@/components/harness-icon';
import { ModelFavoriteApplyDialog } from '@/components/model-favorite-apply-dialog';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { CreatableCombobox } from '@/components/ui/creatable-combobox';
import { useTranslation } from '@/lib/i18n';
import { lineText } from '@/lib/messages';
import { profileGroups } from '@/lib/profile-groups';
import { useAppStore } from '@/stores/app-store';

/**
 * How many of a tool's configurations sit on the same provider. Templates exist to fold
 * exactly this duplication away, so this is what earns the suggestion to make one — a
 * user with one configuration has no duplication to fold.
 */
export function sharedProviderCount(profiles: ProfilePublic[]): number {
  const groups = new Map<string, number>();
  for (const profile of profiles) {
    if (profile.modelFavorite) {
      // Already fed by a template; nothing left to fold.
      continue;
    }
    const key = profile.providerId || profile.baseUrl;
    if (key) {
      groups.set(key, (groups.get(key) ?? 0) + 1);
    }
  }
  let shared = 0;
  for (const count of groups.values()) {
    if (count > 1) {
      shared += count;
    }
  }
  return shared;
}

export function ConfigurationSwitcher({
  harness,
  onNewProfile,
  onOpenTemplate,
  onManageTemplates,
  onCreateTemplate,
  onEditProfile,
  onCopyProfile,
  onScanLocal,
}: {
  harness: HarnessSummary;
  onNewProfile(): void;
  onOpenTemplate(id: string): void;
  onManageTemplates(): void;
  onCreateTemplate(): void;
  onEditProfile(profile: ProfilePublic): void;
  onCopyProfile(profile: ProfilePublic): void;
  onScanLocal?(): void;
}) {
  const { t } = useTranslation();
  const favorites = useAppStore((state) => state.favorites);
  const loading = useAppStore((state) => state.favoritesLoading);
  const error = useAppStore((state) => state.favoritesError);
  const load = useAppStore((state) => state.loadFavorites);
  const loadProviders = useAppStore((state) => state.loadProviders);
  const [templateId, setTemplateId] = useState('');
  useEffect(() => {
    void load();
    void loadProviders();
  }, [load, loadProviders]);
  const template = favorites?.find((entry) => entry.id === templateId);
  // Templates stay out of sight until the user has one, or has the duplication that
  // wants one. Before that, the page is configurations and a switch, nothing more.
  const hasTemplates = (favorites?.length ?? 0) > 0;
  const shared = favorites !== null && !hasTemplates ? sharedProviderCount(harness.profiles) : 0;
  const visibleCount = profileGroups(harness).filter(
    (group) => group.selected.name !== harness.official?.linkedProfileName,
  ).length;
  const showsEmptyState = visibleCount === 0 && !harness.official?.linkedProfileName;

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-xl border bg-card shadow-xs">
            <HarnessIcon id={harness.id} />
          </span>
          <h2 className="min-w-0 truncate text-xl font-semibold tracking-tight">{harness.label}</h2>
        </div>
        <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
          {!showsEmptyState ? (
            <Button size="sm" onClick={onNewProfile}>
              <Plus />
              {t('workspace.newConfiguration')}
            </Button>
          ) : null}
          {hasTemplates ? (
            <>
              <CreatableCombobox
                id="switcher-template"
                aria-invalid={undefined}
                aria-describedby={undefined}
                value=""
                options={(favorites ?? []).map((entry) => entry.id)}
                getLabel={(id) => favorites?.find((entry) => entry.id === id)?.name ?? id}
                isOptionDisabled={(id) =>
                  harness.profiles.some((profile) => profile.modelFavorite?.favoriteId === id)
                }
                disabledHint={t('workspace.templateAlreadyLinked')}
                onChange={setTemplateId}
                placeholder={t('workspace.chooseTemplate')}
                searchLabel={t('favorites.search')}
                emptyHint={t(loading ? 'favorites.loading' : 'workspace.noTemplates')}
                trigger={
                  <Button variant="outline" size="sm">
                    <Sparkles />
                    {t('workspace.newFromTemplate')}
                  </Button>
                }
              />
              <Button variant="ghost" size="sm" onClick={onManageTemplates}>
                {t('workspace.manageTemplates')}
              </Button>
            </>
          ) : null}
        </div>
      </div>
      {error ? <Alert>{lineText(t, error)}</Alert> : null}
      {shared > 0 ? (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-primary/20 bg-primary/[0.04] px-4 py-3 text-sm">
          <Lightbulb className="size-4 shrink-0 text-primary" />
          <p className="min-w-0 flex-1 leading-relaxed">
            {t('workspace.sharedProviderHint', { count: shared })}
          </p>
          <Button size="sm" variant="outline" onClick={onCreateTemplate}>
            <Sparkles />
            {t('favorites.add')}
          </Button>
        </div>
      ) : null}
      <HarnessCard
        harness={harness}
        onAdd={onNewProfile}
        onEdit={onEditProfile}
        onCopy={onCopyProfile}
        onOpenTemplate={onOpenTemplate}
        onScanLocal={onScanLocal}
        switching
      />
      {template ? (
        <ModelFavoriteApplyDialog
          key={template.id}
          favorite={template}
          quickHarness={harness}
          initialMode="activate"
          initialPreview
          onClose={() => setTemplateId('')}
          onEditConnections={() => onOpenTemplate(template.id)}
        />
      ) : null}
    </section>
  );
}
