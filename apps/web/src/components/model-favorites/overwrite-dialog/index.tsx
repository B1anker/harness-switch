import { catalogKey, type FavoriteInput } from '@seaveyon/harness-switch-shared';
import { FavoritePreview } from '@/components/model-favorite-apply-dialog/preview';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useTranslation } from '@/lib/i18n';
import { useAppStore } from '@/stores/app-store';
import type { FavoriteListItem } from '@/stores/slices/model-favorites';
import { AffectedRows } from './affected-rows';
import { type OverwriteMode, type OverwriteResult, useOverwriteFlow } from './use-overwrite-flow';

/**
 * The second-level dialog over the template editor. Conflict mode previews a draft save
 * against its stranded references; resume mode finishes configurations a previous
 * confirm left pending. Both show the real diffs first and apply exactly those.
 */
export function OverwriteDialog({
  favorite,
  mode,
  pending = [],
  onClose,
  onDone,
}: {
  favorite: FavoriteListItem;
  mode: OverwriteMode;
  pending?: Array<{
    harness: FavoriteListItem['references'][number]['harness'];
    profile: string;
    connectionId: string;
    inUse: boolean;
  }>;
  onClose(): void;
  onDone(): void;
}) {
  const { t } = useTranslation();
  const flow = useOverwriteFlow({ favorite, mode, pending, onClose, onDone });
  const titleKey =
    mode.kind === 'conflict' ? 'favorites.overwrite.title' : 'favorites.overwrite.resumeTitle';
  const introKey =
    mode.kind === 'conflict' ? 'favorites.overwrite.intro' : 'favorites.overwrite.resumeIntro';
  const items = mode.kind === 'conflict' ? (flow.preview?.items ?? []) : flow.resumeItems;
  return (
    <Dialog open onOpenChange={(open) => !open && !flow.busy && flow.close()}>
      <DialogContent className="flex h-[min(860px,92dvh)] max-w-4xl flex-col gap-0 overflow-hidden p-0 data-[state=open]:animate-none data-[state=closed]:animate-none">
        <DialogHeader className="shrink-0 border-b px-6 pb-4 pt-5 text-left sm:px-8">
          <DialogTitle className="text-xl">{t(titleKey)}</DialogTitle>
          <DialogDescription>{t(introKey)}</DialogDescription>
        </DialogHeader>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-6 py-4 sm:px-8">
          {flow.stale ? <Alert variant="warning">{t('favorites.overwrite.stale')}</Alert> : null}
          {flow.error ? (
            <p role="alert" className="text-destructive">
              {flow.error}
            </p>
          ) : null}
          {flow.phase !== 'results' ? (
            <>
              {mode.kind === 'conflict' && flow.preview ? (
                <TemplateDiff favorite={favorite} draft={mode.draft} />
              ) : null}
              {mode.kind === 'conflict' && flow.preview ? (
                <AffectedRows
                  rows={flow.preview.affected}
                  draft={mode.draft}
                  decisions={flow.decisions}
                  candidates={(row) =>
                    flow.candidates(row).map((connection) => ({
                      id: connection.id,
                      label: connection.label,
                      protocol: connection.protocol,
                      requestModelId: connection.requestModelId,
                      providerId: connection.providerId,
                      endpointKey: connection.endpointKey,
                    }))
                  }
                  decide={flow.decide}
                  consent={flow.consent}
                />
              ) : null}
              {flow.preview && flow.preview.blockers.length ? (
                <Alert variant="destructive">
                  {t('favorites.overwrite.blockedTitle')}
                  {flow.preview.blockers.map((blocker, index) => (
                    <span key={`${blocker.code}-${index}`} className="mt-1 block">
                      {t(catalogKey(blocker.code), blocker.data)}
                    </span>
                  ))}
                </Alert>
              ) : null}
              {flow.busy && !flow.preview && mode.kind === 'conflict' ? (
                <p className="text-sm text-muted-foreground">
                  {t('favorites.overwrite.computing')}
                </p>
              ) : null}
              {items.map((item) => (
                <FavoritePreview key={`${item.harness}/${item.profile}`} item={item} />
              ))}
            </>
          ) : (
            <ResultList results={flow.results} busy={flow.busy} onRetry={flow.retry} />
          )}
        </div>
        <div className="flex shrink-0 flex-wrap justify-end gap-2 border-t bg-muted/20 px-6 py-3">
          {flow.stale ? (
            <Button
              variant="outline"
              disabled={flow.busy}
              onClick={
                mode.kind === 'conflict' ? flow.refresh : () => void flow.loadResumePreview()
              }
            >
              {t('favorites.overwrite.refresh')}
            </Button>
          ) : null}
          <Button variant="outline" disabled={flow.busy} onClick={flow.close}>
            {t('common.cancel')}
          </Button>
          {flow.phase !== 'results' ? (
            <Button disabled={!flow.canConfirm} onClick={() => void flow.confirm()}>
              {t(
                mode.kind === 'conflict'
                  ? 'favorites.overwrite.confirm'
                  : 'favorites.overwrite.resumeButton',
                {
                  count: items.length,
                },
              )}
            </Button>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Removed, added and re-pointed rows of the template itself — no server round-trip needed. */
function TemplateDiff({ favorite, draft }: { favorite: FavoriteListItem; draft: FavoriteInput }) {
  const { t } = useTranslation();
  const providers = useAppStore((state) => state.providers);
  const providerName = (providerId: string) =>
    providers?.find((provider) => provider.id === providerId)?.name ?? providerId;
  const removed = favorite.connections.filter(
    (connection) => !draft.connections.some((entry) => entry.id === connection.id),
  );
  const added = draft.connections.filter(
    (connection) => !favorite.connections.some((entry) => entry.id === connection.id),
  );
  const changed = draft.connections.flatMap((connection) => {
    const before = favorite.connections.find((entry) => entry.id === connection.id);
    return before && before.requestModelId !== connection.requestModelId
      ? [{ before, after: connection }]
      : [];
  });
  if (!removed.length && !added.length && !changed.length) {
    return null;
  }
  return (
    <section className="space-y-1 rounded-xl border bg-muted/20 p-3">
      <p className="text-sm font-medium">{t('favorites.overwrite.templateDiff')}</p>
      {[
        ...removed.map((connection) => ({
          key: `-${connection.id}`,
          text: `− ${providerName(connection.providerId)} · ${connection.requestModelId}`,
        })),
        ...added.map((connection) => ({
          key: `+${connection.id}`,
          text: `+ ${providerName(connection.providerId)} · ${connection.requestModelId}`,
        })),
        ...changed.map(({ before, after }) => ({
          key: `~${before.id}`,
          text: `~ ${providerName(before.providerId)} · ${before.requestModelId} → ${after.requestModelId}`,
        })),
      ].map((line) => (
        <p key={line.key} className="font-mono text-xs text-muted-foreground">
          {line.text}
        </p>
      ))}
    </section>
  );
}

function ResultList({
  results,
  busy,
  onRetry,
}: {
  results: OverwriteResult[];
  busy: boolean;
  onRetry(result: OverwriteResult): void;
}) {
  const { t } = useTranslation();
  return (
    <div className="space-y-2" aria-label={t('favorites.results')}>
      {results.map((result) => {
        const succeeded = result.status === 'applied' || result.status === 'unchanged';
        return (
          <div
            key={`${result.harness}/${result.profile}`}
            className="flex flex-wrap items-center gap-2 rounded-xl border bg-card p-3"
          >
            <span className="min-w-0 flex-1 break-all text-sm font-medium">
              {t(`favorites.toolNames.${result.harness}`)} · {result.profile}
            </span>
            {result.code ? (
              <span className="text-xs text-muted-foreground">{t(catalogKey(result.code))}</span>
            ) : null}
            <Badge variant={succeeded ? 'secondary' : 'destructive'}>
              {t(
                `favorites.resultStatus.${succeeded ? (result.status === 'unchanged' ? 'activatedUnchanged' : 'activated') : result.status === 'skipped' ? 'skipped' : 'failed'}`,
              )}
            </Badge>
            {!succeeded && result.status === 'failed' ? (
              <Button size="sm" variant="outline" disabled={busy} onClick={() => onRetry(result)}>
                {t('favorites.overwrite.retry')}
              </Button>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
