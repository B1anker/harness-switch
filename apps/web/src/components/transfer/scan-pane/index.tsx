import type {
  HarnessId,
  ScanHarnessResult,
  ScanImportSelection,
} from '@seaveyon/harness-switch-shared';
import type { TFunction } from 'i18next';
import { CheckCircle2, CircleHelp, FileSearch, Loader2, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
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
import { SegmentedControl, TabList, TabPanel } from '@/components/ui/tabs';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { useTranslation } from '@/lib/i18n';
import { errorLineWith, lineText, type MessageLine, messageLine } from '@/lib/messages';
import { cn } from '@/lib/utils';
import { useAppStore } from '@/stores/app-store';
import { CandidateRow, type Choice, defaultChoice } from './candidate-row';

const FILTER_MODES = ['all', 'external', 'orphan'] as const;
type FilterMode = (typeof FILTER_MODES)[number];

type Summary =
  | {
      kind: 'adopt';
      imported: number;
      skipped: number;
      providersCreated: number;
      warnings: MessageLine[];
    }
  | {
      kind: 'prune';
      removed: number;
      skipped: number;
      warnings: MessageLine[];
    };

/**
 * Discovers unmanaged provider entries sitting in each CLI's native configuration files.
 * Harnesses are grouped into horizontal tabs (with pending-entry tools surfaced first) so
 * multi-harness results stay compact rather than stretching into a long scroll column.
 */
export function ScanPane() {
  const { t } = useTranslation();
  const scan = useAppStore((state) => state.scan);
  const scanLoading = useAppStore((state) => state.scanLoading);
  const scanError = useAppStore((state) => state.scanError);
  const loadScan = useAppStore((state) => state.loadScan);
  const importScan = useAppStore((state) => state.importScan);
  const pruneScan = useAppStore((state) => state.pruneScan);
  const providers = useAppStore((state) => state.providers);
  const loadProviders = useAppStore((state) => state.loadProviders);

  const [choices, setChoices] = useState<Record<string, Choice>>({});
  const [activeHarness, setActiveHarness] = useState<HarnessId | undefined>(undefined);
  const [filter, setFilter] = useState<FilterMode>('all');
  const [submitting, setSubmitting] = useState(false);
  const [confirmPruneOpen, setConfirmPruneOpen] = useState(false);
  const [error, setError] = useState<MessageLine | null>(null);
  const [summary, setSummary] = useState<Summary | null>(null);

  useEffect(() => {
    void loadScan();
    void loadProviders();
  }, [loadScan, loadProviders]);

  useEffect(() => {
    if (!scan) {
      return;
    }
    setChoices((previous) => {
      const next: Record<string, Choice> = {};
      for (const result of scan) {
        for (const candidate of result.candidates) {
          next[candidate.id] = previous[candidate.id] ?? defaultChoice(candidate);
        }
      }
      return next;
    });
  }, [scan]);

  const orderedResults = useMemo(() => {
    const list = scan ?? [];
    return [
      ...list.filter((result) => result.candidates.length > 0),
      ...list.filter((result) => result.candidates.length === 0),
    ];
  }, [scan]);

  useEffect(() => {
    if (orderedResults.length === 0) {
      return;
    }
    if (!activeHarness || !orderedResults.some((item) => item.harness === activeHarness)) {
      setActiveHarness(orderedResults[0]?.harness);
    }
  }, [orderedResults, activeHarness]);

  const candidates = (scan ?? []).flatMap((result) => result.candidates);
  const chosen = candidates.filter((candidate) => choices[candidate.id]?.selected);
  const chosenHarnessCount = new Set(chosen.map((candidate) => candidate.harness)).size;
  const prunableChosen = chosen.filter((candidate) => candidate.removable);
  const adoptableChosen = chosen.filter((candidate) => !candidate.orphan);
  const blocked = adoptableChosen.filter((candidate) => {
    const choice = choices[candidate.id];
    if (!choice) {
      return true;
    }
    const needsKey = !candidate.apiKeyPresent && !choice.apiKey.trim();
    const linking = choice.target === 'vault' && choice.providerId !== '';
    return !choice.name.trim() || (needsKey && !linking);
  });

  const currentResult =
    orderedResults.find((item) => item.harness === activeHarness) ?? orderedResults[0];
  const externalInCurrent = (currentResult?.candidates ?? []).filter((item) => !item.orphan);
  const orphansInCurrent = (currentResult?.candidates ?? []).filter((item) => item.orphan);
  const hasMixedKinds = externalInCurrent.length > 0 && orphansInCurrent.length > 0;
  const effectiveFilter: FilterMode = hasMixedKinds ? filter : 'all';
  const visibleCandidates = useMemo(() => {
    const all = currentResult?.candidates ?? [];
    if (effectiveFilter === 'external') {
      return all.filter((item) => !item.orphan);
    }
    if (effectiveFilter === 'orphan') {
      return all.filter((item) => item.orphan);
    }
    return all;
  }, [currentResult, effectiveFilter]);

  const allVisibleSelected =
    visibleCandidates.length > 0 &&
    visibleCandidates.every((candidate) => choices[candidate.id]?.selected);

  function choiceOf(candidate: ScanHarnessResult['candidates'][number]): Choice {
    return choices[candidate.id] ?? defaultChoice(candidate);
  }

  function update(
    candidate: ScanHarnessResult['candidates'][number],
    patch: Partial<Choice>,
  ): void {
    setChoices((previous) => {
      const base = previous[candidate.id] ?? defaultChoice(candidate);
      return { ...previous, [candidate.id]: { ...base, ...patch } };
    });
  }

  function setManySelected(items: ScanHarnessResult['candidates'], selected: boolean): void {
    setChoices((previous) => {
      const next = { ...previous };
      for (const candidate of items) {
        const base = next[candidate.id] ?? defaultChoice(candidate);
        next[candidate.id] = { ...base, selected };
      }
      return next;
    });
  }

  function clearSelection(): void {
    setChoices((previous) => {
      const next: Record<string, Choice> = {};
      for (const [id, entry] of Object.entries(previous)) {
        next[id] = { ...entry, selected: false };
      }
      return next;
    });
  }

  async function submitAdopt(): Promise<void> {
    setSubmitting(true);
    setError(null);
    try {
      const selections: ScanImportSelection[] = adoptableChosen.map((candidate) => {
        const choice = choiceOf(candidate);
        return {
          id: candidate.id,
          name: choice.name.trim(),
          target: choice.target,
          ...(choice.target === 'vault' && choice.providerId
            ? { providerId: choice.providerId }
            : {}),
          ...(choice.apiKey.trim() ? { apiKey: choice.apiKey.trim() } : {}),
          ...(choice.overwrite ? { overwrite: true } : {}),
        };
      });
      const result = await importScan(selections);
      setSummary({
        kind: 'adopt',
        imported: result.imported,
        skipped: result.skipped,
        providersCreated: result.providersCreated,
        warnings: result.warnings.map(messageLine),
      });
      clearSelection();
    } catch (caught) {
      setError(errorLineWith(caught, 'import.failed'));
    } finally {
      setSubmitting(false);
    }
  }

  async function submitPrune(): Promise<void> {
    setSubmitting(true);
    setError(null);
    try {
      const result = await pruneScan(prunableChosen.map((candidate) => candidate.id));
      setSummary({
        kind: 'prune',
        removed: result.removed,
        skipped: result.skipped,
        warnings: result.warnings.map(messageLine),
      });
      clearSelection();
      setConfirmPruneOpen(false);
    } catch (caught) {
      setError(errorLineWith(caught, 'import.failed'));
    } finally {
      setSubmitting(false);
    }
  }

  const tabItems = orderedResults.map((result) => ({
    id: result.harness,
    result,
    selectedCount: result.candidates.filter((item) => choices[item.id]?.selected).length,
    hasReadableFile: result.sources.some((source) => source.exists && source.parsable),
  }));

  return (
    <div className="flex min-h-full flex-col gap-4">
      <TooltipProvider delayDuration={150}>
        <div className="flex items-center gap-1.5">
          <h3 className="text-sm font-semibold">{t('import.title')}</h3>
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label={t('import.introHintLabel')}
                className="inline-flex size-5 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
              >
                <CircleHelp className="size-3.5" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="right" className="max-w-xs leading-relaxed">
              {t('import.intro')}
            </TooltipContent>
          </Tooltip>
        </div>
      </TooltipProvider>

      {scanLoading ? (
        <p className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
          {t('import.scanning')}
        </p>
      ) : null}
      {scanError ? <p className="py-6 text-sm text-destructive">{lineText(t, scanError)}</p> : null}

      {summary ? (
        <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/5 px-4 py-3 text-sm">
          <p className="flex items-center gap-2 font-medium">
            <CheckCircle2 className="size-4 text-emerald-600" />
            {summary.kind === 'adopt'
              ? t('import.summary', {
                  imported: summary.imported,
                  skipped: summary.skipped,
                  providersCreated: summary.providersCreated,
                })
              : t('import.pruneSummary', {
                  removed: summary.removed,
                  skipped: summary.skipped,
                })}
          </p>
          {summary.warnings.map((warning) => (
            <p key={warning.key + warning.scope} className="mt-1 text-xs text-muted-foreground">
              {lineText(t, warning)}
            </p>
          ))}
        </div>
      ) : null}

      {orderedResults.length > 0 && currentResult ? (
        <div className="space-y-3">
          <TabList
            label={t('import.harnessTabsLabel')}
            idPrefix="scan-harness"
            items={tabItems}
            value={currentResult.harness}
            onChange={(id) => {
              setActiveHarness(id);
              setFilter('all');
            }}
            className="flex flex-wrap gap-1.5 rounded-xl border bg-muted/35 p-1.5"
            tabClassName="gap-2 px-3 py-1.5 text-xs font-medium"
          >
            {(item) => (
              <>
                <span>{item.result.label}</span>
                {item.result.candidates.length > 0 ? (
                  <span
                    className={cn(
                      'rounded-full px-1.5 py-0.5 font-mono text-[11px] leading-none font-semibold',
                      item.selectedCount > 0
                        ? 'bg-primary text-primary-foreground'
                        : 'bg-primary/15 text-primary',
                    )}
                  >
                    {item.selectedCount > 0
                      ? `${item.selectedCount}/${item.result.candidates.length}`
                      : item.result.candidates.length}
                  </span>
                ) : item.hasReadableFile ? (
                  <span aria-hidden className="size-1.5 rounded-full bg-emerald-500/70" />
                ) : null}
              </>
            )}
          </TabList>

          <TabPanel
            idPrefix="scan-harness"
            value={currentResult.harness}
            className="rounded-xl border bg-card px-4 py-3.5"
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h4 className="text-sm font-semibold">{currentResult.label}</h4>
                  {currentResult.candidates.length > 0 ? (
                    <Badge variant="secondary">
                      {t('import.providerCount', { count: currentResult.candidates.length })}
                    </Badge>
                  ) : null}
                </div>
                <ul className="mt-1 space-y-0.5">
                  {currentResult.sources.map((source) => (
                    <li
                      key={source.key}
                      className="truncate font-mono text-[11px] text-muted-foreground"
                    >
                      {source.path} ·{' '}
                      {!source.exists
                        ? t('import.sourceMissing')
                        : source.parsable
                          ? t('import.sourceRead')
                          : t('import.sourceUnparsable')}
                    </li>
                  ))}
                </ul>
              </div>

              {visibleCandidates.length > 0 ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  {orphansInCurrent.length > 0 && effectiveFilter === 'all' ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 px-2.5 text-xs text-amber-700 hover:text-amber-800 dark:text-amber-300"
                      onClick={() => setManySelected(orphansInCurrent, true)}
                    >
                      {t('import.selectOrphans', { count: orphansInCurrent.length })}
                    </Button>
                  ) : null}
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 px-2.5 text-xs"
                    onClick={() => setManySelected(visibleCandidates, !allVisibleSelected)}
                  >
                    {allVisibleSelected
                      ? t('import.clearVisible')
                      : t('import.selectAllVisible', { count: visibleCandidates.length })}
                  </Button>
                </div>
              ) : null}
            </div>

            {hasMixedKinds ? (
              <SegmentedControl
                options={FILTER_MODES}
                value={effectiveFilter}
                onChange={setFilter}
                className="mt-3"
              >
                {(mode) =>
                  mode === 'all'
                    ? t('import.filterAll', { count: currentResult.candidates.length })
                    : mode === 'external'
                      ? t('import.filterExternal', { count: externalInCurrent.length })
                      : t('import.filterOrphan', { count: orphansInCurrent.length })
                }
              </SegmentedControl>
            ) : null}

            {currentResult.candidates.length === 0 ? (
              <p className="mt-2.5 text-xs text-muted-foreground">{noteText(t, currentResult)}</p>
            ) : (
              <ul className="mt-3 space-y-2.5">
                {visibleCandidates.map((candidate) => (
                  <CandidateRow
                    key={candidate.id}
                    candidate={candidate}
                    choice={choiceOf(candidate)}
                    providers={providers ?? []}
                    onChange={(patch) => update(candidate, patch)}
                  />
                ))}
              </ul>
            )}
          </TabPanel>
        </div>
      ) : null}

      {error ? <p className="text-sm text-destructive">{lineText(t, error)}</p> : null}

      <div className="sticky -bottom-5 mt-auto flex flex-wrap items-center gap-2 border-t bg-background/95 pt-3 pb-1 backdrop-blur">
        <span className="mr-auto text-xs text-muted-foreground">
          {chosen.length === 0
            ? t('import.selectPrompt')
            : chosenHarnessCount > 1
              ? t('import.selectedAcross', { count: chosen.length, tools: chosenHarnessCount })
              : t('import.selected', { count: chosen.length })}
        </span>
        <Button
          variant="outline"
          size="sm"
          onClick={() => void loadScan()}
          disabled={scanLoading || submitting}
        >
          <FileSearch />
          {t('import.rescan')}
        </Button>
        {prunableChosen.length > 0 ? (
          <Button
            variant="outline"
            size="sm"
            className="text-destructive hover:bg-destructive/10 hover:text-destructive"
            disabled={submitting}
            onClick={() => setConfirmPruneOpen(true)}
          >
            <Trash2 />
            {t('import.pruneSelectedCount', { count: prunableChosen.length })}
          </Button>
        ) : null}
        <Button
          size="sm"
          disabled={adoptableChosen.length === 0 || blocked.length > 0 || submitting}
          onClick={() => void submitAdopt()}
        >
          {submitting ? <Loader2 className="animate-spin" /> : null}
          {adoptableChosen.length > 0
            ? t('import.importSelectedCount', { count: adoptableChosen.length })
            : t('import.importSelected')}
        </Button>
      </div>

      <AlertDialog open={confirmPruneOpen} onOpenChange={setConfirmPruneOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('import.pruneConfirmTitle')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('import.pruneConfirmBody', { count: prunableChosen.length })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={submitting}>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              disabled={submitting}
              onClick={(event) => {
                event.preventDefault();
                void submitPrune();
              }}
            >
              {submitting ? <Loader2 className="animate-spin" /> : null}
              {t('import.pruneConfirmAction')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/** The note explaining an empty candidate list. */
function noteText(t: TFunction, result: ScanHarnessResult): string {
  return result.noteCode ? lineText(t, { key: result.noteCode, params: result.noteData }) : '';
}
