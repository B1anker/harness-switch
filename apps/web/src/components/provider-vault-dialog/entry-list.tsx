import type { ProviderPublic } from '@seaveyon/harness-switch-shared';
import { Eye, EyeOff, Pencil, Trash2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useI18n, useTranslation } from '@/lib/i18n';
import type { ProviderUsage } from './usage';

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
    <ul className="max-h-80 divide-y overflow-y-auto rounded-xl border">
      {entries.map((entry) => {
        const usage = usageOf(entry.id);
        const shown = revealed[entry.id] !== undefined;
        return (
          <li key={entry.id} className="space-y-2 px-4 py-3">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="font-medium">{entry.name}</p>
                  {entry.apiKeyConfigured ? (
                    <Badge variant="secondary">{t('vault.keyConfigured')}</Badge>
                  ) : (
                    <Badge variant="outline">{t('vault.keyMissing')}</Badge>
                  )}
                  <UsageSummary usage={usage} />
                  <span className="font-mono text-[11px] text-muted-foreground">
                    {formatTime(entry.updatedAt, locale)}
                  </span>
                </div>
                {entry.notes ? (
                  <p className="text-xs text-muted-foreground">{entry.notes}</p>
                ) : null}
                {entry.endpoints.length > 0 ? (
                  <ul className="space-y-1">
                    {entry.endpoints.map((endpoint) => (
                      <li
                        key={endpoint.key}
                        className="flex flex-wrap items-center gap-x-2 gap-y-0.5"
                      >
                        <code className="font-mono text-xs">{endpoint.key}</code>
                        <span className="break-all font-mono text-[11px] text-muted-foreground">
                          {endpoint.baseUrl}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-xs text-muted-foreground">{t('vault.noEndpoints')}</p>
                )}
                <UsageDetails usage={usage} />
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <Button
                  size="icon"
                  variant="ghost"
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
                  aria-label={t('vault.edit', { name: entry.name })}
                  onClick={() => onEdit(entry)}
                >
                  <Pencil />
                </Button>
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={t('vault.delete', { name: entry.name })}
                  // Only what is known to reference the entry blocks the click; usage that
                  // has not loaded yet leaves this enabled and lets the server refuse.
                  disabled={usage?.referenced === true}
                  title={usage?.referenced ? t('vault.deleteBlocked') : undefined}
                  onClick={() => onDelete(entry)}
                >
                  <Trash2 className="text-destructive" />
                </Button>
              </div>
            </div>
            {shown ? (
              <p className="break-all rounded-lg bg-muted/60 px-3 py-2 font-mono text-xs">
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

/** The names behind the counts, so the user knows where to go to unlink the entry. */
function UsageDetails({ usage }: { usage: ProviderUsage | null }) {
  const { t } = useTranslation();
  if (!usage || (!usage.templates.length && !usage.profiles.length)) {
    return null;
  }
  const separator = t('common.listSeparator');
  return (
    <ul className="break-words text-xs text-muted-foreground" aria-label={t('vault.usageLabel')}>
      {usage.templates.length ? (
        <li>{t('vault.usageTemplateNames', { names: usage.templates.join(separator) })}</li>
      ) : null}
      {usage.profiles.length ? (
        <li>{t('vault.usageProfileNames', { names: usage.profiles.join(separator) })}</li>
      ) : null}
    </ul>
  );
}

function formatTime(value: string, locale: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString(locale);
}
