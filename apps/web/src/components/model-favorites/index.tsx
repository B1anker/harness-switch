import type {
  FavoriteInput,
  FavoritePlanRequest,
  ModelFacts,
  ProviderPreset,
  ProviderPublic,
} from '@seaveyon/harness-switch-shared';
import { remapFavoriteConnections, syncConnectionProtocols } from '@seaveyon/harness-switch-shared';
import { ArrowDownToLine, Box, Copy, Plus, Star } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { ModelFavoriteApplyDialog } from '@/components/model-favorite-apply-dialog';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { useTranslation } from '@/lib/i18n';
import { lineText } from '@/lib/messages';
import { cn } from '@/lib/utils';
import { useAppStore } from '@/stores/app-store';
import type { FavoriteListItem } from '@/stores/slices/model-favorites';
import { CaptureFavorite } from './capture';
import { FavoriteCreateDialog } from './create-dialog';
import { NEW_TEMPLATE_FACTS } from './draft-facts';
import { FavoriteEditor } from './editor';
import { FavoriteManagement } from './management';
import { FavoriteNextStep } from './next-step';
import { OverwriteDialog } from './overwrite-dialog';
import { FavoriteRelationships } from './relationships';
import { favoriteUpdateItems, type PendingRef } from './update-items';

type EditingState =
  | { kind: 'new' }
  | { kind: 'edit'; favorite: FavoriteListItem }
  | {
      kind: 'draft';
      draft: FavoriteInput;
      modelHints?: Record<string, string[]>;
      hintFacts?: Record<string, ModelFacts>;
      /** A preset start opens the editor in its guided form; a clone shows everything. */
      guided?: boolean;
    };

export function ModelFavorites({
  initialSelectedId = '',
  startCreating = false,
  startEditing = false,
}: {
  initialSelectedId?: string;
  /** Opens the create dialog on mount, for the tool page's "make a template" suggestion. */
  startCreating?: boolean;
  /** Opens the editor for `initialSelectedId` once favorites are loaded. */
  startEditing?: boolean;
}) {
  const { t } = useTranslation();
  const favorites = useAppStore((state) => state.favorites);
  const loading = useAppStore((state) => state.favoritesLoading);
  const loadError = useAppStore((state) => state.favoritesError);
  const load = useAppStore((state) => state.loadFavorites);
  const loadProviders = useAppStore((state) => state.loadProviders);
  const clear = useAppStore((state) => state.clearFavoritePlan);
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState(initialSelectedId);
  const [editing, setEditing] = useState<EditingState | null>(null);
  const [creating, setCreating] = useState(startCreating);
  const [applying, setApplying] = useState<FavoritePlanRequest['items'] | null>(null);
  /** The per-profile continue flow, for pending sets spanning one harness. */
  const [resuming, setResuming] = useState<{
    favorite: FavoriteListItem;
    pending: PendingRef[];
  } | null>(null);
  const [capturing, setCapturing] = useState(false);
  const startedEditing = useRef(false);
  useEffect(() => {
    void load();
    void loadProviders();
  }, [load, loadProviders]);
  useEffect(() => {
    if (!startEditing || !initialSelectedId || !favorites || startedEditing.current) {
      return;
    }
    const favorite = favorites.find((entry) => entry.id === initialSelectedId);
    if (favorite) {
      startedEditing.current = true;
      setEditing({ kind: 'edit', favorite });
    }
  }, [startEditing, initialSelectedId, favorites]);
  const startFromPreset = (
    preset: ProviderPreset,
    provider: ProviderPublic,
    endpointKey: string,
    protocol: FavoriteInput['connections'][number]['protocol'],
  ) => {
    setCreating(false);
    setEditing({
      kind: 'draft',
      guided: true,
      draft: {
        name: '',
        notes: '',
        defaults: { ...NEW_TEMPLATE_FACTS },
        preferences: {},
        connections: [
          {
            id: crypto.randomUUID(),
            label: '',
            providerId: provider.id,
            endpointKey,
            ...syncConnectionProtocols([protocol]),
            requestModelId: '',
            factOverrides: {},
            preferenceOverrides: {},
          },
        ],
      },
      modelHints: preset.modelCatalog?.length
        ? {
            [`${provider.id}/${endpointKey}`]: preset.modelCatalog.map(
              (model) => model.requestModelId,
            ),
          }
        : undefined,
      hintFacts: Object.fromEntries(
        (preset.modelCatalog ?? [])
          .filter((model) => model.facts)
          .map((model) => [model.requestModelId, model.facts!]),
      ),
    });
  };
  const cloneFavorite = (source: FavoriteListItem) =>
    setEditing({
      kind: 'draft',
      draft: remapFavoriteConnections(
        {
          name: t('favorites.clone.name', { name: source.name }),
          notes: source.notes,
          defaults: { ...source.defaults },
          preferences: { ...source.preferences },
          connections: structuredClone(source.connections),
          defaultConnectionId: source.defaultConnectionId,
          toolBindings: structuredClone(source.toolBindings),
        },
        () => crypto.randomUUID(),
      ),
    });
  const filtered =
    favorites?.filter((favorite) =>
      [
        favorite.name,
        ...favorite.connections.flatMap((connection) => [
          connection.label,
          connection.requestModelId,
        ]),
      ].some((text) => text.toLowerCase().includes(search.toLowerCase())),
    ) ?? [];
  const selected = filtered.find((entry) => entry.id === selectedId) ?? filtered[0];
  const selectedHasAction =
    !!selected &&
    (!selected.references.length || selected.references.some((ref) => ref.needsUpdate));
  const isEmpty = !favorites?.length && !loading && !loadError;
  return (
    <main className="workspace-page max-w-5xl space-y-5 !py-5 sm:!py-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-xl font-semibold tracking-tight sm:text-2xl">{t('favorites.title')}</h2>
        {!isEmpty ? (
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" onClick={() => setCapturing(true)}>
              <ArrowDownToLine />
              {t('favorites.capture')}
            </Button>
            <Button size="sm" onClick={() => setCreating(true)}>
              <Plus />
              {t('favorites.add')}
            </Button>
          </div>
        ) : null}
      </div>
      {loading ? <p role="status">{t('favorites.loading')}</p> : null}
      {loadError ? <Alert>{lineText(t, loadError)}</Alert> : null}
      {isEmpty ? (
        <section className="workspace-surface px-6 py-12 text-center sm:px-10">
          <span className="mx-auto flex size-11 items-center justify-center rounded-xl bg-primary/10 text-primary">
            <Star className="size-5" />
          </span>
          <h3 className="mt-4 text-lg font-semibold">{t('workspace.startTitle')}</h3>
          <p className="mx-auto mt-2 max-w-lg text-sm leading-relaxed text-muted-foreground">
            {t('favorites.onboarding.startHint')}
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5">
            <Button onClick={() => setCreating(true)}>
              <Plus />
              {t('favorites.add')}
            </Button>
            <Button variant="outline" onClick={() => setCapturing(true)}>
              <ArrowDownToLine />
              {t('favorites.capture')}
            </Button>
          </div>
        </section>
      ) : (
        <div className="grid items-start gap-5 xl:grid-cols-[16rem_minmax(0,1fr)]">
          <aside className="space-y-3">
            <FormField id="favorite-search" label={t('favorites.search')} labelClassName="sr-only">
              {(control) => (
                <Input
                  {...control}
                  value={search}
                  placeholder={t('favorites.search')}
                  onChange={(event) => setSearch(event.target.value)}
                />
              )}
            </FormField>
            <div className="space-y-1.5">
              {filtered.map((favorite) => {
                const isSelected = favorite.id === selected?.id;
                const hasPendingUpdate = favorite.references.some((ref) => ref.needsUpdate);
                return (
                  <button
                    key={favorite.id}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => setSelectedId(favorite.id)}
                    className={cn(
                      'flex w-full cursor-pointer items-start gap-3 rounded-xl border px-3.5 py-3 text-left transition-colors focus-visible:outline-2 focus-visible:outline-ring',
                      isSelected
                        ? 'border-primary/45 bg-primary/[0.06]'
                        : 'border-transparent hover:border-primary/20 hover:bg-card',
                    )}
                  >
                    <Box className="mt-0.5 size-4 shrink-0 text-primary" />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5">
                        <h3 className="truncate text-sm font-semibold">{favorite.name}</h3>
                        {hasPendingUpdate ? (
                          <span
                            className="size-2 shrink-0 rounded-full bg-amber-500"
                            aria-hidden="true"
                          />
                        ) : null}
                      </span>
                      <span className="mt-0.5 block truncate font-mono text-xs text-muted-foreground">
                        {favorite.connections[0]?.requestModelId ?? t('favorites.pending')}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
            {!filtered.length ? (
              <p className="text-sm text-muted-foreground">{t('workspace.noMatches')}</p>
            ) : null}
          </aside>
          {selected ? (
            <article className="workspace-surface min-w-0 space-y-5 p-5 sm:p-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0 space-y-1">
                  {!selectedHasAction ? (
                    <FavoriteNextStep
                      favorite={selected}
                      onConfigure={() => {
                        clear();
                        setApplying([]);
                      }}
                      onConnect={() => setEditing({ kind: 'edit', favorite: selected })}
                      onApply={(items) => {
                        clear();
                        setApplying(items);
                      }}
                      onResume={(pending) => {
                        clear();
                        setResuming({ favorite: selected, pending });
                      }}
                    />
                  ) : null}
                  {selected.notes ? (
                    <p className="text-xs text-muted-foreground">{selected.notes}</p>
                  ) : null}
                </div>
                <div className="ml-auto flex flex-wrap gap-2">
                  <Button variant="ghost" size="sm" onClick={() => cloneFavorite(selected)}>
                    <Copy />
                    {t('favorites.clone.action')}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setEditing({ kind: 'edit', favorite: selected })}
                  >
                    {t('favorites.edit')}
                  </Button>
                  <Button
                    size="sm"
                    disabled={!selected.connections.length}
                    onClick={() => {
                      clear();
                      setApplying([]);
                    }}
                  >
                    {t('favorites.configure')}
                  </Button>
                </div>
              </div>
              {selectedHasAction ? (
                <FavoriteNextStep
                  favorite={selected}
                  onConfigure={() => {
                    clear();
                    setApplying([]);
                  }}
                  onConnect={() => setEditing({ kind: 'edit', favorite: selected })}
                  onApply={(items) => {
                    clear();
                    setApplying(items);
                  }}
                  onResume={(pending) => {
                    clear();
                    setResuming({ favorite: selected, pending });
                  }}
                />
              ) : null}
              <FavoriteRelationships
                key={selected.id + '/' + selected.revision}
                favorite={selected}
                onApply={(items) => {
                  clear();
                  setApplying(items);
                }}
              />
              <FavoriteManagement
                key={selected.id}
                favorite={selected}
                onApply={(items) => {
                  clear();
                  setApplying(items);
                }}
              />
            </article>
          ) : null}
        </div>
      )}
      {creating ? (
        <FavoriteCreateDialog
          onClose={() => setCreating(false)}
          onCapture={() => {
            setCreating(false);
            setCapturing(true);
          }}
          onBlank={() => {
            setCreating(false);
            setEditing({ kind: 'new' });
          }}
          onPreset={startFromPreset}
        />
      ) : null}
      {editing ? (
        <FavoriteEditor
          favorite={editing.kind === 'edit' ? editing.favorite : undefined}
          initialDraft={editing.kind === 'draft' ? editing.draft : undefined}
          modelHints={editing.kind === 'draft' ? editing.modelHints : undefined}
          hintFacts={editing.kind === 'draft' ? editing.hintFacts : undefined}
          guided={editing.kind === 'draft' && editing.guided === true}
          onClose={() => setEditing(null)}
          onSaved={(saved, next) => {
            setSearch('');
            setSelectedId(saved.id);
            if (next === 'configure') {
              clear();
              setApplying([]);
            } else if (next === 'review') {
              const refreshed =
                useAppStore.getState().favorites?.find((entry) => entry.id === saved.id) ?? saved;
              const harnesses = useAppStore.getState().harnesses;
              const items = favoriteUpdateItems(refreshed as FavoriteListItem, harnesses);
              if (items.length) {
                clear();
                setApplying(items);
              }
            }
          }}
        />
      ) : null}
      {capturing ? (
        <CaptureFavorite
          onClose={() => setCapturing(false)}
          onCreate={() => {
            setCapturing(false);
            setCreating(true);
          }}
        />
      ) : null}
      {applying && selected ? (
        <ModelFavoriteApplyDialog
          favorite={selected}
          initialItems={applying}
          initialMode="activate"
          onClose={() => setApplying(null)}
          onEditConnections={() => {
            setApplying(null);
            setEditing({ kind: 'edit', favorite: selected });
          }}
        />
      ) : null}
      {resuming ? (
        <OverwriteDialog
          favorite={resuming.favorite}
          mode={{ kind: 'resume' }}
          pending={resuming.pending}
          onClose={() => setResuming(null)}
          onDone={() => setResuming(null)}
        />
      ) : null}
    </main>
  );
}
