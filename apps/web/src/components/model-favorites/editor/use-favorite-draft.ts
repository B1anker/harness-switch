import {
  type FavoriteConnection,
  type FavoriteInput,
  type ModelFacts,
  type ProviderPublic,
  syncConnectionProtocols,
} from '@seaveyon/harness-switch-shared';
import { useRef, useState } from 'react';
import { presetFactsForConnection, presetProtocolForUrl } from '@/lib/preset-connections';
import { useAppStore } from '@/stores/app-store';
import { type InferredFacts, NEW_TEMPLATE_FACTS, updateConnectionFacts } from '../draft-facts';
import { pruneFavoriteDraft, selectGroupModels } from './model-groups';

function emptyConnection(): FavoriteConnection {
  return {
    id: crypto.randomUUID(),
    label: '',
    providerId: '',
    endpointKey: '',
    ...syncConnectionProtocols(['openai-responses']),
    requestModelId: '',
    factOverrides: {},
    preferenceOverrides: {},
  };
}

export function useFavoriteDraft(
  initialDraft?: FavoriteInput,
  modelHints?: Record<string, string[]>,
  hintFacts?: Record<string, ModelFacts>,
) {
  const providerList = useAppStore((state) => state.providers);
  const providers = providerList ?? [];
  const [draft, setDraft] = useState<FavoriteInput>(() => {
    const source = initialDraft ?? {
      name: '',
      notes: '',
      defaults: {},
      preferences: {},
      connections: [],
    };
    return pruneFavoriteDraft({
      ...source,
      defaultConnectionId:
        source.defaultConnectionId ??
        source.connections.find((connection) => connection.requestModelId)?.id,
      defaults: {
        ...source.defaults,
        contextWindow: source.defaults.contextWindow ?? NEW_TEMPLATE_FACTS.contextWindow,
        maxOutputTokens: source.defaults.maxOutputTokens ?? NEW_TEMPLATE_FACTS.maxOutputTokens,
        reasoningSupported:
          source.defaults.reasoningSupported ?? NEW_TEMPLATE_FACTS.reasoningSupported,
      },
    });
  });
  const baseline = useRef(JSON.stringify(draft));
  const inferred = useRef<InferredFacts>({});
  /**
   * Which channel asked for a new provider: a connection id, null for "append a new
   * channel", undefined for "the creator is closed".
   */
  const [creatorTarget, setCreatorTarget] = useState<string | null | undefined>(undefined);
  const openProviderCreator = (target: string | null) => setCreatorTarget(target);
  /**
   * Binds the entry the creator just saved to the channel that asked for it, so nobody has
   * to reopen a dropdown and look for what they just made. Every channel of a model group
   * moves together, as it does when the provider is picked by hand.
   */
  const bindCreatedProvider = (provider: ProviderPublic, endpointKey: string) => {
    const endpoint = provider.endpoints.find((entry) => entry.key === endpointKey);
    const protocol = endpoint ? presetProtocolForUrl(endpoint.baseUrl) : undefined;
    const patch = {
      providerId: provider.id,
      endpointKey,
      ...(protocol ? syncConnectionProtocols([protocol]) : {}),
    };
    setDraft((current) => {
      if (creatorTarget === null) {
        return {
          ...current,
          connections: [...current.connections, { ...emptyConnection(), ...patch }],
        };
      }
      const target = current.connections.find((entry) => entry.id === creatorTarget);
      let next = current;
      for (const entry of current.connections.filter(
        (candidate) => (candidate.groupId ?? candidate.id) === (target?.groupId ?? target?.id),
      )) {
        const result = updateConnectionFacts(next, entry.id, patch, inferred.current);
        inferred.current = result.inferred;
        next = result.draft;
      }
      return next;
    });
    setCreatorTarget(undefined);
  };
  const addConnection = () =>
    setDraft((current) => ({
      ...current,
      connections: [...current.connections, emptyConnection()],
    }));
  const update = (id: string, patch: Partial<FavoriteConnection>) =>
    setDraft((current) => {
      const connection = current.connections.find((item) => item.id === id);
      const updated = { ...connection, ...patch };
      const model = updated.requestModelId ?? '';
      const candidates = modelHints?.[`${updated.providerId}/${updated.endpointKey}`];
      const hint =
        (!modelHints || candidates?.includes(model) ? hintFacts?.[model] : undefined) ??
        (updated.providerId && updated.endpointKey
          ? presetFactsForConnection(providers, updated.providerId, updated.endpointKey, model)
          : undefined);
      const result = updateConnectionFacts(current, id, patch, inferred.current, hint);
      inferred.current = result.inferred;
      return result.draft;
    });
  const selectModels = (group: FavoriteConnection[], models: string[]) =>
    setDraft((current) => {
      let next = selectGroupModels(current, group, models);
      for (const connection of next.connections) {
        if (
          !connection.requestModelId ||
          current.connections.some(
            (entry) =>
              entry.id === connection.id && entry.requestModelId === connection.requestModelId,
          )
        ) {
          continue;
        }
        const candidates = modelHints?.[`${connection.providerId}/${connection.endpointKey}`];
        const hint =
          (!modelHints || candidates?.includes(connection.requestModelId)
            ? hintFacts?.[connection.requestModelId]
            : undefined) ??
          presetFactsForConnection(
            providers,
            connection.providerId,
            connection.endpointKey,
            connection.requestModelId,
          );
        const before = {
          ...next,
          connections: next.connections.map((entry) =>
            entry.id === connection.id ? { ...entry, requestModelId: '' } : entry,
          ),
        };
        const result = updateConnectionFacts(
          before,
          connection.id,
          { requestModelId: connection.requestModelId },
          inferred.current,
          hint,
        );
        next = result.draft;
        inferred.current = result.inferred;
      }
      return next;
    });
  return {
    draft,
    setDraft,
    providers,
    creatorTarget,
    setCreatorTarget,
    openProviderCreator,
    bindCreatedProvider,
    addConnection,
    update,
    selectModels,
    inferredFacts: inferred.current,
    dirty: JSON.stringify(draft) !== baseline.current,
  };
}
