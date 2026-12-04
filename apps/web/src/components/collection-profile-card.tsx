import type {
  HarnessSummary,
  ProfilePublic,
  ToolModelOption,
} from '@seaveyon/harness-switch-shared';
import { Loader2, Play } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { harnessWords } from '@/lib/harness-words';
import { useTranslation } from '@/lib/i18n';
import { errorLine } from '@/lib/messages';
import type { ProfileGroup } from '@/lib/profile-groups';
import { cn } from '@/lib/utils';
import { useAppStore } from '@/stores/app-store';
import type { FavoriteListItem } from '@/stores/slices/model-favorites';

function collectionOptionLabel(option: ToolModelOption, all: readonly ToolModelOption[]): string {
  const duplicate = all.filter((entry) => entry.model === option.model).length > 1;
  return duplicate ? `${option.model} (${option.providerId})` : option.model;
}

/**
 * One template binding is one configuration. Its model menu only selects the default
 * model inside that configuration; it never creates another profile identity.
 */
export function CollectionProfileCard({
  group,
  harness,
  switching,
  onActivate,
  onOpenTemplate,
  onInspectUpdate,
}: {
  group: ProfileGroup;
  harness: HarnessSummary;
  switching?: boolean;
  onActivate(profile: ProfilePublic): void;
  onOpenTemplate?(id: string): void;
  onInspectUpdate?(favorite: FavoriteListItem): void;
}) {
  const { t } = useTranslation();
  const words = harnessWords(harness.id);
  const favorites = useAppStore((state) => state.favorites);
  const activateProfile = useAppStore((state) => state.activateProfile);
  const setNotice = useAppStore((state) => state.setNotice);
  const favorite = favorites?.find((entry) => entry.id === group.favoriteId);
  const [switchingModel, setSwitchingModel] = useState(false);
  const [optimisticItemId, setOptimisticItemId] = useState('');
  const [chosenInactiveId, setChosenInactiveId] = useState('');
  const base = group.selected;
  const options = base.toolModelOptions ?? [];
  const activeName = harness.active?.official ? undefined : harness.active?.name;
  const activeId = harness.active?.official ? undefined : harness.active?.toolModelId;
  const active = group.profiles.some((profile) =>
    profile.toolModelId ? profile.toolModelId === activeId : profile.name === activeName,
  );
  useEffect(() => {
    setChosenInactiveId('');
  }, [active, base.toolModelItemId]);
  const currentItemId = active
    ? harness.active?.toolModelItemId
    : chosenInactiveId || base.toolModelItemId;
  const effectiveItemId =
    active && switchingModel && optimisticItemId ? optimisticItemId : currentItemId;
  const selectedOption =
    options.find((option) => option.id === effectiveItemId) ??
    options.find((option) => option.id === base.toolModelItemId) ??
    options[0];
  const selected: ProfilePublic = selectedOption
    ? {
        ...base,
        toolModelItemId: selectedOption.id,
        model: selectedOption.model,
        baseUrl: selectedOption.baseUrl,
        providerId: selectedOption.providerId,
        providerEndpoint: selectedOption.providerEndpoint,
      }
    : base;
  const shownBaseUrl = selected.baseUrl;
  const shownModel = selected.model;

  async function switchCollectionModel(itemId?: string) {
    if (switchingModel) {
      return;
    }
    setSwitchingModel(true);
    setOptimisticItemId(itemId ?? '');
    try {
      await activateProfile(harness.id, base.name, itemId);
    } catch (cause) {
      setNotice([errorLine(cause)]);
    } finally {
      setSwitchingModel(false);
      setOptimisticItemId('');
    }
  }
  const needsUpdate = !!favorite?.references.some(
    (ref) =>
      ref.harness === harness.id &&
      ref.needsUpdate &&
      (group.profiles.some((profile) => profile.name === ref.name) ||
        options.some((option) => option.name === ref.name)),
  );
  return (
    <div
      className={cn(
        'flex flex-col gap-4 rounded-xl border bg-card px-4 py-4 shadow-[0_10px_28px_-26px_rgb(36_39_70/0.38)] transition-[border-color,background-color,box-shadow] sm:flex-row sm:items-center sm:justify-between',
        active
          ? 'border-primary/20 bg-primary/[0.035] shadow-[0_12px_30px_-24px_rgb(99_91_255/0.35)]'
          : 'hover:border-primary/15 hover:bg-card/85',
      )}
    >
      <div className="flex min-w-0 items-start gap-3">
        <span
          className={cn(
            'mt-2 size-2 shrink-0 rounded-full',
            active ? 'bg-primary' : 'bg-muted-foreground/30',
          )}
        />
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <p className="font-medium">{favorite?.name ?? group.selected.name}</p>
            {group.favoriteId ? (
              <Button
                size="sm"
                variant="outline"
                title={t('favorites.edit')}
                className="h-6 rounded-full px-2 text-xs"
                disabled={!onOpenTemplate}
                onClick={() => onOpenTemplate?.(group.favoriteId!)}
              >
                {t('templates.tag')}
              </Button>
            ) : null}
            {active ? <Badge>{t(words.appliedBadge)}</Badge> : null}
            {needsUpdate && favorite ? (
              <Button
                size="sm"
                variant="outline"
                className="h-6 rounded-full border-amber-500/30 bg-amber-500/10 px-2.5 text-xs font-medium text-amber-700 hover:bg-amber-500/20 dark:text-amber-300"
                disabled={!onInspectUpdate}
                onClick={() => onInspectUpdate?.(favorite)}
              >
                {t('favorites.needsUpdate')}
              </Button>
            ) : null}
            <Badge variant="outline">
              {t('favorites.scheme.collectionProfile', { count: options.length })}
            </Badge>
          </div>
          <p className="mt-1 truncate font-mono text-xs text-muted-foreground">{shownBaseUrl}</p>
          <p title={shownModel} className="mt-0.5 truncate font-mono text-xs text-muted-foreground">
            {shownModel}
          </p>
        </div>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 self-end sm:self-auto">
        <Select
          value={selectedOption?.id ?? base.name}
          disabled={switchingModel}
          onValueChange={(nextId) => {
            if (!active) {
              setChosenInactiveId(nextId);
              return;
            }
            if (nextId === harness.active?.toolModelItemId) {
              return;
            }
            void switchCollectionModel(nextId);
          }}
        >
          <SelectTrigger
            aria-label={t('favorites.scheme.startModel')}
            className="h-9 w-56 font-mono text-xs"
          >
            {switchingModel ? <Loader2 className="size-3.5 shrink-0 animate-spin" /> : null}
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {options.map((option) => (
              <SelectItem key={option.id} value={option.id} className="font-mono text-xs">
                {collectionOptionLabel(option, options)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {!active ? (
          <Button
            size="sm"
            variant="outline"
            disabled={switchingModel}
            onClick={() => onActivate(selected)}
          >
            <Play />
            {t(switching ? 'workspace.useConfiguration' : words.apply)}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
