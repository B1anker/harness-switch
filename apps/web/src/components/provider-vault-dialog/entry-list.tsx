import type { ProviderPublic } from '@seaveyon/harness-switch-shared';
import { ChevronDown, Eye, EyeOff, Pencil, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useI18n, useTranslation } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import type { ProviderUsage } from './usage';

const INLINE_PROFILE_LIMIT = 2;

/**
 * The vault's entries with what each is used by.
 *
 * Presentational: revealing, editing and deleting all belong to the dialog, which owns the
 * requests. A referenced entry cannot be deleted here — its usage is on display, so the
 * answer to "why not" is already on screen instead of arriving as a 409 after a confirm.
 */
export function EntryList({
  entries,
  revealed,
  usageOf,
  onToggleReveal,
  onEdit,
  onDelete,
}: {
  entries: ProviderPublic[];
  /** Plaintext keys the user chose to reveal, keyed by entry id. */
  revealed: Record<string, string>;
  usageOf: (id: string) => ProviderUsage | null;
  onToggleReveal: (entry: ProviderPublic) => void;
  onEdit: (entry: ProviderPublic) => void;
  onDelete: (entry: ProviderPublic) => void;
}) {
  const { locale } = useI18n();
  const { t } = useTranslation();
  return (
    <ul className="space-y-3">
      {entries.map((entry) => {
        const usage = usageOf(entry.id);
        const shown = revealed[entry.id] !== undefined;
        return (
          <li
            key={entry.id}
            className="space-y-3 rounded-lg border bg-card p-4 shadow-[0_1px_2px_rgb(0_0_0/0.03)] transition-colors hover:border-foreground/15"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="text-sm font-semibold text-foreground">{entry.name}</p>
                  {entry.apiKeyConfigured ? (
                    <Badge
                      variant="secondary"
                      className="gap-1.5 border-emerald-500/20 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                    >
                      <span className="size-1.5 rounded-full bg-emerald-500" aria-hidden />
                      {t('vault.keyConfigured')}
                    </Badge>
                  ) : (
                    <Badge variant="outline">{t('vault.keyMissing')}</Badge>
                  )}
                  <UsageSummary usage={usage} />
                </div>
                <p className="font-mono text-[11px] text-muted-foreground/80">
                  {formatTime(entry.updatedAt, locale)}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Button
                  size="icon"
                  variant="ghost"
                  className="size-7 text-muted-foreground hover:text-foreground"
                  aria-label={
                    shown
                      ? t('vault.hide', { name: entry.name })
                      : t('vault.reveal', { name: entry.name })
                  }
                  onClick={() => onToggleReveal(entry)}
                >
                  {shown ? <EyeOff /> : <Eye />}
                </Button>
                <Button
                  size="icon"
                  variant="ghost"
                  className="size-7 text-muted-foreground hover:text-foreground"
                  aria-label={t('vault.edit', { name: entry.name })}
                  onClick={() => onEdit(entry)}
                >
                  <Pencil />
                </Button>
                <Button
                  size="icon"
                  variant="ghost"
                  className="size-7 text-muted-foreground hover:text-destructive"
                  aria-label={t('vault.delete', { name: entry.name })}
                  // Only what is known to reference the entry blocks the click; usage that
                  // has not loaded yet leaves this enabled and lets the server refuse.
                  disabled={usage?.referenced === true}
                  title={usage?.referenced ? t('vault.deleteBlocked') : undefined}
                  onClick={() => onDelete(entry)}
                >
                  <Trash2 />
                </Button>
              </div>
            </div>

            {entry.notes ? <p className="text-xs text-muted-foreground">{entry.notes}</p> : null}

            {entry.endpoints.length > 0 ? (
              <ul className="space-y-1.5 rounded-md border bg-muted/35 px-3 py-2">
                {entry.endpoints.map((endpoint) => (
                  <li
                    key={endpoint.key}
                    className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs"
                  >
                    <code className="rounded bg-card px-1.5 py-0.5 font-mono text-[11px] font-medium text-foreground ring-1 ring-border/70">
                      {endpoint.key}
                    </code>
                    <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted-foreground">
                      {endpoint.baseUrl}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-muted-foreground">{t('vault.noEndpoints')}</p>
            )}

            <UsageDetails usage={usage} />

            {shown ? (
              <p className="break-all rounded-md border bg-muted/60 px-3 py-2 font-mono text-xs">
                {revealed[entry.id]}
              </p>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

/** "2 templates · 1 standalone profile", or that nothing refers to the entry. */
function UsageSummary({ usage }: { usage: ProviderUsage | null }) {
  const { t } = useTranslation();
  if (!usage) {
    return null;
  }
  const parts = [
    usage.templates.length ? t('vault.usageTemplates', { count: usage.templates.length }) : '',
    usage.profiles.length ? t('vault.usageProfiles', { count: usage.profiles.length }) : '',
  ].filter(Boolean);
  return (
    <Badge variant={parts.length ? 'secondary' : 'outline'}>
      {parts.length ? parts.join(' · ') : t('vault.unused')}
    </Badge>
  );
}

/** The names behind the counts, collapsed cleanly when many profiles share one provider. */
function UsageDetails({ usage }: { usage: ProviderUsage | null }) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  if (!usage || (!usage.templates.length && !usage.profiles.length)) {
    return null;
  }
  const separator = t('common.listSeparator');
  const overflow = usage.profiles.length - INLINE_PROFILE_LIMIT;
  const compactProfiles = overflow > 0 && !expanded;

  return (
    <ul
      className="space-y-1.5 border-t pt-2.5 text-xs text-muted-foreground"
      aria-label={t('vault.usageLabel')}
    >
      {usage.templates.length ? (
        <li className="leading-relaxed">
          {t('vault.usageTemplateNames', { names: usage.templates.join(separator) })}
        </li>
      ) : null}
      {usage.profiles.length ? (
        <li className="space-y-1.5">
          {overflow <= 0 ? (
            <span>{t('vault.usageProfileNames', { names: usage.profiles.join(separator) })}</span>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="truncate">
                  {t('vault.usageProfileNames', {
                    names: usage.profiles.slice(0, INLINE_PROFILE_LIMIT).join(separator),
                  })}
                </span>
                <button
                  type="button"
                  aria-expanded={expanded}
                  onClick={() => setExpanded((current) => !current)}
                  className="inline-flex cursor-pointer items-center gap-0.5 rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] font-medium text-foreground transition-colors hover:bg-muted/80"
                >
                  {compactProfiles
                    ? t('vault.usageMore', { count: overflow })
                    : t('vault.usageCollapse')}
                  <ChevronDown
                    className={cn('size-3 transition-transform', expanded && 'rotate-180')}
                  />
                </button>
              </div>
              {expanded ? (
                <div className="flex flex-wrap gap-1.5 rounded-md bg-muted/40 p-2">
                  {usage.profiles.map((name) => (
                    <span
                      key={name}
                      className="rounded border bg-card px-1.5 py-0.5 font-mono text-[11px] text-foreground"
                    >
                      {name}
                    </span>
                  ))}
                </div>
              ) : null}
            </>
          )}
        </li>
      ) : null}
    </ul>
  );
}

function formatTime(value: string, locale: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString(locale);
}
