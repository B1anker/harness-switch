import type { HarnessId, OperationReceipt, OperationState } from '@seaveyon/harness-switch-shared';
import { catalogKey, HARNESS_IDS, HARNESS_LABELS } from '@seaveyon/harness-switch-shared';
import { Loader2, RefreshCcw, Undo2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { TabList } from '@/components/ui/tabs';
import { useI18n, useTranslation } from '@/lib/i18n';
import { errorLineWith, lineText, type MessageLine } from '@/lib/messages';
import { useAppStore } from '@/stores/app-store';

export function OperationsTimelineTab() {
  const { locale } = useI18n();
  const { t } = useTranslation();
  const operations = useAppStore((state) => state.operations);
  const loading = useAppStore((state) => state.operationsLoading);
  const loadError = useAppStore((state) => state.operationsError);
  const loadOperations = useAppStore((state) => state.loadOperations);
  const undoOperation = useAppStore((state) => state.undoOperation);

  const [filterHarness, setFilterHarness] = useState<'all' | HarnessId>('all');
  const [pending, setPending] = useState<OperationReceipt | null>(null);
  const [undoing, setUndoing] = useState(false);
  const [error, setError] = useState<MessageLine | null>(null);

  useEffect(() => {
    void loadOperations();
  }, [loadOperations]);

  const allItems = operations ?? [];
  const items =
    filterHarness === 'all'
      ? allItems
      : allItems.filter((receipt) => receipt.harness === filterHarness);

  const filterTabs = [
    { id: 'all' as const, label: t('timeline.operationsAllTools'), count: allItems.length },
    ...HARNESS_IDS.map((id) => ({
      id,
      label: HARNESS_LABELS[id],
      count: allItems.filter((receipt) => receipt.harness === id).length,
    })).filter((tab) => tab.count > 0),
  ];

  async function confirmUndo(): Promise<void> {
    if (!pending) {
      return;
    }
    setUndoing(true);
    setError(null);
    try {
      await undoOperation(pending.id);
      await loadOperations();
      setPending(null);
    } catch (caught) {
      setError(errorLineWith(caught, 'operations.undoFailed'));
    } finally {
      setUndoing(false);
    }
  }

  return (
    <section className="workspace-surface space-y-4 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold">{t('operations.title')}</h3>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
            {t('timeline.operationsSubtitle')}
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          disabled={loading}
          onClick={() => void loadOperations()}
        >
          <RefreshCcw className={loading ? 'animate-spin' : undefined} />
          {t('operations.refresh')}
        </Button>
      </div>

      {filterTabs.length > 1 ? (
        <TabList
          label={t('operations.title')}
          idPrefix="timeline-ops-filter"
          items={filterTabs}
          value={filterHarness}
          onChange={setFilterHarness}
          className="flex flex-wrap gap-1.5 rounded-xl border bg-muted/35 p-1.5"
          tabClassName="gap-1.5 px-3 py-1.5 text-xs font-medium"
        >
          {(tab) => (
            <>
              <span>{tab.label}</span>
              <span className="rounded-full bg-primary/15 px-1.5 py-0.5 font-mono text-[11px] leading-none text-primary">
                {tab.count}
              </span>
            </>
          )}
        </TabList>
      ) : null}

      {loading && items.length === 0 ? (
        <p className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
          {t('operations.loading')}
        </p>
      ) : null}
      {loadError ? <p className="py-4 text-sm text-destructive">{lineText(t, loadError)}</p> : null}
      {!loading && items.length === 0 ? (
        <p className="py-10 text-center text-sm text-muted-foreground">{t('operations.empty')}</p>
      ) : null}

      {items.length > 0 ? (
        <ul className="divide-y rounded-xl border bg-background">
          {items.map((receipt) => (
            <li key={receipt.id} className="flex items-center gap-3 px-4 py-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="outline" className="font-mono text-[11px]">
                    {HARNESS_LABELS[receipt.harness] ?? receipt.harness}
                  </Badge>
                  <span className="truncate text-sm font-medium">
                    {t(`operations.kind.${receipt.kind}`)} · {receipt.profile}
                  </span>
                  <Badge variant={badgeVariant(receipt.state)}>
                    {t(`operations.state.${receipt.state}`)}
                  </Badge>
                </div>
                <p className="mt-1 truncate text-xs text-muted-foreground">
                  {formatTime(receipt.finishedAt ?? receipt.startedAt, locale)} ·{' '}
                  {t('operations.user', { user: receipt.user })} ·{' '}
                  {t('operations.fileCount', { count: receipt.files.length })}
                </p>
                {receipt.noteCode || receipt.noteMsg || receipt.note ? (
                  <p className="mt-0.5 truncate text-xs text-muted-foreground">
                    {receipt.noteCode
                      ? lineText(t, {
                          key: catalogKey(receipt.noteCode),
                          params: receipt.noteData,
                          fallback: receipt.noteMsg ?? receipt.note,
                        })
                      : (receipt.noteMsg ?? receipt.note)}
                  </p>
                ) : null}
              </div>
              <Button
                size="sm"
                variant="outline"
                className="shrink-0"
                disabled={!receipt.undoable}
                onClick={() => setPending(receipt)}
              >
                <Undo2 />
                {t('operations.undo')}
              </Button>
            </li>
          ))}
        </ul>
      ) : null}

      <Dialog open={pending !== null} onOpenChange={(next) => !next && setPending(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{t('operations.undoTitle')}</DialogTitle>
            <DialogDescription>
              {pending
                ? t('operations.undoBody', {
                    harness: HARNESS_LABELS[pending.harness] ?? pending.harness,
                    count: pending.files.length,
                  })
                : ''}
            </DialogDescription>
          </DialogHeader>
          {error ? <p className="text-sm text-destructive">{lineText(t, error)}</p> : null}
          <DialogFooter>
            <Button variant="outline" onClick={() => setPending(null)}>
              {t('common.cancel')}
            </Button>
            <Button disabled={undoing} onClick={() => void confirmUndo()}>
              {undoing ? <Loader2 className="animate-spin" /> : null}
              {t('operations.confirmUndo')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}

function badgeVariant(state: OperationState): 'default' | 'secondary' | 'destructive' {
  if (state === 'degraded') {
    return 'destructive';
  }
  return state === 'committed' ? 'default' : 'secondary';
}

function formatTime(value: string, locale: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString(locale);
}
