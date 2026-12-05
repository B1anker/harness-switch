import { HARNESS_LABELS, isHarnessId } from '@seaveyon/harness-switch-shared';
import { Loader2, RefreshCcw, ShieldAlert } from 'lucide-react';
import { useEffect } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useI18n, useTranslation } from '@/lib/i18n';
import { lineText } from '@/lib/messages';
import { useAppStore } from '@/stores/app-store';

export function AuditTimelineTab() {
  const { locale } = useI18n();
  const { t } = useTranslation();
  const audit = useAppStore((state) => state.audit);
  const loading = useAppStore((state) => state.auditLoading);
  const error = useAppStore((state) => state.auditError);
  const loadAudit = useAppStore((state) => state.loadAudit);

  useEffect(() => {
    void loadAudit();
  }, [loadAudit]);

  const items = audit ?? [];

  return (
    <section className="workspace-surface space-y-4 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold">{t('timeline.tabs.audit')}</h3>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
            {t('timeline.auditSubtitle')}
          </p>
        </div>
        <Button variant="outline" size="sm" disabled={loading} onClick={() => void loadAudit()}>
          <RefreshCcw className={loading ? 'animate-spin' : undefined} />
          {t('operations.refresh')}
        </Button>
      </div>

      {loading && items.length === 0 ? (
        <p className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
          {t('operations.loading')}
        </p>
      ) : null}
      {error ? <p className="py-4 text-sm text-destructive">{lineText(t, error)}</p> : null}
      {!loading && items.length === 0 ? (
        <p className="py-10 text-center text-sm text-muted-foreground">
          {t('timeline.auditEmpty')}
        </p>
      ) : null}

      {items.length > 0 ? (
        <ul className="divide-y rounded-xl border bg-background">
          {items.map((entry, index) => {
            const eventKey = `timeline.auditEvents.${entry.event}`;
            const eventLabel = t(eventKey, { defaultValue: entry.event });
            const isWarning =
              entry.event.endsWith('.failed') ||
              entry.event.endsWith('.locked') ||
              entry.event.endsWith('.rejected');
            return (
              <li
                key={`${entry.at}-${entry.event}-${index}`}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    {isWarning ? (
                      <ShieldAlert className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                    ) : null}
                    <span className="text-sm font-medium">{eventLabel}</span>
                    <Badge variant="secondary" className="font-mono text-[11px]">
                      {entry.event}
                    </Badge>
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {formatTime(entry.at, locale)}
                    {entry.user ? ` · ${t('timeline.auditUser', { user: entry.user })}` : ''}
                    {entry.detail ? ` · ${formatDetail(entry.detail)}` : ''}
                  </p>
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}

function formatDetail(detail: Record<string, string | number | boolean>): string {
  return Object.entries(detail)
    .map(([key, value]) => {
      if (key === 'harness' && typeof value === 'string' && isHarnessId(value)) {
        return HARNESS_LABELS[value];
      }
      return `${key}=${String(value)}`;
    })
    .join(' · ');
}

function formatTime(value: string, locale: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString(locale);
}
