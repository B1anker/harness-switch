import {
  ERROR_CODES,
  type FavoriteInput,
  type FavoritePlanItem,
  type FavoritePlanRequest,
  type OverwriteAffected,
  type OverwriteRemap,
  overwriteReferenceKey,
  pickProtocolForHarness,
} from '@seaveyon/harness-switch-shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from '@/lib/api';
import { useTranslation } from '@/lib/i18n';
import { errorLine, lineText } from '@/lib/messages';
import { useAppStore } from '@/stores/app-store';
import type { FavoriteListItem } from '@/stores/slices/model-favorites';
import type { PendingRef } from '../update-items';

export type OverwriteMode = { kind: 'conflict'; draft: FavoriteInput } | { kind: 'resume' };

/** One apply attempt's outcome, keyed per configuration (not per harness). */
export type OverwriteResult = {
  harness: FavoritePlanItem['harness'];
  profile: string;
  status: 'applied' | 'unchanged' | 'failed' | 'skipped';
  code?: string;
};

const rowKey = (harness: string, profile: string) => `${harness}/${profile}`;
const needsRetry = (result: OverwriteResult) =>
  result.status === 'failed' || result.status === 'skipped';

const STALE_CODES: ReadonlyArray<string> = [
  ERROR_CODES.favoritePlanStale,
  ERROR_CODES.favoritePlanExpired,
  ERROR_CODES.favoriteRevisionConflict,
];
const isStale = (cause: unknown) =>
  cause instanceof ApiError && STALE_CODES.includes(cause.code ?? '');

/** A user decision (or the echo of a server-resolved one) for one affected row. */
function remapOf(
  row: OverwriteAffected,
  resolution?: OverwriteRemap['resolution'],
): OverwriteRemap {
  const reference = row.profile === undefined ? { itemId: row.itemId } : { profile: row.profile };
  return {
    harness: row.harness,
    ...reference,
    fromConnectionId: row.from.connectionId,
    resolution: resolution ?? (row.resolution === 'auto' ? 'auto' : 'chosen'),
    connectionId: row.connectionId!,
    overwriteDiverged: false,
    ignorePreference: false,
  };
}

/**
 * Drives the overwrite dialog: the read-only preview against the server approval
 * record, the confirm chain (PATCH, then plan+apply per previewed item), and the resume
 * loop for pending configurations. Both previews are read-only.
 */
export function useOverwriteFlow({
  favorite,
  mode,
  pending,
  onClose,
  onDone,
}: {
  favorite: FavoriteListItem;
  mode: OverwriteMode;
  /** Resume mode only: the configurations still waiting for the template's fields. */
  pending?: PendingRef[];
  onClose(): void;
  /** Every affected configuration is saved and updated; the editor can close. */
  onDone(): void;
}) {
  const { t } = useTranslation();
  const preview = useAppStore((state) =>
    state.overwritePreview?.resolvedFavorite.id === favorite.id ? state.overwritePreview : null,
  );
  const planOverwrite = useAppStore((state) => state.planOverwrite);
  const clearOverwrite = useAppStore((state) => state.clearOverwritePreview);
  const saveFavorite = useAppStore((state) => state.saveFavorite);
  const planFavorite = useAppStore((state) => state.planFavorite);
  const applyFavorite = useAppStore((state) => state.applyFavorite);
  const [decisions, setDecisions] = useState<Map<string, OverwriteRemap>>(new Map());
  const [phase, setPhase] = useState<'preview' | 'confirming' | 'results'>('preview');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [stale, setStale] = useState(false);
  const [results, setResults] = useState<OverwriteResult[]>([]);
  const [resumeItems, setResumeItems] = useState<FavoritePlanItem[]>([]);
  const [remaining, setRemaining] = useState<FavoritePlanRequest['items'] | null>(null);
  const [attempt, setAttempt] = useState(0);
  // The template revision moves the moment the confirm's PATCH lands; the editor's
  // `favorite` prop still holds the pre-save object.
  const [savedRevision, setSavedRevision] = useState<number | null>(null);
  const run = useRef(0);
  const currentRevision = savedRevision ?? favorite.revision;
  const resuming = mode.kind === 'resume' || remaining !== null;
  const affected = [
    ...new Map(preview?.affected.map((row) => [overwriteReferenceKey(row), row])).values(),
  ];
  const items = resuming
    ? resumeItems
    : [
        ...new Map(
          preview?.items.map((item) => [rowKey(item.harness, item.profile), item]),
        ).values(),
      ];

  useEffect(() => clearOverwrite, [clearOverwrite]);

  const refresh = () => {
    if (phase === 'results') {
      const unfinished = new Set(
        results.filter(needsRetry).map((result) => rowKey(result.harness, result.profile)),
      );
      setRemaining(
        items.filter((item) => unfinished.has(rowKey(item.harness, item.profile))).map(selectionOf),
      );
      setResumeItems([]);
      setPhase('preview');
    }
    setStale(false);
    setError('');
    setAttempt((value) => value + 1);
  };

  // The conflict preview replays whenever a decision or a consent flag changes; the
  // echo is rebuilt from the latest preview's affected rows so server-resolved auto
  // mappings travel with the confirm.
  useEffect(() => {
    if (mode.kind !== 'conflict' || resuming) {
      return;
    }
    const ticket = ++run.current;
    setBusy(true);
    setError('');
    const remaps = preview
      ? affected.flatMap((row) => {
          const decision = decisions.get(overwriteReferenceKey(row));
          return decision ? [decision] : row.connectionId ? [remapOf(row)] : [];
        })
      : [...decisions.values()];
    planOverwrite(favorite.id, {
      expectedRevision: favorite.revision,
      draft: mode.draft,
      remaps,
    })
      .catch((cause) => {
        if (run.current === ticket) {
          setError(lineText(t, errorLine(cause)));
          setStale(isStale(cause));
        }
      })
      .finally(() => {
        if (run.current === ticket) {
          setBusy(false);
        }
      });
    // Re-runs are driven by decisions and attempt on purpose; reading `preview` for the
    // echo build must not retrigger the request that produced it. A newer effect run
    // takes a fresh ticket, which alone invalidates this one's late callbacks.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode.kind, resuming, favorite.id, favorite.revision, decisions, attempt]);

  // Resume: freshly preview every pending configuration, then wait for one confirm.
  useEffect(() => {
    if (!resuming) {
      return;
    }
    let cancelled = false;
    setBusy(true);
    setError('');
    setStale(false);
    setResumeItems([]);
    const load = async () => {
      const previewed: FavoritePlanItem[] = [];
      try {
        for (const selection of remaining ?? pending?.map(resumeSelection) ?? []) {
          await planFavorite({
            favoriteId: favorite.id,
            expectedRevision: currentRevision,
            items: [selection],
          });
          if (cancelled) {
            return;
          }
          const item = useAppStore.getState().favoritePlan?.items[0];
          if (item?.harness === selection.harness && item.profile === selection.profile) {
            previewed.push(item);
          }
        }
        setResumeItems(previewed);
      } catch (cause) {
        if (!cancelled) {
          setError(lineText(t, errorLine(cause)));
          setStale(isStale(cause));
        }
      } finally {
        if (!cancelled) {
          setBusy(false);
        }
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
    // Language changes do not invalidate the preview.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resuming, favorite.id, currentRevision, pending, remaining, attempt]);

  /** One row's candidate replacements from the frozen draft. */
  const candidates = useCallback(
    (row: OverwriteAffected) =>
      mode.kind === 'conflict'
        ? mode.draft.connections.filter(
            (connection) =>
              (connection.id === row.connectionId ||
                pickProtocolForHarness(connection, row.harness)) &&
              connection.id !== row.from.connectionId,
          )
        : [],
    [mode],
  );

  // The unique same-account compatible candidate may start selected; a cross-account
  // replacement is only ever an explicit choice.
  useEffect(() => {
    if (mode.kind !== 'conflict' || resuming || !preview) {
      return;
    }
    const additions = new Map<string, OverwriteRemap>();
    for (const row of affected) {
      const key = overwriteReferenceKey(row);
      if (row.connectionId || decisions.has(key)) {
        continue;
      }
      const sameAccount = candidates(row).filter(
        (connection) =>
          connection.providerId === row.from.providerId &&
          connection.endpointKey === row.from.endpointKey,
      );
      if (sameAccount.length === 1) {
        additions.set(key, remapOf({ ...row, connectionId: sameAccount[0]!.id }, 'chosen'));
      }
    }
    if (additions.size) {
      setDecisions((previous) => new Map([...previous, ...additions]));
    }
    // The affected rows derive from the preview.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preview, decisions, mode.kind, candidates, resuming]);

  const decide = (row: OverwriteAffected, connectionId: string) => {
    setBusy(true);
    setDecisions((previous) => {
      const next = new Map(previous);
      const key = overwriteReferenceKey(row);
      next.set(key, remapOf({ ...row, connectionId }, 'chosen'));
      return next;
    });
  };

  const consent = (
    row: OverwriteAffected,
    field: 'overwriteDiverged' | 'ignorePreference' | 'allowAuthOverwrite',
    value: boolean,
  ) => {
    setDecisions((previous) => {
      const next = new Map(previous);
      const key = overwriteReferenceKey(row);
      const prior = previous.get(key) ?? (row.connectionId ? remapOf(row) : undefined);
      if (!prior) {
        return previous;
      }
      next.set(key, {
        ...prior,
        [field]: field === 'allowAuthOverwrite' ? value || undefined : value,
      });
      return next;
    });
  };

  const canConfirm =
    phase === 'preview' &&
    !busy &&
    !stale &&
    !error &&
    (resuming
      ? items.length > 0 &&
        items.length === (remaining ?? pending)?.length &&
        items.every((item) => item.projection.blockers.length === 0)
      : !!preview &&
        preview.blockers.length === 0 &&
        affected.every((row) => row.connectionId) &&
        items.every((item) => !item.projection.blockers.length));

  /**
   * The confirm chain. Conflict mode saves the template with the echoed decisions
   * first; the per-configuration plan+apply pairs that follow apply exactly the
   * previewed items. Resume mode skips the save — the template is already current.
   */
  const confirm = async () => {
    if (!canConfirm) {
      return;
    }
    setBusy(true);
    setError('');
    setPhase('confirming');
    const collected: OverwriteResult[] = [];
    try {
      let revision = currentRevision;
      if (!resuming && mode.kind === 'conflict' && preview) {
        const saved = await saveFavorite(mode.draft, favorite, {
          connectionRemaps: affected.map((row) => {
            const decision = decisions.get(overwriteReferenceKey(row));
            return decision ?? remapOf(row);
          }),
          overwriteApprovalId: preview.id,
        });
        revision = saved.revision;
        setSavedRevision(revision);
        await useAppStore.getState().loadHarnesses();
      }
      let interrupted = false;
      for (const item of items) {
        if (interrupted) {
          collected.push({ harness: item.harness, profile: item.profile, status: 'skipped' });
          continue;
        }
        const outcome = await applyItem(item, revision);
        collected.push(outcome);
        if (needsRetry(outcome) && STALE_CODES.includes(outcome.code ?? '')) {
          interrupted = true;
          setStale(true);
        }
      }
      setResults(collected);
      setPhase('results');
      if (!collected.some(needsRetry)) {
        onDone();
      }
    } catch (cause) {
      // A refused save never wrote anything; the editor keeps the draft.
      setResults(collected);
      if (isStale(cause)) {
        setStale(true);
        setPhase('preview');
      } else {
        setError(lineText(t, errorLine(cause)));
        setPhase('preview');
      }
    } finally {
      setBusy(false);
    }
  };

  const applyItem = async (
    item: FavoritePlanItem,
    expectedRevision: number,
  ): Promise<OverwriteResult> => {
    const { harness, profile } = item;
    try {
      await planFavorite({
        favoriteId: favorite.id,
        expectedRevision,
        items: [selectionOf(item)],
      });
      // Sequential plans need fresh fingerprints, but a changed diff needs fresh consent.
      const next = useAppStore.getState().favoritePlan?.items[0];
      if (
        next?.harness !== harness ||
        next.profile !== profile ||
        next.projection.blockers.length > 0 ||
        JSON.stringify(next.diff) !== JSON.stringify(item.diff) ||
        JSON.stringify(next.nativeFiles) !== JSON.stringify(item.nativeFiles)
      ) {
        return { harness, profile, status: 'failed', code: ERROR_CODES.favoritePlanStale };
      }
      const operation = await applyFavorite(crypto.randomUUID());
      const applied = operation?.items.find(
        (entry) => entry.harness === harness && entry.profile === profile,
      );
      const status = applied?.status ?? 'failed';
      return {
        harness,
        profile,
        status: status === 'applied' || status === 'unchanged' ? status : 'failed',
        code: applied?.code,
      };
    } catch (cause) {
      return {
        harness,
        profile,
        status: 'failed',
        code: cause instanceof ApiError ? cause.code : ERROR_CODES.requestFailed,
      };
    }
  };

  const retry = async (result: OverwriteResult) => {
    const original = items.find(
      (entry) => entry.harness === result.harness && entry.profile === result.profile,
    );
    if (!original) {
      return;
    }
    setBusy(true);
    setError('');
    const outcome = await applyItem(original, currentRevision);
    const next = results.map((entry) =>
      entry.harness === result.harness && entry.profile === result.profile
        ? { ...entry, status: outcome.status, code: outcome.code }
        : entry,
    );
    setResults(next);
    if (needsRetry(outcome) && STALE_CODES.includes(outcome.code ?? '')) {
      setStale(true);
    }
    setBusy(false);
    if (!next.some(needsRetry)) {
      onDone();
    }
  };

  return {
    preview,
    affected,
    phase,
    busy,
    error,
    stale,
    results,
    resuming,
    items,
    decisions,
    candidates,
    decide,
    consent,
    confirm,
    retry,
    refresh,
    canConfirm,
    close: () => {
      clearOverwrite();
      onClose();
    },
  };
}

function selectionOf(item: FavoritePlanItem): FavoritePlanRequest['items'][number] {
  return {
    harness: item.harness,
    profile: item.profile,
    connectionId: item.connectionId,
    existing: true,
    mode: item.mode,
    overwriteDiverged: item.overwriteDiverged,
    ignorePreference: item.ignorePreference,
    ...(item.allowAuthOverwrite ? { allowAuthOverwrite: true } : {}),
  };
}

function resumeSelection(ref: PendingRef) {
  return {
    harness: ref.harness,
    connectionId: ref.connectionId,
    profile: ref.profile,
    existing: true,
    mode: ref.inUse ? ('activate' as const) : ('save' as const),
    overwriteDiverged: false,
    ignorePreference: false,
  };
}
