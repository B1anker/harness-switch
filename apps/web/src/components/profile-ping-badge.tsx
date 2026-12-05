import type { ProbeResult } from '@seaveyon/harness-switch-shared';
import { PROBE_CODES } from '@seaveyon/harness-switch-shared';
import { Activity, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useTranslation } from '@/lib/i18n';
import { lineText, messageLine } from '@/lib/messages';
import { cn } from '@/lib/utils';

export function ProfilePingButton({
  profileName,
  result,
  pending = false,
  disabled = false,
  onPing,
}: {
  profileName: string;
  result?: ProbeResult;
  pending?: boolean;
  disabled?: boolean;
  onPing(): void;
}) {
  const { t } = useTranslation();
  const label = `${t('probe.quickPing')} ${profileName}`;

  if (pending) {
    return (
      <Button
        type="button"
        size="sm"
        variant="ghost"
        disabled
        aria-label={label}
        className="h-8 gap-1.5 px-2 font-mono text-xs text-muted-foreground"
      >
        <Loader2 className="size-3.5 animate-spin" />
        {t('probe.pingingAll')}
      </Button>
    );
  }

  if (!result) {
    return (
      <Button
        type="button"
        size="sm"
        variant="ghost"
        disabled={disabled}
        aria-label={label}
        title={label}
        onClick={onPing}
        className="h-8 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
      >
        <Activity className="size-3.5" />
        <span className="hidden sm:inline">{t('probe.quickPing')}</span>
      </Button>
    );
  }

  const ok = result.ok;
  const detail = ok
    ? result.models
      ? t('probe.ok', { latencyMs: result.latencyMs ?? 0, count: result.models.length })
      : t('probe.okNoCatalog', { latencyMs: result.latencyMs ?? 0 })
    : lineText(
        t,
        messageLine({ code: result.code ?? PROBE_CODES.networkError, data: result.data }),
      );
  const badgeText = ok
    ? t('probe.latencyBadge', { ms: result.latencyMs ?? 0 })
    : result.status
      ? t('probe.httpStatusBadge', { status: result.status })
      : t('probe.failedBadge');

  return (
    <button
      type="button"
      disabled={disabled}
      aria-label={label}
      title={detail}
      onClick={onPing}
      className={cn(
        'inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 font-mono text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50',
        ok
          ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-300'
          : 'border-destructive/30 bg-destructive/10 text-destructive hover:bg-destructive/15',
      )}
    >
      <span
        aria-hidden
        className={cn('size-1.5 rounded-full', ok ? 'bg-emerald-500' : 'bg-destructive')}
      />
      {badgeText}
    </button>
  );
}
