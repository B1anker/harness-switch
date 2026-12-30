import type { ProviderPublic } from '@seaveyon/harness-switch-shared';
import { PROVIDER_PRESETS } from '@seaveyon/harness-switch-shared';
import { Plus } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ProviderForm } from '@/components/provider-creator';
import { Alert } from '@/components/ui/alert';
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
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useTranslation } from '@/lib/i18n';
import { errorLineWith, lineText, type MessageLine, messageLine } from '@/lib/messages';
import { useEnsureLoaded } from '@/lib/use-probe';
import { useAppStore } from '@/stores/app-store';
import { EntryList } from './entry-list';
import { type ProviderUsage, providerUsage } from './usage';

type ProviderVaultDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

type View = { kind: 'list' } | { kind: 'create' } | { kind: 'edit'; entry: ProviderPublic };

/**
 * Providers & Keys: one place to see every stored provider (name, key status, endpoints
 * and what uses it) and to rotate credentials or edit endpoints. The server never returns
 * key material, so the list only shows metadata and rotation is done by submitting a new
 * key. Creating an entry uses the shared provider form, presets included.
 */
export function ProviderVaultDialog({ open, onOpenChange }: ProviderVaultDialogProps) {
  const { t } = useTranslation();
  const providers = useAppStore((state) => state.providers);
  const providersLoading = useAppStore((state) => state.providersLoading);
  const providersError = useAppStore((state) => state.providersError);
  const loadProviders = useAppStore((state) => state.loadProviders);
  const deleteProvider = useAppStore((state) => state.deleteProvider);
  const favorites = useAppStore((state) => state.favorites);
  const loadFavorites = useAppStore((state) => state.loadFavorites);
  const harnesses = useAppStore((state) => state.harnesses);
  const loadHarnesses = useAppStore((state) => state.loadHarnesses);
  const [view, setView] = useState<View>({ kind: 'list' });
  const [message, setMessage] = useState<MessageLine[] | null>(null);
  const [error, setError] = useState<MessageLine | null>(null);
  const [pendingDelete, setPendingDelete] = useState<ProviderPublic | null>(null);
  const [deleteError, setDeleteError] = useState<MessageLine | null>(null);
  /** Plaintext keys the user chose to reveal, keyed by entry id. */
  const [revealed, setRevealed] = useState<Record<string, string>>({});
  const revealProvider = useAppStore((state) => state.revealProvider);
  /** Guards the one harness-list request an open may trigger, so a failure cannot loop. */
  const harnessesRequested = useRef(false);

  useEffect(() => {
    if (!open) {
      harnessesRequested.current = false;
      return;
    }
    // Profiles live in the harness list, which the dashboard loads at sign-in. This only
    // matters when the vault opens before that finished, or after it failed.
    if (harnesses.length === 0 && !harnessesRequested.current) {
      harnessesRequested.current = true;
      void loadHarnesses();
    }
  }, [open, harnesses.length, loadHarnesses]);

  useEffect(() => {
    if (!open) {
      return;
    }
    setView({ kind: 'list' });
    setMessage(null);
    setError(null);
    setDeleteError(null);
    setRevealed({});
  }, [open]);

  useEnsureLoaded(providers, loadProviders, open);
  useEnsureLoaded(favorites, loadFavorites, open);

  const usageOf = useMemo(() => {
    const cache = new Map<string, ProviderUsage | null>();
    return (id: string) => {
      if (!cache.has(id)) {
        cache.set(id, providerUsage(id, favorites, harnesses));
      }
      return cache.get(id) ?? null;
    };
  }, [favorites, harnesses]);

  async function confirmDelete(entry: ProviderPublic) {
    setDeleteError(null);
    try {
      await deleteProvider(entry.id);
      setPendingDelete(null);
      setMessage([{ key: 'vault.deleted' }]);
    } catch (err) {
      setDeleteError(errorLineWith(err, 'vault.deleteFailed'));
    }
  }

  async function toggleReveal(entry: ProviderPublic) {
    if (revealed[entry.id] !== undefined) {
      setRevealed((current) => {
        const next = { ...current };
        delete next[entry.id];
        return next;
      });
      return;
    }
    try {
      const { apiKey } = await revealProvider(entry.id);
      setRevealed((current) => ({ ...current, [entry.id]: apiKey }));
    } catch (err) {
      setError(errorLineWith(err, 'vault.revealFailed'));
    }
  }

  const entries = providers ?? [];
  const editing = view.kind === 'create' || view.kind === 'edit';

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[88vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl">
        <DialogHeader className="shrink-0 border-b bg-muted/35 px-6 py-4 pr-14 text-left">
          <DialogTitle>
            {view.kind === 'create'
              ? t('vault.createTitle')
              : view.kind === 'edit'
                ? t('vault.editTitle', { name: view.entry.name })
                : t('vault.title')}
          </DialogTitle>
          <DialogDescription>{editing ? t('vault.formIntro') : t('vault.intro')}</DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-5">
          {providersLoading && entries.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">{t('vault.loading')}</p>
          ) : null}
          {providersError ? <Alert>{lineText(t, providersError)}</Alert> : null}

          {editing ? (
            <ProviderForm
              entry={view.kind === 'edit' ? view.entry : null}
              presets={PROVIDER_PRESETS}
              onCancel={() => {
                setView({ kind: 'list' });
                setError(null);
              }}
              onSaved={(result) => {
                setView({ kind: 'list' });
                setMessage(
                  result.created
                    ? [{ key: 'vault.created' }]
                    : [{ key: 'vault.updated' }, ...result.warnings.map(messageLine)],
                );
                setError(null);
              }}
            />
          ) : (
            <>
              <div className="flex items-center justify-between gap-3">
                <p className="text-xs text-muted-foreground">
                  {t('vault.entryCount', { count: entries.length })}
                </p>
                <Button size="sm" onClick={() => setView({ kind: 'create' })}>
                  <Plus />
                  {t('vault.add')}
                </Button>
              </div>
              {message ? (
                <div className="rounded-xl bg-emerald-500/10 px-3 py-2 text-sm text-emerald-600 dark:text-emerald-400">
                  {message.map((line) => (
                    <p key={line.key + line.scope}>{lineText(t, line)}</p>
                  ))}
                </div>
              ) : null}
              {error ? <Alert>{lineText(t, error)}</Alert> : null}
              {entries.length === 0 ? (
                <div className="rounded-lg border border-dashed bg-muted/20 px-5 py-10 text-center">
                  <p className="text-sm text-muted-foreground">{t('vault.empty')}</p>
                </div>
              ) : (
                <EntryList
                  entries={entries}
                  revealed={revealed}
                  usageOf={usageOf}
                  onToggleReveal={(entry) => void toggleReveal(entry)}
                  onEdit={(entry) => {
                    setView({ kind: 'edit', entry });
                    setError(null);
                  }}
                  onDelete={(entry) => {
                    setDeleteError(null);
                    setPendingDelete(entry);
                  }}
                />
              )}
            </>
          )}
        </div>

        {view.kind === 'list' ? (
          <DialogFooter className="shrink-0 border-t bg-muted/35 px-6 py-3.5">
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              {t('vault.close')}
            </Button>
          </DialogFooter>
        ) : null}
      </DialogContent>

      <AlertDialog
        open={pendingDelete !== null}
        onOpenChange={(next) => !next && setPendingDelete(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('vault.deleteTitle')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('vault.deleteBody', { name: pendingDelete?.name ?? '' })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {deleteError ? <Alert>{lineText(t, deleteError)}</Alert> : null}
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={(event) => {
                // Keep the dialog open on failure so the 409 reason is visible;
                // confirmDelete closes it explicitly on success.
                event.preventDefault();
                if (pendingDelete) {
                  void confirmDelete(pendingDelete);
                }
              }}
            >
              {t('common.delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Dialog>
  );
}
