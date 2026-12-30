import type { FavoriteBackupEntry } from '@seaveyon/harness-switch-shared';
import {
  ArchiveRestore,
  ArrowLeft,
  ArrowRight,
  Clock3,
  History,
  Loader2,
  Plus,
  ShieldCheck,
  Undo2,
} from 'lucide-react';
import { useState } from 'react';
import { BackupImpact } from '@/components/backup-impact';
import { HarnessIcon } from '@/components/harness-icon';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { TabList, TabPanel } from '@/components/ui/tabs';
import { useI18n, useTranslation } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { useAppStore } from '@/stores/app-store';
import { AuditTimelineTab } from './audit-tab';
import { OperationsTimelineTab } from './operations-tab';
import { useTimeline } from './use-timeline';

type HistorySection = 'checkpoints' | 'operations' | 'audit';

const SECTIONS = [
  { id: 'checkpoints' as const, icon: ArchiveRestore },
  { id: 'operations' as const, icon: Undo2 },
  { id: 'audit' as const, icon: ShieldCheck },
] as const;

export function RecoveryTimeline() {
  const { t } = useTranslation();
  const { locale } = useI18n();
  const state = useTimeline();
  const harnesses = useAppStore((store) => store.harnesses);
  const [section, setSection] = useState<HistorySection>('checkpoints');

  const description = (entry: FavoriteBackupEntry) =>
    entry.context
      ? t(`favorites.backupAction.${entry.context.action}`, {
          name: entry.context.name ?? '',
          tools:
            entry.context.tools?.map((tool) => t(`favorites.toolNames.${tool}`)).join(' / ') ?? '',
        })
      : t(`favorites.backupReason.${entry.reason}`);
  const date = (entry: FavoriteBackupEntry) => new Date(entry.createdAt).toLocaleString(locale);
  const index = state.backups.findIndex((entry) => entry.id === state.selected?.id);

  return (
    <main className="workspace-page max-w-5xl space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold tracking-tight sm:text-2xl">
            {t('timeline.title')}
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">{t('timeline.subtitle')}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <TabList
            label={t('timeline.tabs.label')}
            idPrefix="history-section"
            items={SECTIONS}
            value={section}
            onChange={setSection}
            className="flex gap-1 rounded-xl border bg-card p-1"
            tabClassName="gap-1.5 px-3 py-1.5 text-xs font-medium"
          >
            {(item) => (
              <>
                <item.icon className="size-3.5" />
                {t(`timeline.tabs.${item.id}`)}
              </>
            )}
          </TabList>
          {section === 'checkpoints' ? (
            <Button
              variant="outline"
              size="sm"
              disabled={state.writing}
              onClick={() => void state.create()}
            >
              {state.writing ? <Loader2 className="animate-spin" /> : <Plus />}
              {t('favorites.backupNow')}
            </Button>
          ) : null}
        </div>
      </div>

      <TabPanel idPrefix="history-section" value={section} className="space-y-5">
        {section === 'operations' ? (
          <OperationsTimelineTab />
        ) : section === 'audit' ? (
          <AuditTimelineTab />
        ) : (
          <>
            {state.error ? <Alert>{state.error}</Alert> : null}
            {state.notice ? (
              <p
                role="status"
                className="flex items-center gap-2 rounded-lg border border-primary/20 bg-primary/5 p-3 text-sm"
              >
                <ShieldCheck className="size-4 text-primary" />
                {state.notice}
              </p>
            ) : null}
            <div className="grid items-start gap-6 lg:grid-cols-[17rem_minmax(0,1fr)]">
              <nav aria-label={t('timeline.points')} className="timeline-rail space-y-1">
                <button
                  type="button"
                  aria-current={!state.selected ? 'true' : undefined}
                  disabled={state.writing}
                  onClick={() => void state.select(null)}
                  className={cn('timeline-point', !state.selected && 'timeline-point-selected')}
                >
                  <ShieldCheck className="size-4 shrink-0" />
                  <span>
                    <strong className="block text-[13px]">{t('timeline.current')}</strong>
                    <span className="mt-0.5 block text-xs text-muted-foreground">
                      {t('timeline.currentHint')}
                    </span>
                  </span>
                </button>
                {state.loading ? (
                  <p role="status" className="p-3 text-sm">
                    {t('favorites.loading')}
                  </p>
                ) : null}
                {state.backups.map((entry) => (
                  <button
                    key={entry.id}
                    type="button"
                    disabled={state.writing}
                    aria-current={state.selected?.id === entry.id ? 'true' : undefined}
                    className={cn(
                      'timeline-point',
                      state.selected?.id === entry.id && 'timeline-point-selected',
                    )}
                    onClick={() => void state.select(entry.id)}
                  >
                    <Clock3 className="size-4 shrink-0" />
                    <span className="min-w-0">
                      <time
                        dateTime={entry.createdAt}
                        className="block font-mono text-[11px] tabular-nums"
                      >
                        {date(entry)}
                      </time>
                      <strong className="mt-1 block break-words text-[13px] font-medium">
                        {description(entry)}
                      </strong>
                    </span>
                  </button>
                ))}
                {!state.loading && !state.backups.length ? (
                  <p className="p-3 text-sm leading-6 text-muted-foreground">
                    {t('favorites.backupEmpty')}
                  </p>
                ) : null}
                <p className="p-3 text-xs leading-5 text-muted-foreground">
                  {t('favorites.backupHint')}
                </p>
              </nav>
              <div className="min-w-0">
                {state.selected ? (
                  <>
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                      <p className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
                        <History className="size-3.5" />
                        {t('timeline.snapshot')}
                      </p>
                      <div className="flex gap-1.5">
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={state.writing || index === state.backups.length - 1}
                          onClick={() => void state.select(state.backups[index + 1]!.id)}
                        >
                          <ArrowLeft />
                          {t('timeline.older')}
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={state.writing || index <= 0}
                          onClick={() => void state.select(state.backups[index - 1]!.id)}
                        >
                          {t('timeline.newer')}
                          <ArrowRight />
                        </Button>
                      </div>
                    </div>
                    <section
                      key={state.selected.id}
                      className="workspace-surface snapshot-front relative flex flex-col gap-4 p-5"
                      aria-label={t('favorites.restoreReview')}
                    >
                      <div className="flex items-start gap-3">
                        <ArchiveRestore className="mt-0.5 size-5 shrink-0 text-primary" />
                        <div>
                          <h3 className="font-mono text-base font-semibold tabular-nums">
                            {date(state.selected)}
                          </h3>
                          <p className="mt-1 break-words text-sm text-muted-foreground">
                            {description(state.selected)}
                          </p>
                        </div>
                      </div>
                      <p className="text-xs leading-relaxed text-muted-foreground">
                        {t('timeline.snapshotHint')}
                      </p>
                      <div className="snapshot-impact min-h-0 flex-1 overflow-y-auto overscroll-contain pr-1">
                        {state.checking ? (
                          <p
                            role="status"
                            className="flex items-center gap-2 py-8 text-sm text-muted-foreground"
                          >
                            <Loader2 className="size-4 animate-spin" />
                            {t('favorites.restoreChecking')}
                          </p>
                        ) : state.impact ? (
                          <BackupImpact preview={state.impact} />
                        ) : null}
                      </div>
                      <Alert variant="warning">{t('favorites.restoreScope')}</Alert>
                      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t pt-3.5">
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={state.writing || state.checking}
                          onClick={() => void state.select(state.selected!.id)}
                        >
                          {t('favorites.restoreRecheck')}
                        </Button>
                        <Button
                          disabled={
                            state.writing ||
                            !state.impact?.files.some((file) => file.action !== 'unchanged')
                          }
                          onClick={() => void state.restore()}
                        >
                          {state.writing ? (
                            <Loader2 className="animate-spin" />
                          ) : (
                            <ArchiveRestore />
                          )}
                          {t('timeline.restore')}
                        </Button>
                      </div>
                    </section>
                    <p className="mt-4 flex items-center justify-center gap-1.5 text-xs text-muted-foreground">
                      <ShieldCheck className="size-3.5" />
                      {t('timeline.protection')}
                    </p>
                  </>
                ) : (
                  <section className="workspace-surface space-y-5 p-5 sm:p-6">
                    <div className="flex items-center gap-2.5">
                      <ShieldCheck className="size-5 text-primary" />
                      <h3 className="text-base font-semibold">{t('timeline.current')}</h3>
                    </div>
                    <p className="text-sm leading-relaxed text-muted-foreground">
                      {t('timeline.currentDescription')}
                    </p>
                    <div className="divide-y rounded-lg border bg-muted/20 px-4">
                      {harnesses.map((harness) => (
                        <div key={harness.id} className="flex items-center gap-3 py-3">
                          <HarnessIcon id={harness.id} />
                          <span className="text-sm font-medium">{harness.label}</span>
                          <span className="ml-auto min-w-0 max-w-[55%] break-all text-right font-mono text-xs text-muted-foreground">
                            {harness.active?.model ||
                              t(harness.active?.official ? 'harness.official' : 'harness.inactive')}
                          </span>
                        </div>
                      ))}
                    </div>
                    {state.backups.length > 0 ? (
                      <p className="text-xs text-primary">{t('timeline.selectHint')}</p>
                    ) : (
                      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-dashed bg-muted/20 px-4 py-3">
                        <p className="text-xs leading-relaxed text-muted-foreground">
                          {t('timeline.emptySelectHint')}
                        </p>
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={state.writing}
                          onClick={() => void state.create()}
                        >
                          {state.writing ? <Loader2 className="animate-spin" /> : <Plus />}
                          {t('favorites.backupNow')}
                        </Button>
                      </div>
                    )}
                  </section>
                )}
              </div>
            </div>
          </>
        )}
      </TabPanel>
    </main>
  );
}
