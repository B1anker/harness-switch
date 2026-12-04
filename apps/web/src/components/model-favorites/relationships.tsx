import type {
  FavoriteConnection,
  FavoritePlanRequest,
  HarnessSummary,
} from '@seaveyon/harness-switch-shared';
import { useState } from 'react';
import { ConfigurationFlow, flowEdge, flowNode } from '@/components/configuration-flow';
import { Alert } from '@/components/ui/alert';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { compatibleConnections, favoriteSelection } from '@/lib/favorite-selection';
import { useTranslation } from '@/lib/i18n';
import { useFavoriteTargets } from '@/lib/use-favorite-targets';
import { useAppStore } from '@/stores/app-store';
import type { FavoriteListItem } from '@/stores/slices/model-favorites';
import { accountClusterId, accountClusters, accountLabel } from './editor/model-groups';

export function FavoriteRelationships({
  favorite,
  onApply,
}: {
  favorite: FavoriteListItem;
  onApply(items: FavoritePlanRequest['items']): void;
}) {
  const { t } = useTranslation();
  const harnesses = useAppStore((state) => state.harnesses);
  const providers = useAppStore((state) => state.providers);
  const { targets, loading, error } = useFavoriteTargets(favorite);
  const [channel, setChannel] = useState(
    favorite.defaultConnectionId ?? favorite.connections[0]?.id,
  );
  const connection = favorite.connections.find((entry) => entry.id === channel);
  // Same account + same models under two protocols (cpa / cpa · codex) collapse to one
  // node; the tool's apply path picks the protocol it can speak.
  const clusters = accountClusters(favorite.connections);
  const selectedCluster =
    clusters.find((cluster) => cluster.some((entry) => entry.id === channel)) ?? [];
  const models = [
    ...new Map(
      selectedCluster
        .filter((entry) => entry.requestModelId)
        .map((entry) => [entry.requestModelId, entry] as const),
    ).entries(),
  ];
  const pickFromCluster = (cluster: FavoriteConnection[], modelId?: string) => {
    const wanted = modelId ?? connection?.requestModelId;
    const sameModel = wanted ? cluster.filter((entry) => entry.requestModelId === wanted) : cluster;
    return (sameModel.find((entry) => entry.id === channel) ??
      sameModel.find((entry) => entry.id === favorite.defaultConnectionId) ??
      sameModel.find((entry) => entry.protocol === connection?.protocol) ??
      sameModel[0] ??
      cluster[0])!.id;
  };
  const status = (harness: HarnessSummary) => {
    const refs = favorite.references.filter(
      (ref) =>
        ref.harness === harness.id &&
        harness.profiles.some(
          (profile) => profile.name === ref.name && profile.modelFavorite?.connectionId === channel,
        ),
    );
    if (refs.some((ref) => ref.connectionMissing || ref.sourceMissing)) {
      return 'workspace.linkMissing';
    }
    if (refs.some((ref) => ref.diverged)) {
      return 'favorites.diverged';
    }
    if (refs.some((ref) => ref.needsUpdate)) {
      return 'favorites.needsUpdate';
    }
    if (refs.some((ref) => !harness.active?.official && ref.name === harness.active?.name)) {
      return 'workspace.inUse';
    }
    return refs.length ? 'workspace.saved' : 'workspace.available';
  };
  const stepY = 76;
  const count = Math.max(clusters.length, harnesses.length, 1);
  const height = count * stepY + 24;
  const middle = (height - 66) / 2;
  const nodes = [
    ...clusters.map((cluster, index) => {
      const entry = cluster[0]!;
      const provider =
        providers?.find((item) => item.id === entry.providerId)?.name ??
        t('workspace.missingProvider');
      const title = accountLabel(cluster, provider);
      const protocols = [...new Set(cluster.map((item) => item.protocol))];
      const modelCount = new Set(cluster.map((item) => item.requestModelId).filter(Boolean)).size;
      const caption = [
        protocols.join(' · '),
        modelCount > 1 ? t('favorites.scheme.selectedCount', { count: modelCount }) : '',
      ]
        .filter(Boolean)
        .join(' · ');
      return flowNode(
        accountClusterId(cluster),
        24,
        middle - ((clusters.length - 1) * stepY) / 2 + index * stepY,
        {
          kind: 'source',
          label: caption,
          value: title,
          selected: cluster.some((item) => item.id === channel),
          action: () => setChannel(pickFromCluster(cluster)),
          actionLabel: title + ' · ' + caption,
        },
      );
    }),
    flowNode('model', 260, middle, {
      kind: 'model',
      label: t('favorites.modelPicker'),
      value: connection?.requestModelId ?? t('favorites.pending'),
    }),
    ...harnesses.map((harness, index) => {
      const usable = compatibleConnections(favorite, harness.id, targets);
      const compatible = usable.some((entry) => entry.id === channel);
      // A tool that cannot take the selected channel may still take the same model over
      // another protocol (Codex's Responses copy of an account, say); offer that instead
      // of a dead end, since the apply dialog would pick it anyway.
      const fallback =
        usable.find((entry) => entry.requestModelId === connection?.requestModelId) ?? usable[0];
      const label = t(
        loading
          ? 'favorites.loading'
          : compatible
            ? status(harness)
            : fallback
              ? 'favorites.otherChannelAvailable'
              : 'favorites.noCompatibleChannel',
      );
      return flowNode(
        harness.id,
        606,
        middle - ((harnesses.length - 1) * stepY) / 2 + index * stepY,
        {
          kind: 'tool',
          harnessId: harness.id,
          label,
          value: harness.label,
          disabled: loading || (!compatible && !fallback),
          actionLabel: harness.label + ' ' + label,
          action: () =>
            onApply([
              {
                ...favoriteSelection(favorite, harness, targets),
                connectionId: compatible ? channel! : fallback!.id,
              },
            ]),
        },
      );
    }),
  ];
  const edges = connection
    ? [
        flowEdge(accountClusterId(selectedCluster), 'model'),
        ...harnesses
          .filter((harness) =>
            compatibleConnections(favorite, harness.id, targets).some(
              (entry) => entry.id === channel,
            ),
          )
          .map((harness) => flowEdge('model', harness.id)),
      ]
    : [];
  return (
    <section className="space-y-3 border-t pt-4" aria-label={t('workspace.relationship')}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h3 className="text-base font-semibold">{t('workspace.relationship')}</h3>
          {connection ? (
            <span className="break-all font-mono text-xs text-muted-foreground">
              {connection.protocol} ·{' '}
              {
                providers
                  ?.find((entry) => entry.id === connection.providerId)
                  ?.endpoints.find((entry) => entry.key === connection.endpointKey)?.baseUrl
              }
            </span>
          ) : null}
        </div>
        {models.length > 1 ? (
          <div className="flex items-center gap-2">
            <label
              htmlFor="relationship-model"
              className="text-xs font-medium text-muted-foreground"
            >
              {t('favorites.modelPicker')}
            </label>
            <Select value={channel ?? ''} onValueChange={setChannel}>
              <SelectTrigger id="relationship-model" className="h-8 w-64 font-mono text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {models.map(([model]) => (
                  <SelectItem
                    key={model}
                    value={pickFromCluster(selectedCluster, model)}
                    className="font-mono text-xs"
                  >
                    {model}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : null}
      </div>
      {error ? <Alert>{error}</Alert> : null}
      <ConfigurationFlow nodes={nodes} edges={edges} height={height} />
      {!favorite.connections.length ? (
        <p className="text-sm text-muted-foreground">{t('favorites.pending')}</p>
      ) : null}
    </section>
  );
}
