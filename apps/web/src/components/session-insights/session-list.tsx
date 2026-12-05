import type { SessionSummary } from '@seaveyon/harness-switch-shared';
import { HARNESS_LABELS } from '@seaveyon/harness-switch-shared';
import { Check, ChevronRight, Copy, MessageSquareText } from 'lucide-react';
import { HarnessIcon } from '@/components/harness-icon';
import { Button } from '@/components/ui/button';
import { formatCompactNumber, formatUsd } from '@/lib/format-usage';
import { useI18n, useTranslation } from '@/lib/i18n';

export function SessionList({
  sessions,
  copiedId,
  onCopy,
  onOpen,
}: {
  sessions: SessionSummary[];
  copiedId: string;
  onCopy: (session: SessionSummary) => void;
  onOpen: (session: SessionSummary) => void;
}) {
  const { t } = useTranslation();
  const { locale } = useI18n();

  return (
    <div className="divide-y">
      {sessions.map((session) => (
        <div key={session.id} className="flex items-start gap-2 py-3.5 first:pt-0 last:pb-0">
          <button
            type="button"
            aria-label={t('insights.openSession', { title: session.title })}
            onClick={() => onOpen(session)}
            className="group flex min-w-0 flex-1 cursor-pointer items-start gap-3 rounded-lg p-2 text-left transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <HarnessIcon id={session.harness} className="mt-0.5 shrink-0" />
            <span className="min-w-0 flex-1">
              <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="max-w-full truncate text-sm font-medium">{session.title}</span>
                <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                  {HARNESS_LABELS[session.harness]}
                </span>
              </span>
              <span className="mt-1 block truncate text-xs text-muted-foreground">
                {session.cwd || session.nativeId}
              </span>
              <span className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                <time dateTime={session.lastActivityAt}>
                  {new Date(session.lastActivityAt).toLocaleString(locale)}
                </time>
                <span>{formatCompactNumber(session.totalTokens, locale)} tokens</span>
                <span>{formatUsd(session.costUsd, session.estimated, !session.costComplete)}</span>
                <span className="flex items-center gap-1">
                  <MessageSquareText className="size-3" />
                  {session.messageCount}
                </span>
              </span>
            </span>
            <ChevronRight className="mt-1 size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
          </button>
          <Button
            variant="ghost"
            size="icon"
            className="mt-1 size-8 shrink-0"
            aria-label={t('insights.copyResumeFor', { title: session.title })}
            title={t('insights.copyResume')}
            onClick={() => onCopy(session)}
          >
            {copiedId === session.id ? <Check /> : <Copy />}
          </Button>
        </div>
      ))}
    </div>
  );
}
