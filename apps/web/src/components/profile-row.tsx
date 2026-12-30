import {
  type FavoriteConnection,
  favoriteToolModelConnections,
  type HarnessSummary,
  type ProbeResult,
  type ProfilePublic,
} from '@seaveyon/harness-switch-shared';
import { Copy, Eye, Loader2, MoreHorizontal, Pencil, Play, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { FavoriteLinkStatus } from '@/components/model-favorites/link-status';
import { ProfilePingButton } from '@/components/profile-ping-badge';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { configuredModel } from '@/lib/configured-model';
import { harnessWords } from '@/lib/harness-words';
import { useTranslation } from '@/lib/i18n';
import { errorLine } from '@/lib/messages';
import { rotateStandalonePrimaryModel, standaloneModelOptions } from '@/lib/profile-models';
import { cn } from '@/lib/utils';
import { useAppStore } from '@/stores/app-store';
import type { FavoriteListItem } from '@/stores/slices/model-favorites';

function connectionOptionLabel(
  option: FavoriteConnection,
  all: readonly FavoriteConnection[],
): string {
  const duplicate =
    all.filter((entry) => entry.requestModelId === option.requestModelId).length > 1;
  return duplicate ? `${option.requestModelId} (${option.label})` : option.requestModelId;
}

export function requiresDiffConfirmation(
  harness: HarnessSummary,
  profile: ProfilePublic,
  drifted: boolean,
): boolean {
  if (drifted) {
    return true;
  }
  if (
    harness.id === 'codex' &&
    (profile.extras.authMode === 'openai_auth' || profile.overriddenTargets.includes('auth'))
  ) {
    return true;
  }
  return false;
}

export function ProfileRow({
  profile,
  harness,
  active,
  switching,
  drifted = false,
  probeResult,
  probing = false,
  onPing,
  onOpenTemplate,
  onInspectUpdate,
  onSwitchTemplateModel,
  onEdit,
  onCopy,
  setActivating,
  setPendingName,
}: {
  profile: ProfilePublic;
  harness: HarnessSummary;
  active: boolean;
  switching?: boolean;
  drifted?: boolean;
  probeResult?: ProbeResult;
  probing?: boolean;
  onPing?(): void;
  onOpenTemplate?(id: string): void;
  onInspectUpdate?(favorite: FavoriteListItem, profile: ProfilePublic): void;
  onSwitchTemplateModel?(
    favorite: FavoriteListItem,
    profile: ProfilePublic,
    connectionId: string,
  ): void;
  onEdit(profile: ProfilePublic): void;
  onCopy?(profile: ProfilePublic): void;
  setActivating(profile: ProfilePublic): void;
  setPendingName(name: string): void;
}) {
  const { t } = useTranslation();
  const words = harnessWords(harness.id);
  const favorites = useAppStore((state) => state.favorites);
  const loadFavorites = useAppStore((state) => state.loadFavorites);
  const activateProfile = useAppStore((state) => state.activateProfile);
  const updateProfile = useAppStore((state) => state.updateProfile);
  const quickSwitchFavoriteModel = useAppStore((state) => state.quickSwitchFavoriteModel);
  const setNotice = useAppStore((state) => state.setNotice);
  const favoriteId = profile.modelFavorite?.favoriteId;
  useEffect(() => {
    if (favoriteId && favorites === null) {
      void loadFavorites();
    }
  }, [favoriteId, favorites, loadFavorites]);

  const favorite = favorites?.find((entry) => entry.id === favoriteId);
  const reference = favorite?.references.find(
    (entry) => entry.harness === profile.harness && entry.name === profile.name,
  );
  const tiersMode = harness.id === 'claude' && favorite?.toolBindings?.claude?.mode === 'tiers';
  const modelOptions =
    favorite && !tiersMode && profile.overriddenTargets.length === 0 && !reference?.diverged
      ? favoriteToolModelConnections(favorite, harness.id)
      : [];
  const standaloneOptions = standaloneModelOptions(profile);
  const currentConnectionId = profile.modelFavorite?.connectionId ?? '';
  const [switchingModel, setSwitchingModel] = useState(false);
  const [quickBusy, setQuickBusy] = useState(false);
  const [optimisticId, setOptimisticId] = useState('');
  const [chosenInactiveId, setChosenInactiveId] = useState('');
  useEffect(() => {
    setChosenInactiveId('');
  }, [currentConnectionId, active]);

  const effectiveId = active
    ? switchingModel && optimisticId
      ? optimisticId
      : currentConnectionId
    : chosenInactiveId || currentConnectionId;
  const showModelSelect =
    modelOptions.length > 1 ||
    (modelOptions.length === 1 && modelOptions[0]!.id !== currentConnectionId);
  const showStandaloneSelect = !showModelSelect && standaloneOptions.length > 1;
  const selectedOption = modelOptions.find((entry) => entry.id === effectiveId) ?? modelOptions[0];
  const shownModel =
    showModelSelect && selectedOption ? selectedOption.requestModelId : configuredModel(profile, t);

  async function switchTemplateModel(nextId: string) {
    if (!favorite || switchingModel) {
      return;
    }
    setSwitchingModel(true);
    setOptimisticId(nextId);
    try {
      const outcome = await quickSwitchFavoriteModel(favorite, harness.id, profile.name, nextId);
      if (outcome === 'blocked') {
        onSwitchTemplateModel?.(favorite, profile, nextId);
      }
    } catch (cause) {
      setNotice([errorLine(cause)]);
    } finally {
      setSwitchingModel(false);
      setOptimisticId('');
    }
  }

  async function switchStandaloneModel(nextModel: string) {
    if (switchingModel || nextModel === profile.model) {
      return;
    }
    setSwitchingModel(true);
    try {
      const rotated = rotateStandalonePrimaryModel(profile, nextModel);
      await updateProfile(harness.id, profile.name, rotated);
    } catch (cause) {
      setNotice([errorLine(cause)]);
    } finally {
      setSwitchingModel(false);
    }
  }

  function openPreviewDialog() {
    if (favorite && selectedOption && selectedOption.id !== currentConnectionId) {
      onSwitchTemplateModel?.(favorite, profile, selectedOption.id);
    } else {
      setActivating(profile);
    }
  }

  async function primarySwitch() {
    if (quickBusy || switchingModel) {
      return;
    }
    if (favorite && selectedOption && selectedOption.id !== currentConnectionId) {
      onSwitchTemplateModel?.(favorite, profile, selectedOption.id);
      return;
    }
    // Template-linked cross-profile activation preserves the preview confirmation flow.
    if (favoriteId || requiresDiffConfirmation(harness, profile, drifted)) {
      openPreviewDialog();
      return;
    }
    setQuickBusy(true);
    try {
      await activateProfile(harness.id, profile.name, profile.toolModelItemId);
    } catch (cause) {
      setNotice([errorLine(cause)]);
    } finally {
      setQuickBusy(false);
    }
  }

  return (
    <div
      key={profile.name}
      className={cn(
        'flex flex-col gap-3 rounded-xl border bg-card px-4 py-3 shadow-xs transition-colors sm:flex-row sm:items-center sm:justify-between',
        active
          ? 'border-primary/35 border-l-2 border-l-primary bg-primary/[0.03]'
          : 'hover:border-primary/20 hover:bg-muted/20',
      )}
    >
      <div className="flex min-w-0 items-start gap-3">
        <span
          className={cn(
            'mt-2 size-2 shrink-0 rounded-full',
            active ? 'bg-emerald-500' : 'bg-muted-foreground/30',
          )}
        />
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm font-medium">{profile.name}</p>
            {favoriteId ? (
              <Button
                size="sm"
                variant="outline"
                title={t('favorites.edit')}
                className="h-5 rounded-md px-1.5 text-[11px]"
                disabled={!onOpenTemplate}
                onClick={() => onOpenTemplate?.(favoriteId)}
              >
                {t('templates.tag')}
              </Button>
            ) : null}
            {active ? <Badge>{t(words.appliedBadge)}</Badge> : null}
            {reference?.needsUpdate && favorite ? (
              <Button
                size="sm"
                variant="outline"
                className="h-5 rounded-md border-amber-500/30 bg-amber-500/10 px-2 text-[11px] font-medium text-amber-700 hover:bg-amber-500/20 dark:text-amber-300"
                disabled={!onInspectUpdate}
                onClick={() => onInspectUpdate?.(favorite, profile)}
              >
                {t('favorites.needsUpdate')}
              </Button>
            ) : null}
            {profile.overriddenTargets.length > 0 ? (
              <Badge variant="outline">{t('harness.manualOverride')}</Badge>
            ) : null}
          </div>
          <p className="mt-0.5 truncate font-mono text-xs text-muted-foreground">
            {profile.baseUrl}
          </p>
          <p title={shownModel} className="mt-0.5 truncate font-mono text-xs text-muted-foreground">
            {shownModel}
          </p>
          {profile.modelFavorite ? <FavoriteLinkStatus profile={profile} /> : null}
        </div>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 self-end sm:self-auto">
        {onPing ? (
          <ProfilePingButton
            profileName={profile.name}
            result={probeResult}
            pending={probing}
            disabled={switchingModel || quickBusy}
            onPing={onPing}
          />
        ) : null}
        {showModelSelect && selectedOption ? (
          <Select
            value={selectedOption.id}
            disabled={switchingModel}
            onValueChange={(nextId) => {
              if (!active) {
                setChosenInactiveId(nextId);
                return;
              }
              if (nextId === currentConnectionId) {
                return;
              }
              void switchTemplateModel(nextId);
            }}
          >
            <SelectTrigger
              aria-label={t('favorites.scheme.startModel')}
              className="h-8 w-52 font-mono text-xs"
            >
              {switchingModel ? <Loader2 className="size-3.5 shrink-0 animate-spin" /> : null}
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {modelOptions.map((option) => (
                <SelectItem key={option.id} value={option.id} className="font-mono text-xs">
                  {connectionOptionLabel(option, modelOptions)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : showStandaloneSelect ? (
          <Select
            value={profile.model}
            disabled={switchingModel}
            onValueChange={(nextModel) => void switchStandaloneModel(nextModel)}
          >
            <SelectTrigger
              aria-label={t('favorites.scheme.startModel')}
              className="h-8 w-52 font-mono text-xs"
            >
              {switchingModel ? <Loader2 className="size-3.5 shrink-0 animate-spin" /> : null}
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {standaloneOptions.map((option) => (
                <SelectItem key={option.id} value={option.id} className="font-mono text-xs">
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : null}
        {!active ? (
          <Button
            size="sm"
            variant="outline"
            disabled={switchingModel || quickBusy}
            onClick={() => void primarySwitch()}
          >
            {quickBusy ? <Loader2 className="animate-spin" /> : <Play />}
            {t(switching ? 'workspace.useConfiguration' : words.apply)}
          </Button>
        ) : null}
        {!favoriteId ? (
          <Button
            size="icon"
            variant="ghost"
            className="size-8"
            aria-label={t('harness.edit', { name: profile.name })}
            onClick={() => onEdit(profile)}
          >
            <Pencil />
          </Button>
        ) : null}
        <DropdownMenu
          label={`${t('harness.moreActions')} ${profile.name}`}
          trigger={
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="size-8"
              aria-label={`${t('harness.moreActions')} ${profile.name}`}
            >
              <MoreHorizontal />
            </Button>
          }
        >
          {(close) => (
            <>
              {!active ? (
                <DropdownMenuItem
                  onClick={() => {
                    close();
                    openPreviewDialog();
                  }}
                >
                  <Eye className="mr-2 size-4 text-muted-foreground" />
                  {t('harness.previewSwitchDiff')}
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuItem
                aria-label={t('harness.copy', { name: profile.name })}
                onClick={() => {
                  close();
                  onCopy?.(profile);
                }}
              >
                <Copy className="mr-2 size-4 text-muted-foreground" />
                {t('harness.copyAction')}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                destructive
                disabled={active}
                title={active ? t('harness.deleteBlocked') : undefined}
                aria-label={t('harness.delete', { name: profile.name })}
                onClick={() => {
                  close();
                  setPendingName(profile.name);
                }}
              >
                <Trash2 className="mr-2 size-4" />
                {t('harness.deleteAction')}
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenu>
      </div>
    </div>
  );
}
