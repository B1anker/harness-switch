import {
  favoriteToolModelConnections,
  type ToolModelCurrentDefault,
  type ToolModelDraft,
  type ToolModelItem,
  type ToolModelsHarness,
} from '@seaveyon/harness-switch-shared';
import { ArrowLeft, Check, Loader2, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ModelsPreview } from '@/components/model-favorite-apply-dialog/collection-preview';
import { FavoriteSelect } from '@/components/model-favorites/fields';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useTranslation } from '@/lib/i18n';
import { errorLine, lineText, type MessageLine } from '@/lib/messages';
import { toolModelLabel } from '@/lib/tool-model-label';
import { useEnsureLoaded } from '@/lib/use-probe';
import { useAppStore } from '@/stores/app-store';

type Source = { key: string; label: string; detail?: string; item: Omit<ToolModelItem, 'id'> };

/**
 * The whole model collection of one tool, whatever template or profile each model came
 * from. The draft can be saved on its own; a preview then shows the native diff before
 * anything is written, the same two steps the per-template apply pane walks through.
 */
export function ToolModelsDialog({
  harness,
  onClose,
}: {
  harness: ToolModelsHarness;
  onClose(): void;
}) {
  const { t } = useTranslation();
  const favorites = useAppStore((state) => state.favorites);
  const loadFavorites = useAppStore((state) => state.loadFavorites);
  const providers = useAppStore((state) => state.providers);
  const loadProviders = useAppStore((state) => state.loadProviders);
  useEnsureLoaded(favorites, loadFavorites);
  useEnsureLoaded(providers, loadProviders);
  const profiles = useAppStore(
    (state) => state.harnesses.find((entry) => entry.id === harness)?.profiles ?? [],
  );
  // Sources are only known once their list has loaded; before that nothing is stale.
  const profilesLoaded = useAppStore((state) =>
    state.harnesses.some((entry) => entry.id === harness),
  );
  const stored = useAppStore((state) =>
    state.toolModels.find((entry) => entry.harness === harness),
  );
  const loading = useAppStore((state) => state.toolModelsLoading);
  const loadError = useAppStore((state) => state.toolModelsError);
  const preview = useAppStore((state) => state.toolModelsPreview);
  const load = useAppStore((state) => state.loadToolModels);
  const save = useAppStore((state) => state.saveToolModels);
  const makePreview = useAppStore((state) => state.previewToolModels);
  const apply = useAppStore((state) => state.applyToolModels);
  const clear = useAppStore((state) => state.clearToolModelsPreview);
  const [draft, setDraft] = useState<ToolModelDraft | null>(null);
  const [revision, setRevision] = useState(0);
  const [step, setStep] = useState<'choose' | 'review'>('choose');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<MessageLine | null>(null);

  useEffect(() => {
    clear();
    void load(harness);
    return clear;
  }, [clear, harness, load]);
  // Only a reload or a save replaces the draft. Stepping back from a preview keeps
  // the edits that produced it.
  useEffect(() => {
    if (stored) {
      setDraft(stored.state.draft);
      setRevision(stored.state.revision);
    }
  }, [stored]);

  const sources: Source[] = [
    ...(favorites ?? []).flatMap((favorite) =>
      favoriteToolModelConnections(favorite, harness).map((connection) => {
        const provider = providers?.find((entry) => entry.id === connection.providerId);
        const endpoint = provider?.endpoints.find((entry) => entry.key === connection.endpointKey);
        return {
          key: `favorite:${favorite.id}:${connection.id}`,
          // The account and endpoint tell apart two templates that name a model alike.
          label: `${favorite.name} · ${connection.label} / ${connection.requestModelId}`,
          detail: [provider?.name, endpoint ? hostOf(endpoint.baseUrl) : undefined]
            .filter(Boolean)
            .join(' · '),
          item: {
            source: {
              kind: 'favorite' as const,
              favoriteId: favorite.id,
              connectionId: connection.id,
            },
            factOverrides: {},
            preferenceOverrides: {},
          },
        };
      }),
    ),
    ...profiles
      .filter((profile) => !profile.toolModelId && !profile.modelFavorite?.collectionOverrides)
      .map((profile) => ({
        key: `profile:${profile.name}`,
        label: `${t('toolModels.profileSource')} · ${profile.name} / ${profile.model}`,
        detail: hostOf(profile.baseUrl),
        item: {
          source: { kind: 'profile' as const, name: profile.name },
          factOverrides: {},
          preferenceOverrides: {},
        },
      })),
  ];
  // A draft item whose template, connection or profile has since disappeared has no
  // source row to uncheck. It stays listed under its own id so the rest of the draft can
  // be kept and applied; unchecking it is how the user lets it go.
  const listed = new Set(sources.map((source) => source.key));
  const stale: Source[] = (draft?.items ?? []).flatMap((item): Source[] => {
    const known = item.source.kind === 'profile' ? profilesLoaded : favorites !== null;
    if (!known || listed.has(sourceKey(item))) {
      return [];
    }
    return [
      {
        key: sourceKey(item),
        label:
          item.source.kind === 'profile'
            ? `${t('toolModels.profileSource')} · ${item.source.name}`
            : toolModelLabel(item, favorites, t('toolModels.missing')),
        detail: t('toolModels.staleItem'),
        item: {
          source: item.source,
          factOverrides: item.factOverrides,
          preferenceOverrides: item.preferenceOverrides,
        },
      },
    ];
  });
  const applied = new Set(stored?.state.applied.map((entry) => entry.id));
  const request = draft && { expectedRevision: revision, draft };
  const defaultValid = draft
    ? draft.items.length === 0
      ? draft.defaultItemId === null
      : draft.items.some((item) => item.id === draft.defaultItemId)
    : false;
  const edit = (change: (current: ToolModelDraft) => ToolModelDraft) => {
    setStep('choose');
    clear();
    setError(null);
    setDraft((current) => (current ? change(current) : current));
  };
  const toggle = (source: Source, checked: boolean) =>
    edit((current) => {
      const removed = current.items.find((item) => sourceKey(item) === source.key);
      if (!checked) {
        return {
          items: current.items.filter((item) => item !== removed),
          defaultItemId: removed?.id === current.defaultItemId ? null : current.defaultItemId,
        };
      }
      // A model already in the draft keeps the per-tool settings it was given there.
      if (removed) {
        return current;
      }
      const item: ToolModelItem = { id: crypto.randomUUID(), ...source.item };
      return {
        items: [...current.items, item],
        defaultItemId: current.defaultItemId ?? item.id,
      };
    });
  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (cause) {
      setError(errorLine(cause));
    } finally {
      setBusy(false);
    }
  };
  const state = stored?.state;

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent
        className="flex max-h-[90dvh] w-full max-w-3xl flex-col gap-0 overflow-hidden p-0"
        style={{ height: 'min(760px,90dvh)' }}
      >
        <DialogHeader className="shrink-0 border-b p-6 pr-12">
          <DialogTitle>{t('toolModels.title')}</DialogTitle>
          <DialogDescription>{t('toolModels.hint')}</DialogDescription>
        </DialogHeader>
        <fieldset
          disabled={busy}
          className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-6"
        >
          {step === 'review' && preview ? (
            <ModelsPreview preview={preview} />
          ) : !draft ? (
            <p role="status" className="text-sm text-muted-foreground">
              {loadError ? lineText(t, loadError) : t('toolModels.loading')}
            </p>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <Badge variant="secondary">
                  {t('toolModels.appliedCount', { count: state?.applied.length ?? 0 })}
                </Badge>
                {state?.nativeStatus ? (
                  <span className="text-muted-foreground">
                    {t(`toolModels.nativeStatus.${state.nativeStatus}`)}
                  </span>
                ) : null}
                {state?.currentDefault ? (
                  <p className="w-full text-xs text-muted-foreground">
                    {currentDefaultText(t, state.currentDefault)}
                  </p>
                ) : null}
              </div>
              <div className="space-y-2">
                {[...sources, ...stale].map((source) => {
                  const item = draft.items.find((entry) => sourceKey(entry) === source.key);
                  return (
                    <div
                      key={source.key}
                      className="flex items-center justify-between gap-3 rounded-md border px-3 py-2"
                    >
                      <label className="flex min-w-0 items-center gap-3 text-sm">
                        <Checkbox
                          checked={Boolean(item)}
                          onCheckedChange={(checked) => toggle(source, checked === true)}
                          aria-label={source.label}
                        />
                        <span className="min-w-0">
                          <span className="block break-all">{source.label}</span>
                          {source.detail ? (
                            <span className="block break-all text-xs text-muted-foreground">
                              {source.detail}
                            </span>
                          ) : null}
                        </span>
                      </label>
                      {item && applied.has(item.id) ? (
                        <Badge variant="outline">{t('toolModels.registered')}</Badge>
                      ) : null}
                    </div>
                  );
                })}
                {!sources.length ? (
                  <p className="text-sm text-muted-foreground">{t('toolModels.noTemplates')}</p>
                ) : null}
              </div>
              <FavoriteSelect
                id="tool-models-default"
                label={t('toolModels.default')}
                value={draft.defaultItemId ?? ''}
                placeholder={t('toolModels.keepDefault')}
                options={draft.items.map((item) => ({
                  value: item.id,
                  label: toolModelLabel(item, favorites, t('toolModels.missing')),
                }))}
                onChange={(value) =>
                  edit((current) => ({ ...current, defaultItemId: value || null }))
                }
                error={defaultValid ? undefined : t('toolModels.defaultRequired')}
              />
              <Button
                variant="outline"
                size="sm"
                disabled={!draft.items.length}
                onClick={() => edit(() => ({ items: [], defaultItemId: null }))}
              >
                <Trash2 />
                {t('toolModels.clear')}
              </Button>
              <p className="text-xs text-muted-foreground">{t(`toolModels.scope.${harness}`)}</p>
            </>
          )}
          {error ? <Alert>{lineText(t, error)}</Alert> : null}
          {step === 'choose' && loadError && !draft ? (
            <Button variant="outline" size="sm" onClick={() => void load(harness)}>
              {t('toolModels.retry')}
            </Button>
          ) : null}
          <p role="status" className="min-h-5 text-sm">
            {busy ? t(step === 'choose' ? 'toolModels.previewing' : 'toolModels.applying') : ''}
          </p>
        </fieldset>
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t bg-card px-6 py-4">
          {step === 'review' ? (
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => {
                clear();
                setError(null);
                setStep('choose');
              }}
            >
              <ArrowLeft />
              {t('favorites.backToSelection')}
            </Button>
          ) : (
            <Button
              variant="outline"
              disabled={busy || !request || !defaultValid}
              onClick={() =>
                void run(async () => {
                  if (request) {
                    await save(harness, request);
                  }
                })
              }
            >
              {t('toolModels.save')}
            </Button>
          )}
          <div className="flex items-center gap-2">
            <Button variant="ghost" disabled={busy} onClick={onClose}>
              {t('common.cancel')}
            </Button>
            {step === 'choose' ? (
              <Button
                disabled={busy || loading || !request || !defaultValid}
                onClick={() =>
                  void run(async () => {
                    if (request) {
                      await makePreview(harness, request);
                      setStep('review');
                    }
                  })
                }
              >
                {busy ? <Loader2 className="animate-spin" /> : null}
                {t('toolModels.preview')}
              </Button>
            ) : (
              <Button
                disabled={busy || !preview}
                onClick={() =>
                  void run(async () => {
                    if (preview) {
                      await apply(harness, preview.id);
                      onClose();
                    }
                  })
                }
              >
                {busy ? <Loader2 className="animate-spin" /> : null}
                <Check />
                {t('toolModels.apply')}
              </Button>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** The startup model the tool itself points at, which may sit outside this collection. */
function currentDefaultText(
  t: ReturnType<typeof useTranslation>['t'],
  current: ToolModelCurrentDefault,
): string {
  switch (current.kind) {
    case 'collection':
      return t('toolModels.currentDefault.collection', { model: current.modelId });
    case 'external':
      return t('toolModels.currentDefault.external', {
        provider: current.providerId,
        model: current.modelId,
      });
    case 'none':
      return t('toolModels.currentDefault.none');
    default:
      return '';
  }
}

function sourceKey(item: ToolModelItem): string {
  return item.source.kind === 'favorite'
    ? `favorite:${item.source.favoriteId}:${item.source.connectionId}`
    : `profile:${item.source.name}`;
}

function hostOf(url: string | undefined): string | undefined {
  try {
    return url ? new URL(url).host : undefined;
  } catch {
    return undefined;
  }
}
