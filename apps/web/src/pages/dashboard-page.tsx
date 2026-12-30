import type { HarnessId, ProfilePublic } from '@seaveyon/harness-switch-shared';
import { catalogKey } from '@seaveyon/harness-switch-shared';
import {
  ArrowLeft,
  ArrowRightLeft,
  ChevronDown,
  ChevronRight,
  History,
  KeyRound,
  LayoutGrid,
  Lock,
  LogOut,
  Search,
  Sparkles,
  UserRound,
} from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { BrandMark } from '@/components/brand-mark';
import { ChangePasswordDialog } from '@/components/change-password-dialog';
import { CommandPalette } from '@/components/command-palette';
import { ConfigTransferDialog, type TransferSourceId } from '@/components/config-transfer-dialog';
import { LanguageToggle } from '@/components/language-toggle';
import { ModelFavorites } from '@/components/model-favorites';
import { NoticeToast } from '@/components/notice-toast';
import { ProfileDialog } from '@/components/profile-dialog';
import { ProviderVaultDialog } from '@/components/provider-vault-dialog';
import { RecoveryTimeline } from '@/components/recovery-timeline';
import { ThemeToggle } from '@/components/theme-toggle';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu';
import { TabList, TabPanel } from '@/components/ui/tabs';
import { UpdateButton } from '@/components/update-button';
import { DevModeBadge, VersionBadge } from '@/components/version-badge';
import { Workspace } from '@/components/workspace';
import { useTranslation } from '@/lib/i18n';
import { lineText } from '@/lib/messages';
import { readStoredHarness, storeHarness } from '@/lib/selected-harness';
import { useAppStore } from '@/stores/app-store';

type Editing = {
  harnessId: HarnessId;
  profile: ProfilePublic | null;
  copySource?: ProfilePublic;
};

type DashboardView = 'workspace' | 'favorites' | 'history';

/**
 * Where templates open to: a selected template, optionally straight into its editor, or
 * the create dialog when the tool page suggested making one.
 */
type TemplateEntry = { id: string; create: boolean; edit?: boolean };

export function DashboardPage() {
  const currentUser = useAppStore((state) => state.currentUser);
  const [view, setView] = useState<DashboardView>('workspace');
  const [fromTool, setFromTool] = useState(false);
  const { t } = useTranslation();
  const harnesses = useAppStore((state) => state.harnesses);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [transferSource, setTransferSource] = useState<TransferSourceId | null>(null);
  const [vaultOpen, setVaultOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [selectedHarnessId, setSelectedHarnessId] = useState<HarnessId>(
    () => readStoredHarness() ?? 'claude',
  );
  const [templateEntry, setTemplateEntry] = useState<TemplateEntry>({ id: '', create: false });

  /**
   * Selection is a preference: every change persists, so a reload restores the same
   * agent. While the list is still loading the stored id simply resolves to nothing and
   * the view falls back — the stored choice itself is never overwritten by the first item.
   */
  function selectHarness(id: HarnessId): void {
    setSelectedHarnessId(id);
    storeHarness(id);
  }

  const editingHarness = harnesses.find((item) => item.id === editing?.harnessId);
  const selectedHarness = harnesses.find((item) => item.id === selectedHarnessId) ?? harnesses[0];

  function openTemplates(entry: TemplateEntry, viaTool = false) {
    setTemplateEntry(entry);
    setFromTool(viaTool);
    setView('favorites');
  }

  function changeMainTab(next: DashboardView) {
    setFromTool(false);
    if (next === 'favorites') {
      setTemplateEntry({ id: '', create: false });
    }
    setView(next);
  }

  return (
    <div className="min-h-[100dvh] bg-background">
      <header className="sticky top-0 z-20 border-b bg-card/90 backdrop-blur-xl">
        <div className="flex min-h-14 flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-1.5 sm:px-5">
          <div className="flex min-w-0 items-center gap-2.5">
            <BrandMark className="size-8 shrink-0 ring-1 ring-black/5 dark:ring-white/10" />
            <div className="min-w-0">
              <div className="flex min-w-0 items-center gap-1.5">
                <h1 className="min-w-0 flex-1 truncate text-sm font-semibold tracking-tight">
                  harness-switch
                </h1>
                <VersionBadge />
                <DevModeBadge />
                <UpdateButton />
              </div>
              <p className="hidden truncate text-[11px] text-muted-foreground sm:block">
                {t('app.tagline')}
              </p>
            </div>
          </div>
          <TabList
            label={t('workspace.navigation')}
            idPrefix="dashboard"
            items={[
              { id: 'workspace' as const, icon: LayoutGrid },
              { id: 'favorites' as const, icon: Sparkles },
              { id: 'history' as const, icon: History },
            ]}
            value={view}
            onChange={changeMainTab}
            className="order-3 flex w-full gap-1 overflow-x-auto border-t pt-1.5 lg:order-none lg:w-auto lg:border-0 lg:pt-0"
            tabClassName="gap-1.5 rounded-none border-b-2 border-transparent px-3 py-2 text-[13px] font-medium aria-selected:border-primary aria-selected:bg-transparent aria-selected:text-foreground aria-selected:shadow-none aria-selected:ring-0 hover:bg-transparent"
          >
            {(item) => (
              <>
                <item.icon className="size-3.5" />
                {t('workspace.nav.' + item.id)}
              </>
            )}
          </TabList>
          <div className="ml-auto flex shrink-0 items-center gap-1">
            <Button
              variant="ghost"
              size="sm"
              aria-label={t('commandPalette.trigger')}
              className="gap-2 bg-muted/60 text-muted-foreground hover:bg-muted hover:text-foreground"
              onClick={() => setPaletteOpen(true)}
            >
              <Search className="size-3.5" />
              <span className="hidden md:inline">{t('commandPalette.trigger')}</span>
              <kbd className="hidden rounded border bg-background/80 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground sm:inline">
                ⌘K
              </kbd>
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setTransferSource('file')}>
              <ArrowRightLeft />
              <span className="hidden sm:inline">{t('nav.transfer')}</span>
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setVaultOpen(true)}>
              <KeyRound />
              <span className="hidden sm:inline">{t('nav.vault')}</span>
            </Button>
            <span aria-hidden className="mx-1 hidden h-4 w-px bg-border sm:block" />
            <LanguageToggle />
            <ThemeToggle />
            <UserMenu />
          </div>
        </div>
      </header>
      <TabPanel idPrefix="dashboard" value={view}>
        {view === 'workspace' ? (
          <Workspace
            key={currentUser}
            selectedHarnessId={selectedHarnessId}
            onSelectHarness={selectHarness}
            onNewProfile={(harnessId) => setEditing({ harnessId, profile: null })}
            onEditProfile={(harnessId, profile) => setEditing({ harnessId, profile })}
            onCopyProfile={(harnessId, copySource) =>
              setEditing({ harnessId, profile: null, copySource })
            }
            onOpenTemplate={(id) => openTemplates({ id, create: false, edit: true }, true)}
            onManageTemplates={() => openTemplates({ id: '', create: false }, true)}
            onCreateTemplate={() => openTemplates({ id: '', create: true }, true)}
            onScanLocal={() => setTransferSource('scan')}
          />
        ) : view === 'favorites' ? (
          <>
            {fromTool && selectedHarness ? (
              <Breadcrumb
                backLabel={t('workspace.backToTool', { name: selectedHarness.label })}
                onBack={() => setView('workspace')}
              >
                {t('workspace.nav.favorites')}
              </Breadcrumb>
            ) : null}
            <ModelFavorites
              key={`${currentUser}/${templateEntry.id}/${templateEntry.create}/${templateEntry.edit}`}
              initialSelectedId={templateEntry.id}
              startCreating={templateEntry.create}
              startEditing={!!templateEntry.edit && !!templateEntry.id}
            />
          </>
        ) : (
          <RecoveryTimeline key={currentUser} />
        )}
      </TabPanel>
      {editing && editingHarness ? (
        <ProfileDialog
          key={`${editing.harnessId}-${editing.profile?.name ?? editing.copySource?.name ?? 'new'}`}
          harness={editingHarness}
          profile={editing.profile}
          copySource={editing.copySource}
          onOpenChange={(open) => !open && setEditing(null)}
        />
      ) : null}
      <CommandPalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        selectedHarness={selectedHarness}
        onSelectHarness={(id) => {
          selectHarness(id);
          setView('workspace');
        }}
        onOpenTemplates={(id) =>
          openTemplates({ id: id ?? '', create: false, edit: Boolean(id) }, false)
        }
        onCreateTemplate={() => openTemplates({ id: '', create: true }, false)}
        onOpenHistory={() => changeMainTab('history')}
        onOpenVault={() => setVaultOpen(true)}
        onOpenTransfer={() => setTransferSource('file')}
        onNewProfile={(harnessId) => {
          selectHarness(harnessId);
          setView('workspace');
          setEditing({ harnessId, profile: null });
        }}
      />
      <ConfigTransferDialog
        key={transferSource ?? 'closed'}
        open={transferSource !== null}
        initialSource={transferSource ?? 'file'}
        onOpenChange={(open) => {
          if (!open) {
            setTransferSource(null);
          }
        }}
      />
      <ProviderVaultDialog open={vaultOpen} onOpenChange={setVaultOpen} />
      <NoticeToast />
    </div>
  );
}

/** Keeps identity-changing actions together instead of splitting them across the header. */
function UserMenu() {
  const { t } = useTranslation();
  const logout = useAppStore((state) => state.logout);
  const users = useAppStore((state) => state.users);
  const currentUser = useAppStore((state) => state.currentUser);
  const usersLoading = useAppStore((state) => state.usersLoading);
  const switchUser = useAppStore((state) => state.switchUser);
  const [passwordOpen, setPasswordOpen] = useState(false);

  return (
    <>
      <DropdownMenu
        label={t('nav.currentLocalUser')}
        trigger={
          <Button
            variant="outline"
            size="sm"
            className="group"
            aria-label={t('nav.currentLocalUser')}
            disabled={usersLoading}
          >
            <UserRound />
            <span className="max-w-28 truncate">{currentUser || t('nav.localUser')}</span>
            <ChevronDown className="transition-transform group-aria-expanded:rotate-180" />
          </Button>
        }
      >
        {(close) => (
          <>
            <DropdownMenuLabel>{t('nav.currentLocalUser')}</DropdownMenuLabel>
            {users.map((user) => {
              const blocked = user.manageable === false;
              const reason = blocked
                ? lineText(t, {
                    key: user.blockCode ? catalogKey(user.blockCode) : 'error.user.notSwitchable',
                    params: user.blockData,
                  })
                : '';
              const blockedPath = user.blockData?.path ?? user.blockData?.home;
              return (
                <DropdownMenuItem
                  key={user.username}
                  role="menuitemradio"
                  aria-checked={user.username === currentUser}
                  disabled={usersLoading || user.username === currentUser || blocked}
                  title={blocked ? [reason, blockedPath].filter(Boolean).join(' — ') : undefined}
                  className="flex-col items-start"
                  onClick={() => {
                    void switchUser(user.username).then(close, () => {});
                  }}
                >
                  <span className="flex w-full items-center gap-1.5">
                    {blocked ? <Lock className="size-3 shrink-0" aria-hidden /> : null}
                    <span className="truncate">{user.username}</span>
                  </span>
                  {blocked ? (
                    <span className="mt-0.5 text-xs leading-snug text-muted-foreground">
                      {reason}
                    </span>
                  ) : null}
                </DropdownMenuItem>
              );
            })}
            <DropdownMenuSeparator />
            <DropdownMenuItem
              role="menuitem"
              disabled={usersLoading}
              className="gap-2"
              onClick={() => {
                close();
                setPasswordOpen(true);
              }}
            >
              <KeyRound className="size-4" />
              {t('account.password.title')}
            </DropdownMenuItem>
            <DropdownMenuItem
              role="menuitem"
              destructive
              disabled={usersLoading}
              className="gap-2"
              onClick={() => void logout().then(close, () => {})}
            >
              <LogOut className="size-4" />
              {t('nav.signOut')}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenu>
      <ChangePasswordDialog open={passwordOpen} onOpenChange={setPasswordOpen} />
    </>
  );
}

/** The one-level path back from a contextual template jump: `← back › where you are`. */
function Breadcrumb({
  backLabel,
  onBack,
  children,
}: {
  backLabel: string;
  onBack(): void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <nav
      aria-label={t('workspace.breadcrumb')}
      className="flex min-w-0 items-center gap-1 border-b bg-card/40 px-4 py-2 text-xs text-muted-foreground sm:px-5"
    >
      <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={onBack}>
        <ArrowLeft />
        {backLabel}
      </Button>
      <ChevronRight className="size-3.5 shrink-0" aria-hidden />
      <span className="truncate font-medium text-foreground">{children}</span>
    </nav>
  );
}
