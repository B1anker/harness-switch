import type { FavoriteConnection, FavoriteInput } from '@seaveyon/harness-switch-shared';
import { Plus } from 'lucide-react';
import type { Dispatch, SetStateAction } from 'react';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Textarea } from '@/components/ui/textarea';
import { useTranslation } from '@/lib/i18n';
import { ConnectionCard } from '../connection-card';
import { FavoriteSelect } from '../fields';
import { modelGroups, removeConnectionGroup } from './model-groups';

export function FavoriteConnections({
  draft,
  setDraft,
  providers,
  busy,
  fieldErrors,
  cardErrors,
  modelHints,
  createProvider,
  update,
  addConnection,
  onModelSettings,
  selectModels,
  advanced = true,
}: {
  draft: FavoriteInput;
  setDraft: Dispatch<SetStateAction<FavoriteInput>>;
  providers: { id: string; name: string }[];
  busy: boolean;
  fieldErrors: Record<string, string>;
  cardErrors: Record<string, string>;
  modelHints?: Record<string, string[]>;
  /**
   * Whether to show the controls a first template does not need: a second connection,
   * the default model, notes. The guided flow keeps them behind "advanced".
   */
  advanced?: boolean;
  /** Starts creating a provider for `id`, or for a new channel when null. */
  createProvider(id: string | null): void;
  update(id: string, patch: Partial<FavoriteConnection>): void;
  addConnection(): void;
  onModelSettings?(id: string): void;
  selectModels(group: FavoriteConnection[], models: string[]): void;
}) {
  const { t } = useTranslation();
  return (
    <>
      <div className="flex items-baseline gap-2">
        <h3 className="text-sm font-semibold">{t('favorites.connections')}</h3>
        <p className="min-w-0 truncate text-xs text-muted-foreground">
          {t('favorites.channelHint')}
        </p>
      </div>
      {modelGroups(draft.connections).map((group, index) => {
        const connection = group[0]!;
        return (
          <ConnectionCard
            key={connection.id}
            connection={connection}
            index={index}
            disabled={busy}
            models={group}
            onModelSettings={onModelSettings}
            onModelsChange={(models) => selectModels(group, models)}
            error={cardErrors[connection.id]}
            fieldErrors={fieldErrors}
            modelHints={modelHints?.[`${connection.providerId}/${connection.endpointKey}`]}
            onAddProvider={() => createProvider(connection.id)}
            onChange={(patch) => {
              for (const item of group) {
                update(item.id, patch);
              }
            }}
            onRemove={() => setDraft(removeConnectionGroup(draft, group))}
          />
        );
      })}
      {!draft.connections.length ? (
        <div className="space-y-3 rounded-xl border border-dashed px-4 py-8 text-center">
          <p className="text-muted-foreground text-sm">{t('favorites.connectionsEmpty')}</p>
          <div className="flex flex-wrap justify-center gap-2">
            <Button variant="outline" disabled={busy} onClick={addConnection}>
              {t('favorites.addConnection')}
            </Button>
            <Button variant="ghost" disabled={busy} onClick={() => createProvider(null)}>
              {t('favorites.addProvider')}
            </Button>
          </div>
        </div>
      ) : advanced ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="w-full border-dashed text-muted-foreground hover:border-primary/40 hover:text-foreground"
          disabled={busy || draft.connections.length >= 50}
          onClick={addConnection}
        >
          <Plus />
          {t('favorites.addConnection')}
        </Button>
      ) : null}
      {!advanced ? null : (
        <>
          <FavoriteSelect
            id="favorite-default-model"
            label={t('favorites.scheme.defaultModel')}
            value={draft.defaultConnectionId ?? ''}
            placeholder={t('favorites.scheme.chooseDefault')}
            hint={t('favorites.scheme.defaultHint')}
            options={draft.connections
              .filter((connection) => connection.requestModelId)
              .map((connection) => ({
                value: connection.id,
                label: `${connection.label || providers.find((provider) => provider.id === connection.providerId)?.name || ''} / ${connection.requestModelId}`,
              }))}
            onChange={(defaultConnectionId) => setDraft({ ...draft, defaultConnectionId })}
            error={
              draft.defaultConnectionId &&
              !draft.connections.some((connection) => connection.id === draft.defaultConnectionId)
                ? t('favorites.scheme.defaultRemoved')
                : undefined
            }
          />
          <FormField
            id="favorite-notes"
            label={t('favorites.notesOptional')}
            error={fieldErrors['favorite-notes']}
          >
            {(control) => (
              <Textarea
                {...control}
                className="min-h-16"
                maxLength={4096}
                value={draft.notes}
                onChange={(event) => setDraft({ ...draft, notes: event.target.value })}
              />
            )}
          </FormField>
        </>
      )}
    </>
  );
}
