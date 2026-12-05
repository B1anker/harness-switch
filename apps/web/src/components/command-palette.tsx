import type { HarnessId, HarnessSummary, ProfilePublic } from '@seaveyon/harness-switch-shared';
import { Command } from 'cmdk';
import {
  ArrowRightLeft,
  CircleUserRound,
  History,
  KeyRound,
  Languages,
  Moon,
  Plus,
  Search,
  Sparkles,
  Sun,
  Zap,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { ActivateDialog } from '@/components/activate-dialog';
import { HarnessIcon } from '@/components/harness-icon';
import { requiresDiffConfirmation } from '@/components/profile-row';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { configuredModel } from '@/lib/configured-model';
import { useI18n, useTranslation } from '@/lib/i18n';
import { errorLine } from '@/lib/messages';
import { profileDisplayName, profileGroups } from '@/lib/profile-groups';
import { preferredTheme, toggleTheme } from '@/lib/theme';
import { useAppStore } from '@/stores/app-store';

type PendingConfirm =
  | { kind: 'profile'; harness: HarnessSummary; profile: ProfilePublic }
  | { kind: 'official'; harness: HarnessSummary };

export function CommandPalette({
  open,
  onOpenChange,
  selectedHarness,
  onSelectHarness,
  onOpenTemplates,
  onCreateTemplate,
  onOpenHistory,
  onOpenVault,
  onOpenTransfer,
  onNewProfile,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  selectedHarness?: HarnessSummary;
  onSelectHarness: (id: HarnessId) => void;
  onOpenTemplates: (id?: string) => void;
  onCreateTemplate: () => void;
  onOpenHistory: () => void;
  onOpenVault: () => void;
  onOpenTransfer: () => void;
  onNewProfile: (harnessId: HarnessId) => void;
}) {
  const { t } = useTranslation();
  const { language, setLanguage } = useI18n();
  const harnesses = useAppStore((state) => state.harnesses);
  const favorites = useAppStore((state) => state.favorites);
  const drift = useAppStore((state) => state.drift);
  const activateProfile = useAppStore((state) => state.activateProfile);
  const activateOfficial = useAppStore((state) => state.activateOfficial);
  const setNotice = useAppStore((state) => state.setNotice);
  const [confirming, setConfirming] = useState<PendingConfirm | null>(null);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        onOpenChange(!open);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onOpenChange]);

  function runAndClose(fn: () => void) {
    onOpenChange(false);
    fn();
  }

  function isDrifted(harnessId: HarnessId): boolean {
    const report = drift?.find((entry) => entry.harness === harnessId);
    return Boolean(report?.active && report.status !== 'in-sync');
  }

  function switchProfile(harness: HarnessSummary, profile: ProfilePublic) {
    onOpenChange(false);
    onSelectHarness(harness.id);
    if (requiresDiffConfirmation(harness, profile, isDrifted(harness.id))) {
      setConfirming({ kind: 'profile', harness, profile });
      return;
    }
    void activateProfile(harness.id, profile.name, profile.toolModelItemId).catch((cause) => {
      setNotice([errorLine(cause)]);
    });
  }

  function switchOfficial(harness: HarnessSummary) {
    onOpenChange(false);
    onSelectHarness(harness.id);
    if (isDrifted(harness.id)) {
      setConfirming({ kind: 'official', harness });
      return;
    }
    void activateOfficial(harness.id).catch((cause) => {
      setNotice([errorLine(cause)]);
    });
  }

  const switchCandidates = harnesses.flatMap((harness) => {
    const groups = profileGroups(harness).filter(
      (group) => group.selected.name !== harness.official?.linkedProfileName,
    );
    const activeName = harness.active?.official ? undefined : harness.active?.name;
    const activeId = harness.active?.official ? undefined : harness.active?.toolModelId;
    const items: Array<{
      key: string;
      keywords: string;
      harness: HarnessSummary;
      label: string;
      sublabel: string;
      official?: boolean;
      profile?: ProfilePublic;
    }> = [];

    if (harness.official?.available && !harness.official.active) {
      items.push({
        key: `${harness.id}/__official__`,
        keywords: `${harness.label} ${harness.id} official ${t(harness.official.titleCode)}`,
        harness,
        label: t(harness.official.titleCode),
        sublabel: t('harness.officialSwitch'),
        official: true,
      });
    }

    for (const group of groups) {
      const profile = group.selected;
      const isActive = group.profiles.some((candidate) =>
        candidate.toolModelId ? candidate.toolModelId === activeId : candidate.name === activeName,
      );
      if (isActive) {
        continue;
      }
      const display = profileDisplayName(profile, favorites) ?? profile.name;
      const model = configuredModel(profile, t);
      items.push({
        key: `${harness.id}/${group.id}`,
        keywords: `${harness.label} ${harness.id} ${display} ${profile.name} ${model} ${profile.baseUrl}`,
        harness,
        label: display,
        sublabel: model,
        profile,
      });
    }
    return items;
  });

  const isDark = typeof document !== 'undefined' && preferredTheme() === 'dark';

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-w-xl gap-0 overflow-hidden p-0">
          <DialogTitle className="sr-only">{t('commandPalette.title')}</DialogTitle>
          <DialogDescription className="sr-only">
            {t('commandPalette.placeholder')}
          </DialogDescription>
          <Command label={t('commandPalette.title')} loop className="w-full">
            <div className="flex items-center gap-2.5 border-b px-3.5 pr-10">
              <Search className="size-4 shrink-0 text-muted-foreground" />
              <Command.Input
                autoFocus
                placeholder={t('commandPalette.placeholder')}
                className="h-11 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
              />
            </div>
            <Command.List
              className="max-h-[min(24rem,65dvh)] overflow-y-auto overscroll-contain p-1.5"
              onWheel={(event) => event.stopPropagation()}
            >
              <Command.Empty className="px-3 py-8 text-center text-xs text-muted-foreground">
                {t('commandPalette.empty')}
              </Command.Empty>

              {switchCandidates.length > 0 ? (
                <Command.Group
                  heading={t('commandPalette.groupSwitch')}
                  className="[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:text-muted-foreground"
                >
                  {switchCandidates.map((item) => (
                    <Command.Item
                      key={item.key}
                      value={item.keywords}
                      onSelect={() => {
                        if (item.official) {
                          switchOfficial(item.harness);
                        } else if (item.profile) {
                          switchProfile(item.harness, item.profile);
                        }
                      }}
                      className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm data-[selected=true]:bg-accent data-[selected=true]:text-accent-foreground"
                    >
                      <Zap className="size-3.5 shrink-0 text-primary" />
                      <HarnessIcon id={item.harness.id} />
                      <span className="font-medium">{item.harness.label}</span>
                      <span className="text-muted-foreground">/</span>
                      <span className="min-w-0 flex-1 truncate font-medium">{item.label}</span>
                      {item.official ? (
                        <CircleUserRound className="size-3.5 shrink-0 text-muted-foreground" />
                      ) : (
                        <span className="max-w-44 truncate font-mono text-xs text-muted-foreground">
                          {item.sublabel}
                        </span>
                      )}
                    </Command.Item>
                  ))}
                </Command.Group>
              ) : null}

              <Command.Group
                heading={t('commandPalette.groupHarnesses')}
                className="[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:text-muted-foreground"
              >
                {harnesses.map((harness) => (
                  <Command.Item
                    key={`go-${harness.id}`}
                    value={`tool ${harness.label} ${harness.id}`}
                    onSelect={() => runAndClose(() => onSelectHarness(harness.id))}
                    className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm data-[selected=true]:bg-accent data-[selected=true]:text-accent-foreground"
                  >
                    <HarnessIcon id={harness.id} />
                    <span className="min-w-0 flex-1 truncate font-medium">{harness.label}</span>
                    <span className="truncate font-mono text-xs text-muted-foreground">
                      {harness.active?.official
                        ? t('harness.official')
                        : (harness.active?.name ?? t('harness.inactive'))}
                    </span>
                  </Command.Item>
                ))}
                {selectedHarness ? (
                  <Command.Item
                    value={`new profile ${selectedHarness.label} ${t('commandPalette.newProfileFor', { harness: selectedHarness.label })}`}
                    onSelect={() => runAndClose(() => onNewProfile(selectedHarness.id))}
                    className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm data-[selected=true]:bg-accent data-[selected=true]:text-accent-foreground"
                  >
                    <Plus className="size-4 shrink-0 text-primary" />
                    <span>
                      {t('commandPalette.newProfileFor', { harness: selectedHarness.label })}
                    </span>
                  </Command.Item>
                ) : null}
              </Command.Group>

              <Command.Group
                heading={t('commandPalette.groupTemplates')}
                className="[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:text-muted-foreground"
              >
                <Command.Item
                  value={`create template ${t('commandPalette.createTemplate')}`}
                  onSelect={() => runAndClose(onCreateTemplate)}
                  className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm data-[selected=true]:bg-accent data-[selected=true]:text-accent-foreground"
                >
                  <Sparkles className="size-4 shrink-0 text-primary" />
                  <span>{t('commandPalette.createTemplate')}</span>
                </Command.Item>
                {(favorites ?? []).map((fav) => (
                  <Command.Item
                    key={`tpl-${fav.id}`}
                    value={`template ${fav.name} ${fav.connections.map((c) => c.requestModelId).join(' ')}`}
                    onSelect={() => runAndClose(() => onOpenTemplates(fav.id))}
                    className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm data-[selected=true]:bg-accent data-[selected=true]:text-accent-foreground"
                  >
                    <Sparkles className="size-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate">
                      {t('commandPalette.openTemplate', { name: fav.name })}
                    </span>
                  </Command.Item>
                ))}
              </Command.Group>

              <Command.Group
                heading={t('commandPalette.groupActions')}
                className="[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:text-muted-foreground"
              >
                <Command.Item
                  value={`templates ${t('workspace.nav.favorites')}`}
                  onSelect={() => runAndClose(() => onOpenTemplates())}
                  className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm data-[selected=true]:bg-accent data-[selected=true]:text-accent-foreground"
                >
                  <Sparkles className="size-4 shrink-0" />
                  <span>{t('favorites.title')}</span>
                </Command.Item>
                <Command.Item
                  value={`history timeline ${t('workspace.nav.history')}`}
                  onSelect={() => runAndClose(onOpenHistory)}
                  className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm data-[selected=true]:bg-accent data-[selected=true]:text-accent-foreground"
                >
                  <History className="size-4 shrink-0" />
                  <span>{t('workspace.nav.history')}</span>
                </Command.Item>
                <Command.Item
                  value={`vault credentials ${t('nav.vault')}`}
                  onSelect={() => runAndClose(onOpenVault)}
                  className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm data-[selected=true]:bg-accent data-[selected=true]:text-accent-foreground"
                >
                  <KeyRound className="size-4 shrink-0" />
                  <span>{t('nav.vault')}</span>
                </Command.Item>
                <Command.Item
                  value={`transfer sync import export ${t('nav.transfer')}`}
                  onSelect={() => runAndClose(onOpenTransfer)}
                  className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm data-[selected=true]:bg-accent data-[selected=true]:text-accent-foreground"
                >
                  <ArrowRightLeft className="size-4 shrink-0" />
                  <span>{t('nav.transfer')}</span>
                </Command.Item>
                <Command.Item
                  value={`theme dark light ${isDark ? t('theme.toLight') : t('theme.toDark')}`}
                  onSelect={() =>
                    runAndClose(() => {
                      toggleTheme(preferredTheme());
                    })
                  }
                  className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm data-[selected=true]:bg-accent data-[selected=true]:text-accent-foreground"
                >
                  {isDark ? (
                    <Sun className="size-4 shrink-0" />
                  ) : (
                    <Moon className="size-4 shrink-0" />
                  )}
                  <span>{isDark ? t('theme.toLight') : t('theme.toDark')}</span>
                </Command.Item>
                <Command.Item
                  value={`language english chinese ${language === 'en' ? t('language.toChinese') : t('language.toEnglish')}`}
                  onSelect={() =>
                    runAndClose(() => setLanguage(language === 'en' ? 'zh-CN' : 'en'))
                  }
                  className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm data-[selected=true]:bg-accent data-[selected=true]:text-accent-foreground"
                >
                  <Languages className="size-4 shrink-0" />
                  <span>
                    {language === 'en' ? t('language.toChinese') : t('language.toEnglish')}
                  </span>
                </Command.Item>
              </Command.Group>
            </Command.List>
            <div className="border-t bg-muted/30 px-3.5 py-2 text-[11px] text-muted-foreground">
              {t('commandPalette.hint')}
            </div>
          </Command>
        </DialogContent>
      </Dialog>

      {confirming ? (
        <ActivateDialog
          harness={confirming.harness}
          profile={confirming.kind === 'profile' ? confirming.profile : undefined}
          official={confirming.kind === 'official'}
          open
          onOpenChange={(nextOpen) => !nextOpen && setConfirming(null)}
        />
      ) : null}
    </>
  );
}
