import type { SessionDetailResponse, SessionSummary } from '@seaveyon/harness-switch-shared';
import { Check, Copy, Loader2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useI18n, useTranslation } from '@/lib/i18n';
import { errorText } from '@/lib/messages';
import { useAppStore } from '@/stores/app-store';

export function SessionDetailDialog({
  session,
  onClose,
}: {
  session: SessionSummary | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { locale } = useI18n();
  const loadDetail = useAppStore((state) => state.loadSessionDetail);
  const [detail, setDetail] = useState<SessionDetailResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [copied, setCopied] = useState(false);

  const load = useCallback(
    async (id: string, offset: number, append: boolean) => {
      setLoading(true);
      setError(null);
      try {
        const result = await loadDetail(id, offset, 200);
        setDetail((previous) =>
          append && previous
            ? { ...result, messages: [...previous.messages, ...result.messages] }
            : result,
        );
      } catch (cause) {
        setError(cause);
      } finally {
        setLoading(false);
      }
    },
    [loadDetail],
  );

  useEffect(() => {
    setDetail(null);
    setCopied(false);
    if (session) {
      void load(session.id, 0, false);
    }
  }, [load, session]);

  function copyCommand(): void {
    if (!session) {
      return;
    }
    void navigator.clipboard.writeText(session.resumeCommand);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  }

  return (
    <Dialog open={!!session} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="grid h-[min(52rem,85dvh)] max-w-4xl grid-rows-[auto_auto_minmax(0,1fr)_auto] gap-4">
        <DialogHeader>
          <DialogTitle className="pr-8">{session?.title}</DialogTitle>
          <DialogDescription className="break-all text-left">
            {session?.cwd || session?.nativeId}
            {session?.models.length ? ` · ${session.models.join(', ')}` : ''}
          </DialogDescription>
        </DialogHeader>
        <div className="flex min-w-0 items-center gap-2 rounded-lg border bg-muted/30 p-2">
          <code className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap px-1 text-xs">
            {session?.resumeCommand}
          </code>
          <Button variant="outline" size="sm" className="shrink-0" onClick={copyCommand}>
            {copied ? <Check /> : <Copy />}
            {copied ? t('insights.copied') : t('insights.copyResume')}
          </Button>
        </div>
        <div className="min-h-0 space-y-3 overflow-y-auto pr-1" aria-live="polite">
          {error ? <Alert>{errorText(t, error)}</Alert> : null}
          {detail?.messages.map((message, index) => (
            <article
              key={`${message.id}-${message.timestamp}-${index}`}
              className="rounded-lg border bg-card p-3.5"
            >
              <div className="mb-2 flex items-center justify-between gap-3 text-xs text-muted-foreground">
                <span className="font-medium text-foreground">
                  {t(`insights.roles.${message.role}`)}
                </span>
                <time dateTime={message.timestamp}>
                  {new Date(message.timestamp).toLocaleString(locale)}
                </time>
              </div>
              <pre className="whitespace-pre-wrap break-words font-sans text-sm leading-6">
                {message.text}
              </pre>
            </article>
          ))}
          {!loading && detail?.messages.length === 0 && !error ? (
            <p className="py-8 text-center text-sm text-muted-foreground">
              {t('insights.noMessages')}
            </p>
          ) : null}
          {loading ? (
            <p
              role="status"
              className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground"
            >
              <Loader2 className="size-4 animate-spin" />
              {t('insights.loadingDetail')}
            </p>
          ) : null}
        </div>
        <div className="flex items-center justify-between border-t pt-3 text-xs text-muted-foreground">
          <span>
            {t('insights.messageCount', {
              count: detail?.messageTotal ?? session?.messageCount ?? 0,
            })}
          </span>
          {detail && detail.messages.length < detail.messageTotal ? (
            <Button
              variant="outline"
              size="sm"
              disabled={loading}
              onClick={() => session && void load(session.id, detail.messages.length, true)}
            >
              {t('insights.loadMore')}
            </Button>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
