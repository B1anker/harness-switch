import type { HarnessId, SessionListQuery, SessionSummary } from '@seaveyon/harness-switch-shared';
import {
  Activity,
  ChevronLeft,
  ChevronRight,
  Coins,
  Database,
  Loader2,
  RefreshCw,
  Search,
} from 'lucide-react';
import { type FormEvent, useEffect, useState } from 'react';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { formatCompactNumber, formatUsd } from '@/lib/format-usage';
import { useI18n, useTranslation } from '@/lib/i18n';
import { lineText } from '@/lib/messages';
import { useAppStore } from '@/stores/app-store';
import { SessionDetailDialog } from './session-detail-dialog';
import { SessionList } from './session-list';
import { CostTrendChart } from './trend-chart';

const FILTERABLE_HARNESSES: HarnessId[] = ['claude', 'codex', 'kimi', 'pi'];
const PAGE_SIZE = 50;

export function SessionInsights() {
  const { t } = useTranslation();
  const { locale } = useI18n();
  const usage = useAppStore((state) => state.usage);
  const usageLoading = useAppStore((state) => state.usageLoading);
  const usageError = useAppStore((state) => state.usageError);
  const sessions = useAppStore((state) => state.sessionList);
  const sessionsLoading = useAppStore((state) => state.sessionListLoading);
  const sessionsError = useAppStore((state) => state.sessionListError);
  const total = useAppStore((state) => state.sessionTotal);
  const loadUsage = useAppStore((state) => state.loadUsage);
  const loadSessions = useAppStore((state) => state.loadSessions);
  const refreshInsights = useAppStore((state) => state.refreshInsights);
  const [query, setQuery] = useState('');
  const [harness, setHarness] = useState('all');
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<SessionSummary | null>(null);
  const [copiedId, setCopiedId] = useState('');
  const [refreshing, setRefreshing] = useState(false);

  const filters: SessionListQuery = {
    query: query.trim() || undefined,
    harness: harness === 'all' ? undefined : (harness as HarnessId),
    offset: page * PAGE_SIZE,
    limit: PAGE_SIZE,
  };

  useEffect(() => {
    void loadUsage(30);
    void loadSessions({ limit: 50 });
  }, [loadSessions, loadUsage]);

  function search(event: FormEvent): void {
    event.preventDefault();
    setPage(0);
    void loadSessions({ ...filters, offset: 0 });
  }

  function changeHarness(value: string): void {
    setHarness(value);
    setPage(0);
    void loadSessions({
      query: query.trim() || undefined,
      harness: value === 'all' ? undefined : (value as HarnessId),
      offset: 0,
      limit: PAGE_SIZE,
    });
  }

  function goToPage(next: number): void {
    setPage(next);
    void loadSessions({ ...filters, offset: next * PAGE_SIZE });
  }

  function refresh(): void {
    setRefreshing(true);
    void refreshInsights(filters).finally(() => setRefreshing(false));
  }

  function copy(session: SessionSummary): void {
    void navigator.clipboard.writeText(session.resumeCommand);
    setCopiedId(session.id);
    setTimeout(() => setCopiedId(''), 1600);
  }

  const totals = usage?.totals;
  const cards = totals
    ? [
        {
          label: t('insights.totalTokens'),
          value: formatCompactNumber(totals.totalTokens, locale),
          icon: Activity,
        },
        {
          label: t('insights.inputTokens'),
          value: formatCompactNumber(totals.inputTokens, locale),
          icon: Database,
        },
        {
          label: t('insights.outputTokens'),
          value: formatCompactNumber(totals.outputTokens, locale),
          icon: Database,
        },
        {
          label: t('insights.cacheTokens'),
          value: `${formatCompactNumber(totals.cacheReadTokens, locale)} / ${formatCompactNumber(totals.cacheWriteTokens, locale)}`,
          icon: Database,
        },
        {
          label: t('insights.totalCost'),
          value: formatUsd(totals.costUsd, totals.estimated, !totals.costComplete),
          icon: Coins,
        },
      ]
    : [];

  return (
    <main className="workspace-page space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="workspace-eyebrow">{t('insights.eyebrow')}</p>
          <h2 className="mt-1 text-xl font-semibold tracking-tight sm:text-2xl">
            {t('insights.title')}
          </h2>
          <p className="mt-1.5 text-sm text-muted-foreground">{t('insights.subtitle')}</p>
        </div>
        <Button variant="outline" size="sm" disabled={refreshing} onClick={refresh}>
          {refreshing ? <Loader2 className="animate-spin" /> : <RefreshCw />}
          {t('insights.refresh')}
        </Button>
      </div>

      {usageError ? <Alert>{lineText(t, usageError)}</Alert> : null}
      {usageLoading && !usage ? (
        <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
          {t('insights.loadingUsage')}
        </p>
      ) : null}
      {totals ? (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
            {cards.map((card) => (
              <section key={card.label} className="workspace-surface p-4">
                <card.icon className="size-4 text-muted-foreground" />
                <p className="mt-3 break-all text-xl font-semibold tabular-nums">{card.value}</p>
                <p className="mt-1 text-xs text-muted-foreground">{card.label}</p>
              </section>
            ))}
          </div>
          <p className="text-xs leading-5 text-muted-foreground">
            {totals.costComplete ? t('insights.costHint') : t('insights.partialCost')}
            {totals.unpricedModels.length
              ? ` ${t('insights.unpricedModels', { models: totals.unpricedModels.join(', ') })}`
              : ''}
          </p>
          <CostTrendChart daily={usage!.daily} />
        </>
      ) : null}

      <section className="workspace-surface p-5" aria-labelledby="session-search-title">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 id="session-search-title" className="text-sm font-semibold">
              {t('insights.sessionsTitle')}
            </h3>
            <p className="mt-1 text-xs text-muted-foreground">{t('insights.sessionsHint')}</p>
          </div>
          <span className="text-xs text-muted-foreground">
            {t('insights.sessionTotal', { count: total })}
          </span>
        </div>
        <form onSubmit={search} className="mt-4 flex flex-col gap-2 sm:flex-row">
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t('insights.searchPlaceholder')}
            aria-label={t('insights.searchLabel')}
            className="flex-1"
          />
          <Select value={harness} onValueChange={changeHarness}>
            <SelectTrigger className="sm:w-44" aria-label={t('insights.harnessFilter')}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t('insights.allHarnesses')}</SelectItem>
              {FILTERABLE_HARNESSES.map((id) => (
                <SelectItem key={id} value={id}>
                  {t(`favorites.toolNames.${id}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button type="submit" variant="outline" disabled={sessionsLoading}>
            {sessionsLoading ? <Loader2 className="animate-spin" /> : <Search />}
            {t('insights.search')}
          </Button>
        </form>
        <div className="mt-5">
          {sessionsError ? <Alert>{lineText(t, sessionsError)}</Alert> : null}
          {sessions?.length ? (
            <SessionList
              sessions={sessions}
              copiedId={copiedId}
              onCopy={copy}
              onOpen={setSelected}
            />
          ) : null}
          {total > PAGE_SIZE ? (
            <nav
              aria-label={t('insights.pagination')}
              className="mt-4 flex items-center justify-between border-t pt-4"
            >
              <Button
                variant="outline"
                size="sm"
                disabled={page === 0 || sessionsLoading}
                onClick={() => goToPage(page - 1)}
              >
                <ChevronLeft />
                {t('insights.previousPage')}
              </Button>
              <span className="text-xs text-muted-foreground">
                {t('insights.page', {
                  current: page + 1,
                  total: Math.max(1, Math.ceil(total / PAGE_SIZE)),
                })}
              </span>
              <Button
                variant="outline"
                size="sm"
                disabled={(page + 1) * PAGE_SIZE >= total || sessionsLoading}
                onClick={() => goToPage(page + 1)}
              >
                {t('insights.nextPage')}
                <ChevronRight />
              </Button>
            </nav>
          ) : null}
          {!sessionsLoading && sessions && sessions.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">
              {t('insights.noSessions')}
            </p>
          ) : null}
          {sessionsLoading && !sessions ? (
            <p
              role="status"
              className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground"
            >
              <Loader2 className="size-4 animate-spin" />
              {t('insights.loadingSessions')}
            </p>
          ) : null}
        </div>
      </section>
      <SessionDetailDialog session={selected} onClose={() => setSelected(null)} />
    </main>
  );
}
