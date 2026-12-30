import {
  type HarnessSummary,
  type ProbeResult,
  type ProfilePublic,
  supportsToolModels,
  type ToolModelsHarness,
} from '@seaveyon/harness-switch-shared';
import {
  Activity,
  CircleUserRound,
  Eye,
  FileCode2,
  FileSearch,
  Loader2,
  Pencil,
  Plus,
} from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { ActivateDialog } from '@/components/activate-dialog';
import { CollectionProfileCard } from '@/components/collection-profile-card';
import { ModelFavoriteApplyDialog } from '@/components/model-favorite-apply-dialog';
import { ProfileRow } from '@/components/profile-row';
import { ToolModelsDialog } from '@/components/tool-models-dialog';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { WriteTargetsDialog } from '@/components/write-targets-dialog';
import { harnessWords } from '@/lib/harness-words';
import { useTranslation } from '@/lib/i18n';
import { errorLine, specText } from '@/lib/messages';
import { profileDisplayName, profileGroups } from '@/lib/profile-groups';
import { cn } from '@/lib/utils';
import { useAppStore } from '@/stores/app-store';
import type { FavoriteListItem } from '@/stores/slices/model-favorites';

type TemplateDialogState = {
  favorite: FavoriteListItem;
  connectionId?: string;
  targetProfile?: string;
  inspectUpdate?: boolean;
};

type HarnessCardProps = {
  harness: HarnessSummary;
  onAdd: () => void;
  onEdit: (profile: ProfilePublic) => void;
  onCopy?: (profile: ProfilePublic) => void;
  extraActions?: ReactNode;
  onOpenTemplate?: (id: string) => void;
  onScanLocal?: () => void;
  switching?: boolean;
};

export function HarnessCard({
  harness,
  onAdd,
  onEdit,
  onCopy,
  extraActions,
  onOpenTemplate,
  onScanLocal,
  switching,
}: HarnessCardProps) {
  const { t } = useTranslation();
  const favorites = useAppStore((state) => state.favorites);
  const drift = useAppStore((state) => state.drift);
  const deleteProfile = useAppStore((state) => state.deleteProfile);
  const probeProfile = useAppStore((state) => state.probeProfile);
  const setNotice = useAppStore((state) => state.setNotice);
  const [pendingName, setPendingName] = useState<string | null>(null);
  const [activating, setActivating] = useState<ProfilePublic | null>(null);
  const [activatingOfficial, setActivatingOfficial] = useState(false);
  const [previewTargetKey, setPreviewTargetKey] = useState<string | null>(null);
  const [templateDialog, setTemplateDialog] = useState<TemplateDialogState | null>(null);
  const [collection, setCollection] = useState<ToolModelsHarness | null>(null);
  const collectionTool = supportsToolModels(harness.id) ? harness.id : undefined;
  const [probeResults, setProbeResults] = useState<Record<string, ProbeResult>>({});
  const [probingNames, setProbingNames] = useState<Record<string, boolean>>({});
  const [pingingAll, setPingingAll] = useState(false);

  useEffect(() => {
    setProbeResults({});
    setProbingNames({});
  }, [harness.id]);

  const driftReport = drift?.find((entry) => entry.harness === harness.id);
  const drifted = Boolean(driftReport?.active && driftReport.status !== 'in-sync');
  const official = harness.official;
  const linkedOfficialProfile = official?.linkedProfileName
    ? harness.profiles.find((profile) => profile.name === official.linkedProfileName)
    : undefined;
  const visibleGroups = profileGroups(harness).filter(
    (group) => group.selected.name !== official?.linkedProfileName,
  );
  const pendingProfile = harness.profiles.find((profile) => profile.name === pendingName);
  const isLastDshOfficial =
    harness.id === 'dsh' &&
    pendingProfile?.extras.providerType === 'official' &&
    harness.profiles.filter((profile) => profile.extras.providerType === 'official').length === 1;
  const words = harnessWords(harness.id);
  const activeName = harness.active?.official
    ? t('harness.official')
    : (profileDisplayName(
        harness.profiles.find((profile) => profile.name === harness.active?.name),
        favorites,
      ) ??
      harness.active?.name ??
      null);

  async function pingOne(profileName: string) {
    if (probingNames[profileName]) {
      return;
    }
    setProbingNames((current) => ({ ...current, [profileName]: true }));
    try {
      const result = await probeProfile(harness.id, profileName);
      setProbeResults((current) => ({ ...current, [profileName]: result }));
    } catch (cause) {
      setNotice([errorLine(cause)]);
    } finally {
      setProbingNames((current) => {
        const next = { ...current };
        delete next[profileName];
        return next;
      });
    }
  }

  async function pingAllVisible() {
    if (pingingAll || visibleGroups.length === 0) {
      return;
    }
    setPingingAll(true);
    try {
      const names = visibleGroups.map((group) => group.selected.name);
      await Promise.allSettled(names.map((name) => pingOne(name)));
    } finally {
      setPingingAll(false);
    }
  }

  const showsEmptyState = visibleGroups.length === 0 && !linkedOfficialProfile;
  const firstTargetLabel = harness.targets[0]
    ? specText(t, harness.targets[0].labelCode, harness.targets[0].label)
    : null;
  const officialActionLabel =
    harness.active === null ? t('harness.officialUse') : t('harness.officialSwitch');

  const officialRow = official?.available ? (
    <div
      className={cn(
        'workspace-surface flex items-center justify-between gap-3 px-4 py-3.5 transition-colors',
        official.active
          ? 'border-primary/40 border-l-2 border-l-primary bg-primary/[0.03]'
          : 'hover:border-foreground/20',
      )}
    >
      <div className="flex min-w-0 items-center gap-3">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-md border bg-muted/60 text-muted-foreground">
          <CircleUserRound className="size-4" />
        </span>
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <p className="text-sm font-medium">{t(official.titleCode)}</p>
            {official.active ? <Badge>{t('harness.active')}</Badge> : null}
          </div>
          <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
            {t(official.hintCode)}
          </p>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {!official.active ? (
          <Button size="sm" variant="outline" onClick={() => setActivatingOfficial(true)}>
            {officialActionLabel}
          </Button>
        ) : null}
        {linkedOfficialProfile ? (
          <Button
            size="icon"
            variant="ghost"
            className="size-8"
            aria-label={t('harness.edit', { name: linkedOfficialProfile.name })}
            onClick={() => onEdit(linkedOfficialProfile)}
          >
            <Pencil />
          </Button>
        ) : null}
      </div>
    </div>
  ) : null;

  const writeTargetsContent =
    harness.targets.length === 0 ? (
      <span className="font-mono text-xs text-muted-foreground">{t('harness.noTargetFile')}</span>
    ) : (
      <>
        {harness.targets.map((target) => {
          const label = specText(t, target.labelCode, target.label);
          return (
            <button
              key={target.key}
              type="button"
              title={target.path}
              onClick={() => setPreviewTargetKey(target.key)}
              className="group inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded border bg-muted/45 px-2 py-0.5 font-mono text-xs text-foreground transition-colors hover:border-primary/40 hover:bg-accent/50 focus-visible:outline-2 focus-visible:outline-ring"
            >
              <FileCode2 className="size-3 shrink-0 text-muted-foreground transition-colors group-hover:text-primary" />
              <span className="max-w-[16rem] truncate">{label}</span>
            </button>
          );
        })}
        <Button
          variant="ghost"
          size="sm"
          className="ml-auto h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
          onClick={() => setPreviewTargetKey(harness.targets[0]!.key)}
        >
          <Eye className="size-3.5" />
          {t('harness.previewTargets')}
        </Button>
      </>
    );

  return (
    <div className="space-y-4">
      {!showsEmptyState ? (
        <div className="workspace-surface flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <span
              className={cn(
                'size-2 shrink-0 rounded-full',
                activeName === null ? 'bg-muted-foreground/35' : 'bg-emerald-500',
              )}
            />
            <h4 className="truncate text-sm font-medium">
              {activeName === null
                ? t('harness.inactiveSummary')
                : t('harness.activeNamed', { name: activeName })}
            </h4>
            {activeName !== null || !switching ? (
              <span className="text-xs text-muted-foreground">{t(words.applied)}</span>
            ) : null}
          </div>

          <span aria-hidden className="hidden h-4 w-px bg-border sm:block" />

          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
            <span className="mr-0.5 text-xs text-muted-foreground">
              {t('harness.writeTargets')}
            </span>
            {writeTargetsContent}
          </div>
        </div>
      ) : null}

      <section className="space-y-3">
        {!showsEmptyState || !switching || collectionTool || extraActions ? (
          <div className="flex items-center justify-between gap-3">
            <div>
              {!switching ? <h3 className="text-sm font-semibold">{t(words.collection)}</h3> : null}
              {!showsEmptyState ? (
                <p className="text-xs text-muted-foreground">
                  {t('harness.profileCount', { count: visibleGroups.length })}
                </p>
              ) : null}
            </div>
            <div className="flex items-center gap-2">
              {visibleGroups.length > 0 ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-8 gap-1.5 text-xs"
                  disabled={pingingAll}
                  onClick={() => void pingAllVisible()}
                >
                  {pingingAll ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <Activity className="size-3.5" />
                  )}
                  {pingingAll ? t('probe.pingingAll') : t('probe.pingAll')}
                </Button>
              ) : null}
              {collectionTool ? (
                <Button variant="outline" size="sm" onClick={() => setCollection(collectionTool)}>
                  {t('toolModels.manage')}
                </Button>
              ) : null}
              {extraActions}
            </div>
          </div>
        ) : null}

        {showsEmptyState ? (
          <div className="grid gap-4 md:grid-cols-[1.4fr_1fr]">
            <div className="workspace-surface flex flex-col justify-between gap-6 p-6 sm:p-7">
              <div className="space-y-3">
                <div className="inline-flex items-center gap-2 font-mono text-[11px] text-muted-foreground">
                  <span
                    className={cn(
                      'size-2 rounded-full',
                      activeName === null ? 'bg-muted-foreground/40' : 'bg-emerald-500',
                    )}
                  />
                  <span>
                    {activeName === null
                      ? t('harness.inactiveSummary')
                      : t('harness.activeNamed', { name: activeName })}
                  </span>
                </div>
                <div className="space-y-1.5">
                  <h3 className="text-lg font-semibold tracking-tight text-foreground">
                    {t('harness.noProfiles')}
                  </h3>
                  <p className="max-w-md text-sm leading-relaxed text-muted-foreground">
                    {firstTargetLabel
                      ? t('harness.noProfilesHintWithTarget', { target: firstTargetLabel })
                      : t('harness.noProfilesHint')}
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2.5">
                <Button onClick={onAdd}>
                  <Plus />
                  {t('workspace.newConfiguration')}
                </Button>
                {onScanLocal ? (
                  <Button variant="outline" onClick={onScanLocal}>
                    <FileSearch />
                    {t('harness.scanExisting')}
                  </Button>
                ) : null}
              </div>
            </div>

            <div className="flex flex-col gap-3">
              {officialRow}
              <div className="workspace-surface flex flex-1 flex-col justify-between gap-3 p-4">
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                      {t('harness.writeTargets')}
                    </span>
                    {harness.targets.length > 0 ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-6 gap-1 px-1.5 text-xs text-muted-foreground hover:text-foreground"
                        onClick={() => setPreviewTargetKey(harness.targets[0]!.key)}
                      >
                        <Eye className="size-3.5" />
                        {t('harness.previewTargets')}
                      </Button>
                    ) : null}
                  </div>
                  {harness.targets.length === 0 ? (
                    <p className="font-mono text-xs text-muted-foreground">
                      {t('harness.noTargetFile')}
                    </p>
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      {harness.targets.map((target) => {
                        const label = specText(t, target.labelCode, target.label);
                        return (
                          <button
                            key={target.key}
                            type="button"
                            title={target.path}
                            onClick={() => setPreviewTargetKey(target.key)}
                            className="group inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-md border bg-muted/35 px-2.5 py-1.5 text-left transition-colors hover:border-primary/40 hover:bg-accent/40 focus-visible:outline-2 focus-visible:outline-ring"
                          >
                            <FileCode2 className="size-3.5 shrink-0 text-muted-foreground group-hover:text-primary" />
                            <span className="truncate font-mono text-xs font-medium text-foreground">
                              {label}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        ) : (
          <div className="space-y-2">
            {officialRow}
            {visibleGroups.map((group) => {
              if (group.favoriteId) {
                const targetName = group.selected.name;
                return (
                  <CollectionProfileCard
                    key={group.id}
                    group={group}
                    harness={harness}
                    switching={switching}
                    drifted={drifted}
                    probeResult={probeResults[targetName]}
                    probing={Boolean(probingNames[targetName])}
                    onPing={(profileName) => void pingOne(profileName)}
                    onActivate={setActivating}
                    onOpenTemplate={onOpenTemplate}
                    onInspectUpdate={(favorite) =>
                      setTemplateDialog({ favorite, inspectUpdate: true })
                    }
                  />
                );
              }
              const profile = group.selected;
              const active =
                harness.active?.official !== true && harness.active?.name === profile.name;
              return (
                <ProfileRow
                  key={profile.name}
                  profile={profile}
                  harness={harness}
                  active={active}
                  switching={switching}
                  drifted={drifted}
                  probeResult={probeResults[profile.name]}
                  probing={Boolean(probingNames[profile.name])}
                  onPing={() => void pingOne(profile.name)}
                  onOpenTemplate={onOpenTemplate}
                  onInspectUpdate={(favorite, target) =>
                    setTemplateDialog({
                      favorite,
                      connectionId: target.modelFavorite?.connectionId,
                      targetProfile: target.name,
                      inspectUpdate: true,
                    })
                  }
                  onSwitchTemplateModel={(favorite, target, connectionId) =>
                    setTemplateDialog({
                      favorite,
                      connectionId,
                      targetProfile: target.name,
                    })
                  }
                  onEdit={onEdit}
                  onCopy={onCopy}
                  setActivating={setActivating}
                  setPendingName={setPendingName}
                />
              );
            })}
          </div>
        )}
      </section>
      {collection ? (
        <ToolModelsDialog harness={collection} onClose={() => setCollection(null)} />
      ) : null}
      {activating ? (
        <ActivateDialog
          harness={harness}
          profile={activating}
          open
          onOpenChange={(open) => !open && setActivating(null)}
        />
      ) : null}
      {activatingOfficial ? (
        <ActivateDialog
          harness={harness}
          official
          open
          onOpenChange={(open) => !open && setActivatingOfficial(false)}
        />
      ) : null}
      {previewTargetKey !== null ? (
        <WriteTargetsDialog
          harness={harness}
          initialKey={previewTargetKey}
          open
          onOpenChange={(open) => !open && setPreviewTargetKey(null)}
        />
      ) : null}
      {templateDialog ? (
        <ModelFavoriteApplyDialog
          key={`${templateDialog.favorite.id}/${templateDialog.targetProfile ?? ''}/${templateDialog.connectionId ?? ''}/${templateDialog.inspectUpdate ? 'update' : 'switch'}`}
          favorite={templateDialog.favorite}
          quickHarness={harness}
          initialChannel={templateDialog.connectionId}
          targetProfile={templateDialog.targetProfile}
          inspectUpdate={templateDialog.inspectUpdate}
          initialMode="activate"
          initialPreview
          onClose={() => setTemplateDialog(null)}
          onEditConnections={
            onOpenTemplate ? () => onOpenTemplate(templateDialog.favorite.id) : undefined
          }
        />
      ) : null}
      <AlertDialog
        open={pendingName !== null}
        onOpenChange={(open) => !open && setPendingName(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('harness.deleteTitle')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('harness.deleteBody', {
                harness: harness.label,
                profile: pendingName ?? '',
                extra: isLastDshOfficial
                  ? t('harness.deleteDshOfficialExtra')
                  : harness.mode === 'additive'
                    ? t('harness.deleteAdditiveExtra')
                    : '',
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (pendingName) {
                  void deleteProfile(harness.id, pendingName);
                }
              }}
            >
              {t('common.delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
