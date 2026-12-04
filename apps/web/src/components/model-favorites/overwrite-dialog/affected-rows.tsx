import {
  ERROR_CODES,
  type FavoriteInput,
  type FavoritePlanItem,
  type OverwriteAffected,
  type OverwriteRemap,
  overwriteReferenceKey,
} from '@seaveyon/harness-switch-shared';
import { HarnessIcon } from '@/components/harness-icon';
import { FavoritePreview } from '@/components/model-favorite-apply-dialog/preview';
import { FavoriteSelect } from '@/components/model-favorites/fields';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { useTranslation } from '@/lib/i18n';
import { useAppStore } from '@/stores/app-store';

/**
 * The affected-configuration table: what each linked profile loses, what replaces it,
 * and which consents a row still needs before the confirm may run.
 */
export function AffectedRows({
  rows,
  draft,
  decisions,
  candidates,
  decide,
  consent,
  items,
  busy,
}: {
  rows: OverwriteAffected[];
  draft: FavoriteInput;
  decisions: Map<string, OverwriteRemap>;
  items: FavoritePlanItem[];
  busy: boolean;
  candidates(row: OverwriteAffected): Array<{
    id: string;
    label: string;
    protocol: string;
    requestModelId: string;
    providerId: string;
    endpointKey: string;
  }>;
  decide(row: OverwriteAffected, connectionId: string): void;
  consent(
    row: OverwriteAffected,
    field: 'overwriteDiverged' | 'ignorePreference' | 'allowAuthOverwrite',
    value: boolean,
  ): void;
}) {
  const { t } = useTranslation();
  const providers = useAppStore((state) => state.providers);
  const providerName = (providerId: string) =>
    providers?.find((provider) => provider.id === providerId)?.name ?? providerId;
  const labelOf = (connectionId: string) => {
    const connection = draft.connections.find((entry) => entry.id === connectionId);
    return connection
      ? `${providerName(connection.providerId)} · ${connection.requestModelId}`
      : connectionId;
  };
  const groups = new Map<
    string,
    {
      harness: OverwriteAffected['harness'];
      collectionId?: string;
      title: string;
      rows: OverwriteAffected[];
    }
  >();
  for (const row of rows) {
    const key = row.collectionId
      ? `${row.harness}/collection/${row.collectionId}`
      : `${row.harness}/${overwriteReferenceKey(row)}`;
    const group = groups.get(key) ?? {
      harness: row.harness,
      collectionId: row.collectionId,
      title: row.collectionId ? draft.name : (row.profile ?? t('favorites.overwrite.draftItem')),
      rows: [],
    };
    group.rows.push(row);
    groups.set(key, group);
  }
  return (
    <div className="space-y-3" role="table" aria-label={t('favorites.overwrite.affectedTitle')}>
      {[...groups.entries()].map(([groupKey, group]) => {
        const harnessName = t(`favorites.toolNames.${group.harness}`);
        const title = `${harnessName} · ${group.title}`;
        const inUse = group.rows.some((row) => row.inUse);
        return (
          <section
            key={groupKey}
            role="rowgroup"
            aria-label={title}
            className="overflow-hidden rounded-xl border bg-card"
          >
            <div className="flex items-center gap-2 border-b bg-muted/20 px-3 py-2">
              <HarnessIcon id={group.harness} className="size-5" />
              <span className="min-w-0 flex-1 text-sm font-medium">{title}</span>
              <Badge variant={inUse ? 'default' : 'secondary'}>
                {t(inUse ? 'favorites.overwrite.inUse' : 'favorites.overwrite.idle')}
              </Badge>
              <Badge variant={group.collectionId ? 'outline' : 'secondary'}>
                {t(
                  group.collectionId
                    ? 'favorites.scheme.collectionProfile'
                    : 'favorites.overwrite.affectedCount',
                  { count: group.rows.length },
                )}
              </Badge>
            </div>
            <div className="divide-y">
              {group.rows.map((row) => {
                const key = overwriteReferenceKey(row);
                const decision = decisions.get(key);
                const options = candidates(row);
                const item = items.find(
                  (entry) => entry.harness === row.harness && entry.profile === row.profile,
                );
                return (
                  <div key={key} role="row" className="p-3">
                    <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
                      <div className="min-w-0 flex-1">
                        {!group.collectionId ? (
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="min-w-0 flex-1 break-all text-sm font-medium">
                              {row.profile ?? t('favorites.overwrite.draftItem')}
                            </span>
                            {row.resolution === 'auto' ? (
                              <Badge variant="outline">{t('favorites.overwrite.autoMapped')}</Badge>
                            ) : null}
                          </div>
                        ) : null}
                        <p className="break-all font-mono text-xs text-muted-foreground">
                          {providerName(row.from.providerId)} · {row.from.requestModelId} →{' '}
                          {row.connectionId
                            ? labelOf(row.connectionId)
                            : t(
                                options.length
                                  ? 'favorites.overwrite.chooseCandidate'
                                  : 'favorites.overwrite.noCandidate',
                              )}
                        </p>
                      </div>
                      {options.length > 0 && (!row.connectionId || options.length > 1) ? (
                        <fieldset disabled={busy} className="lg:w-[min(24rem,45%)] lg:shrink-0">
                          <FavoriteSelect
                            id={`overwrite-target-${key}`}
                            label={t('favorites.overwrite.pickPrompt')}
                            value={decision?.connectionId ?? row.connectionId ?? ''}
                            options={options.map((connection) => ({
                              value: connection.id,
                              label: `${providerName(connection.providerId)} · ${connection.label} · ${connection.protocol} · ${connection.requestModelId}`,
                            }))}
                            onChange={(value) => decide(row, value)}
                          />
                        </fieldset>
                      ) : null}
                    </div>
                    <RowConsents row={row} decision={decision} consent={consent} item={item} />
                    {item ? <FavoritePreview item={item} embedded /> : null}
                  </div>
                );
              })}
            </div>
          </section>
        );
      })}
    </div>
  );
}

function RowConsents({
  row,
  decision,
  consent,
  item,
}: {
  row: OverwriteAffected;
  decision: OverwriteRemap | undefined;
  item: FavoritePlanItem | undefined;
  consent(
    row: OverwriteAffected,
    field: 'overwriteDiverged' | 'ignorePreference' | 'allowAuthOverwrite',
    value: boolean,
  ): void;
}) {
  const { t } = useTranslation();
  const flags: Array<'overwriteDiverged' | 'ignorePreference' | 'allowAuthOverwrite'> = [];
  // Which consents a row needs comes from its preview blockers; the dialog renders them
  // next to the row so a blocked confirm can be unblocked in place.
  const codes = new Set(item?.projection.blockers.map((blocker) => blocker.code) ?? []);
  if (codes.has(ERROR_CODES.favoriteProfileDiverged)) {
    flags.push('overwriteDiverged');
  }
  if (codes.has(ERROR_CODES.favoritePreferenceNotRepresented)) {
    flags.push('ignorePreference');
  }
  if (codes.has(ERROR_CODES.favoriteProjectionUnsupported)) {
    flags.push('allowAuthOverwrite');
  }
  if (!flags.length) {
    return null;
  }
  return (
    <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
      {flags.map((field) => (
        <label key={field} className="flex items-center gap-2 text-xs">
          <Checkbox
            id={`overwrite-${field}-${row.harness}-${row.profile}`}
            checked={
              field === 'allowAuthOverwrite'
                ? decision?.allowAuthOverwrite === true
                : decision?.[field] === true
            }
            onCheckedChange={(value) => consent(row, field, value === true)}
          />
          {t(`favorites.${field}`)}
        </label>
      ))}
    </div>
  );
}
