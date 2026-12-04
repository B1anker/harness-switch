import { z } from 'zod';
import { ERROR_CODES } from './errors';
import {
  type FavoriteInput,
  favoriteConnectionFieldsSchema,
  favoriteToolModelConnections,
} from './model-favorites';

export const toolModelsHarnessSchema = z.enum(['kimi', 'dsh']);
export type ToolModelsHarness = z.infer<typeof toolModelsHarnessSchema>;
export const toolModelItemSchema = z.object({
  id: z.uuid(),
  source: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('profile'), name: z.string().min(1).max(120) }),
    z.object({
      kind: z.literal('favorite'),
      favoriteId: z.uuid(),
      connectionId: z.uuid(),
    }),
  ]),
  factOverrides: favoriteConnectionFieldsSchema.shape.factOverrides,
  preferenceOverrides: favoriteConnectionFieldsSchema.shape.preferenceOverrides,
});
export type ToolModelItem = z.infer<typeof toolModelItemSchema>;
export const toolModelDraftSchema = z
  .object({
    items: z.array(toolModelItemSchema).max(50),
    defaultItemId: z.uuid().nullable().default(null),
  })
  .superRefine((draft, context) => {
    if (
      new Set(draft.items.map((item) => item.id)).size !== draft.items.length ||
      new Set(draft.items.map((item) => JSON.stringify(item.source))).size !== draft.items.length
    ) {
      context.addIssue({ code: 'custom', message: ERROR_CODES.toolModelsConflict });
    }
    if (draft.defaultItemId && !draft.items.some((item) => item.id === draft.defaultItemId)) {
      context.addIssue({ code: 'custom', message: ERROR_CODES.toolModelsDefaultRequired });
    }
  });
export type ToolModelDraft = z.infer<typeof toolModelDraftSchema>;

/** Keep a Harness binding aligned with the template's current tool-adaptation selection. */
export function synchronizeToolModelDraft(
  draft: ToolModelDraft,
  favoriteId: string,
  resolved: FavoriteInput,
  harness: ToolModelsHarness,
  remaps: ReadonlyArray<{ itemId: string; connectionId: string }>,
  createId: (connectionId: string) => string = (connectionId) => connectionId,
): ToolModelDraft {
  const existing = draft.items.filter(
    (item) => item.source.kind === 'favorite' && item.source.favoriteId === favoriteId,
  );
  if (!existing.length) {
    return draft;
  }
  const scoped = new Map(remaps.map((entry) => [entry.itemId, entry.connectionId]));
  const used = new Set<string>();
  const synchronized = new Map<string, ToolModelItem>();
  const candidates = favoriteToolModelConnections(resolved, harness);
  const items = candidates.map((connection): ToolModelItem => {
    const current = existing.find((item) => {
      if (used.has(item.id) || item.source.kind !== 'favorite') {
        return false;
      }
      return item.source.connectionId === connection.id || scoped.get(item.id) === connection.id;
    });
    if (current) {
      used.add(current.id);
      const item = {
        ...current,
        source: { kind: 'favorite' as const, favoriteId, connectionId: connection.id },
      };
      synchronized.set(current.id, item);
      return item;
    }
    return {
      id: createId(connection.id),
      source: { kind: 'favorite', favoriteId, connectionId: connection.id },
      factOverrides: {},
      preferenceOverrides: {},
    };
  });
  // Retain every unchanged slot so unrelated template edits do not reorder or rewrite drafts.
  const nextItems = [
    ...draft.items.flatMap((item) => {
      if (item.source.kind !== 'favorite' || item.source.favoriteId !== favoriteId) {
        return [item];
      }
      const current = synchronized.get(item.id);
      return current ? [current] : [];
    }),
    ...items.filter((item) => !synchronized.has(item.id)),
  ];
  const currentDefault = nextItems.some((item) => item.id === draft.defaultItemId)
    ? draft.defaultItemId
    : undefined;
  const binding = resolved.toolBindings?.[harness];
  const preferred = [binding?.defaultModelId, resolved.defaultConnectionId, candidates[0]?.id];
  const defaultItemId =
    currentDefault ??
    preferred
      .map((connectionId) =>
        items.find(
          (item) => item.source.kind === 'favorite' && item.source.connectionId === connectionId,
        ),
      )
      .find(Boolean)?.id ??
    null;
  const next = { items: nextItems, defaultItemId };
  return JSON.stringify(next) === JSON.stringify(draft) ? draft : next;
}

export const toolModelsRequestSchema = z.object({
  expectedRevision: z.number().int().nonnegative(),
  draft: toolModelDraftSchema,
});
export type ToolModelsRequest = z.infer<typeof toolModelsRequestSchema>;
export const toolModelsApplySchema = z.object({ planId: z.uuid() });
export type ToolModelsState = {
  nativeStatus?: 'unknown' | 'in-sync' | 'drifted' | 'invalid';
  revision: number;
  draft: ToolModelDraft;
  applied: Array<{ id: string; profile: string }>;
};
export type ToolModelsPreview = {
  id: string;
  items: Array<{
    id: string;
    name: string;
    model: string;
    connection: string;
    warnings: Array<{ code: string; data?: Record<string, string> }>;
    notRepresented: string[];
  }>;
  removed: string[];
  defaultItemId: string | null;
  files: Array<{ key: string; changed: boolean; before: string; after: string }>;
};
