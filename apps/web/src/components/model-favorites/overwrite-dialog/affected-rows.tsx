import type { FavoriteInput, OverwriteRemap } from '@seaveyon/harness-switch-shared';
import { ERROR_CODES, type OverwriteAffected } from '@seaveyon/harness-switch-shared';
import { HarnessIcon } from '@/components/harness-icon';
import { FavoriteSelect } from '@/components/model-favorites/fields';
import { Alert } from '@/components/ui/alert';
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
}: {
  rows: OverwriteAffected[];
  draft: FavoriteInput;
  decisions: Map<string, OverwriteRemap>;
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
  return (
    <div className="space-y-2" role="table" aria-label={t('favorites.overwrite.affectedTitle')}>
      {rows.map((row) => {
        const key = `${row.harness}/${row.profile}`;
        const decision = decisions.get(key);
        const options = candidates(row);
        const sameAccount = options.filter(
          (connection) =>
            connection.providerId === row.from.providerId &&
            connection.endpointKey === row.from.endpointKey,
        );
        return (
          <div key={key} role="row" className="rounded-xl border bg-card p-3">
            <div className="flex flex-wrap items-center gap-2">
              <HarnessIcon id={row.harness} className="size-5" />
              <span className="min-w-0 flex-1 break-all text-sm font-medium">
                {t(`favorites.toolNames.${row.harness}`)} · {row.profile}
              </span>
              <Badge variant={row.inUse ? 'default' : 'secondary'}>
                {t(row.inUse ? 'favorites.overwrite.inUse' : 'favorites.overwrite.idle')}
              </Badge>
              {row.resolution === 'auto' ? (
                <Badge variant="outline">{t('favorites.overwrite.autoMapped')}</Badge>
              ) : null}
            </div>
            <p className="mt-1 truncate font-mono text-xs text-muted-foreground">
              {providerName(row.from.providerId)} · {row.from.requestModelId} →{' '}
              {row.connectionId ? labelOf(row.connectionId) : t('favorites.overwrite.noCandidate')}
            </p>
            {row.collectionManaged ? (
              <Alert variant="warning" className="mt-2">
                {t('favorites.overwrite.collectionHint')}
              </Alert>
            ) : null}
            {!row.collectionManaged && !row.connectionId ? (
              <div className="mt-2 space-y-2">
                {options.length ? (
                  <FavoriteSelect
                    id={`overwrite-target-${key}`}
                    label={t('favorites.overwrite.pickPrompt')}
                    value={decision?.connectionId ?? ''}
                    options={[
                      ...sameAccount.map((connection) => ({
                        value: connection.id,
                        label: `${connection.label} · ${connection.protocol} · ${connection.requestModelId}`,
                      })),
                      ...options
                        .filter((connection) => !sameAccount.includes(connection))
                        .map((connection) => ({
                          value: connection.id,
                          label: `${providerName(connection.providerId)} · ${connection.protocol} · ${connection.requestModelId}`,
                        })),
                    ]}
                    onChange={(value) => decide(row, value)}
                  />
                ) : (
                  <Alert variant="warning">
                    {t('favorites.overwrite.noCandidateHint', { profile: row.profile })}
                  </Alert>
                )}
                {sameAccount.length === 1 && !decision ? (
                  <p className="text-xs text-muted-foreground">
                    {t('favorites.overwrite.uniqueCandidate')}
                  </p>
                ) : null}
              </div>
            ) : null}
            <RowConsents row={row} decision={decision} consent={consent} />
          </div>
        );
      })}
    </div>
  );
}

function RowConsents({
  row,
  decision,
  consent,
}: {
  row: OverwriteAffected;
  decision: OverwriteRemap | undefined;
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
  const item = useAppStore((state) => state.overwritePreview)?.items.find(
    (entry) => entry.harness === row.harness && entry.profile === row.profile,
  );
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
