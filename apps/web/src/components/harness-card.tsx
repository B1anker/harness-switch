import type { HarnessSummary, ProfilePublic } from '@seaveyon/harness-switch-shared';
import { CircleUserRound, Eye, FileCode2, Pencil, Plus, ShieldCheck } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { ActivateDialog } from '@/components/activate-dialog';
import { CollectionProfileCard } from '@/components/collection-profile-card';
import { ModelFavoriteApplyDialog } from '@/components/model-favorite-apply-dialog';
import { ProfileRow } from '@/components/profile-row';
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
import { Card, CardContent, CardDescription, CardTitle } from '@/components/ui/card';
import { WriteTargetsDialog } from '@/components/write-targets-dialog';
import { harnessWords } from '@/lib/harness-words';
import { useTranslation } from '@/lib/i18n';
import { specText } from '@/lib/messages';
import { profileDisplayName, profileGroups } from '@/lib/profile-groups';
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
  switching?: boolean;
};

export function HarnessCard({
  harness,
  onAdd,
  onEdit,
  onCopy,
  extraActions,
  onOpenTemplate,
  switching,
}: HarnessCardProps) {
  const { t } = useTranslation();
  const favorites = useAppStore((state) => state.favorites);
  const deleteProfile = useAppStore((state) => state.deleteProfile);
  const [pendingName, setPendingName] = useState<string | null>(null);
  const [activating, setActivating] = useState<ProfilePublic | null>(null);
  const [activatingOfficial, setActivatingOfficial] = useState(false);
  const [previewTargetKey, setPreviewTargetKey] = useState<string | null>(null);
  const [templateDialog, setTemplateDialog] = useState<TemplateDialogState | null>(null);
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
  // The stored name of the official entry is data on disk, so the display text
  // comes from the `official` flag rather than from matching the name.
  const words = harnessWords(harness.id);
  const activeName = harness.active?.official
    ? t('harness.official')
    : (profileDisplayName(
        harness.profiles.find((profile) => profile.name === harness.active?.name),
        favorites,
      ) ??
      harness.active?.name ??
      null);

  return (
    <div className="space-y-6">
      <Card className="overflow-hidden border-primary/10">
        <CardContent className="p-5 sm:p-6">
          <div>
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <span className="size-2 rounded-full bg-primary shadow-[0_0_0_4px_rgb(99_91_255/0.1)]" />
              {t(words.applied)}
            </div>
            <CardTitle className="mt-3 truncate text-xl">
              {activeName === null
                ? t('harness.inactive')
                : t('harness.activeNamed', { name: activeName })}
            </CardTitle>
            <CardDescription className="mt-1">
              {activeName === null
                ? t('harness.currentInactive')
                : t('harness.current', { name: activeName })}
            </CardDescription>
          </div>
          <div className="mt-5 border-t pt-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <p className="text-xs font-medium text-muted-foreground">
                  {t('harness.writeTargets')}
                </p>
                {harness.targets.length > 0 ? (
                  <Badge variant="secondary" className="px-1.5 py-0 text-[11px]">
                    {harness.targets.length}
                  </Badge>
                ) : null}
              </div>
              {harness.targets.length > 0 ? (
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 gap-1.5 px-2.5 text-xs"
                  onClick={() => setPreviewTargetKey(harness.targets[0]!.key)}
                >
                  <Eye className="size-3.5" />
                  {t('harness.previewTargets')}
                </Button>
              ) : null}
            </div>
            {harness.targets.length === 0 ? (
              <p className="mt-2 font-mono text-sm text-muted-foreground">
                {t('harness.noTargetFile')}
              </p>
            ) : (
              <div className="mt-2.5 grid gap-2">
                {harness.targets.map((target) => (
                  <button
                    key={target.key}
                    type="button"
                    onClick={() => setPreviewTargetKey(target.key)}
                    className="group flex w-full cursor-pointer flex-col gap-1 rounded-lg border bg-muted/20 px-3 py-2 text-left transition-colors hover:border-primary/25 hover:bg-muted/45 focus-visible:outline-2 focus-visible:outline-ring"
                  >
                    <span className="flex items-center gap-2">
                      <FileCode2 className="size-3.5 shrink-0 text-muted-foreground transition-colors group-hover:text-primary" />
                      <span className="font-mono text-xs font-medium text-foreground">
                        {specText(t, target.labelCode, target.label)}
                      </span>
                      <Badge
                        variant="outline"
                        className="px-1.5 py-0 font-mono text-[10px] uppercase"
                      >
                        {target.format}
                      </Badge>
                      <Eye className="ml-auto size-3.5 shrink-0 text-muted-foreground opacity-60 transition-opacity group-hover:opacity-100" />
                    </span>
                    <span className="break-all pl-5.5 font-mono text-xs leading-relaxed text-muted-foreground">
                      {target.path}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="mt-5 flex items-start gap-3 border-t pt-4 text-sm text-muted-foreground">
            <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/[0.08] text-primary">
              <ShieldCheck className="size-4" />
            </span>
            <div className="space-y-1 pt-1 leading-relaxed">
              <p>{t('harness.overwriteWarning')}</p>
              {harness.id === 'claude-desktop' && harness.envNoteCode ? (
                <p>{t(harness.envNoteCode)}</p>
              ) : null}
            </div>
          </div>
        </CardContent>
      </Card>

      <section>
        <div className="mb-3 flex items-center justify-between gap-3">
          <div>
            {!switching ? <h3 className="text-sm font-semibold">{t(words.collection)}</h3> : null}
            <p className="mt-1 text-xs text-muted-foreground">
              {t('harness.profileCount', { count: visibleGroups.length })}
            </p>
          </div>
          {extraActions}
        </div>

        <div className="space-y-3">
          {official?.available ? (
            <div className="flex items-center justify-between gap-3 rounded-xl border bg-card px-4 py-4 shadow-[0_10px_28px_-26px_rgb(36_39_70/0.38)]">
              <div className="flex min-w-0 items-center gap-3">
                <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-muted text-muted-foreground">
                  <CircleUserRound className="size-4" />
                </span>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <p className="font-medium">{t(official.titleCode)}</p>
                    {official.active ? (
                      <Badge variant="secondary">{t('harness.active')}</Badge>
                    ) : null}
                  </div>
                  <p className="mt-0.5 text-xs text-muted-foreground">{t(official.hintCode)}</p>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <Button
                  size="sm"
                  variant={official.active ? 'secondary' : 'outline'}
                  disabled={official.active}
                  onClick={() => setActivatingOfficial(true)}
                >
                  {official.active ? t('harness.officialActive') : t('harness.officialSwitch')}
                </Button>
                {linkedOfficialProfile ? (
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label={t('harness.edit', { name: linkedOfficialProfile.name })}
                    onClick={() => onEdit(linkedOfficialProfile)}
                  >
                    <Pencil />
                  </Button>
                ) : null}
              </div>
            </div>
          ) : null}
          {visibleGroups.length === 0 && !linkedOfficialProfile ? (
            <div className="rounded-xl border border-dashed bg-card/60 px-5 py-8 text-center">
              <p className="text-sm text-muted-foreground">{t('harness.noProfiles')}</p>
              <Button className="mt-4" size="sm" onClick={onAdd}>
                <Plus />
                {t('harness.newProfile')}
              </Button>
            </div>
          ) : visibleGroups.length > 0 ? (
            visibleGroups.map((group) => {
              if (group.favoriteId) {
                return (
                  <CollectionProfileCard
                    key={group.id}
                    group={group}
                    harness={harness}
                    switching={switching}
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
            })
          ) : null}
        </div>
      </section>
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
