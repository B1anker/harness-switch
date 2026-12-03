import {
  ERROR_CODES,
  type FavoriteInput,
  type FavoritePlanItem,
  type OverwriteAffected,
  type OverwriteRemap,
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

/** A user decision (or the echo of a server-resolved one) for one affected row. */
function remapOf(row: OverwriteAffected, overrides?: Partial<OverwriteRemap>): OverwriteRemap {
  return {
    harness: row.harness,
    profile: row.profile,
    fromConnectionId: row.from.connectionId,
    resolution: row.resolution === 'auto' ? 'auto' : 'chosen',
    connectionId: row.connectionId!,
    overwriteDiverged: false,
    ignorePreference: false,
    ...overrides,
  };
}

/**
 * Drives the overwrite dialog: the read-only preview against the server approval
 * record, the confirm chain (PATCH, then plan+apply per previewed item), and the resume
 * loop for pending configurations. Nothing writes before the confirm; a stale preview
 * never writes at all.
 */
export function useOverwriteFlow({
  favorite,
  mode,
  pending = [],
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
  const preview = useAppStore((state) => state.overwritePreview);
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
  const [attempt, setAttempt] = useState(0);
  // The template revision moves the moment the confirm's PATCH lands; the editor's
  // `favorite` prop still holds the pre-save object.
  const [currentRevision, setCurrentRevision] = useState(favorite.revision);
  const run = useRef(0);

  useEffect(() => clearOverwrite, [clearOverwrite]);

  const STALE_CODES: ReadonlyArray<string> = [
    ERROR_CODES.favoritePlanStale,
    ERROR_CODES.favoritePlanExpired,
    ERROR_CODES.favoriteRevisionConflict,
  ];
  const isStale = (cause: unknown) =>
    cause instanceof ApiError && STALE_CODES.includes(cause.code ?? '');

  const refresh = () => {
    setStale(false);
    setError('');
    setAttempt((value) => value + 1);
  };

  // The conflict preview replays whenever a decision or a consent flag changes; the
  // echo is rebuilt from the latest preview's affected rows so server-resolved auto
  // mappings travel with the confirm.
  useEffect(() => {
    if (mode.kind !== 'conflict') {
      return;
    }
    const ticket = ++run.current;
    setBusy(true);
    setError('');
    const remaps = preview
      ? preview.affected.flatMap((row) => {
          const decision = decisions.get(rowKey(row.harness, row.profile));
          return [decision ?? remapOf(row)];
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
  }, [mode.kind, favorite.id, favorite.revision, decisions, attempt]);

  // Resume: freshly preview every pending configuration, then wait for one confirm.
  const loadResumePreview = useCallback(async () => {
    const ticket = ++run.current;
    setBusy(true);
    setError('');
    setStale(false);
    const items: FavoritePlanItem[] = [];
    try {
      for (const ref of pending) {
        await planFavorite({
          favoriteId: favorite.id,
          expectedRevision: favorite.revision,
          items: [resumeSelection(ref)],
        });
        const item = useAppStore
          .getState()
          .favoritePlan?.items.find((entry) => entry.profile === ref.profile);
        if (item) {
          items.push(item);
        }
        if (run.current !== ticket) {
          return;
        }
      }
      setResumeItems(items);
    } catch (cause) {
      if (run.current === ticket) {
        setError(lineText(t, errorLine(cause)));
        setStale(isStale(cause));
      }
    } finally {
      if (run.current === ticket) {
        setBusy(false);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [favorite.id, favorite.revision, pending]);

  useEffect(() => {
    if (mode.kind === 'resume') {
      void loadResumePreview();
    }
  }, [mode.kind, loadResumePreview]);

  /** One row's candidate replacements from the frozen draft. */
  const candidates = useCallback(
    (row: OverwriteAffected) =>
      mode.kind === 'conflict'
        ? mode.draft.connections.filter(
            (connection) =>
              pickProtocolForHarness(connection, row.harness) &&
              connection.id !== row.from.connectionId,
          )
        : [],
    [mode],
  );

  // The unique same-account compatible candidate may start selected; a cross-account
  // replacement is only ever an explicit choice.
  useEffect(() => {
    if (mode.kind !== 'conflict' || !preview) {
      return;
    }
    const additions = new Map<string, OverwriteRemap>();
    for (const row of preview.affected) {
      const key = rowKey(row.harness, row.profile);
      if (row.connectionId || decisions.has(key) || row.collectionManaged) {
        continue;
      }
      const sameAccount = candidates(row).filter(
        (connection) =>
          connection.providerId === row.from.providerId &&
          connection.endpointKey === row.from.endpointKey,
      );
      if (sameAccount.length === 1) {
        additions.set(
          key,
          remapOf({ ...row, connectionId: sameAccount[0]!.id }, { resolution: 'chosen' }),
        );
      }
    }
    if (additions.size) {
      setDecisions((previous) => new Map([...previous, ...additions]));
    }
  }, [preview, decisions, mode.kind, candidates]);

  const decide = (row: OverwriteAffected, connectionId: string) => {
    setDecisions((previous) => {
      const next = new Map(previous);
      const key = rowKey(row.harness, row.profile);
      const prior = previous.get(key);
      next.set(
        key,
        remapOf(
          { ...row, connectionId },
          {
            resolution: 'chosen',
            overwriteDiverged: prior?.overwriteDiverged,
            ignorePreference: prior?.ignorePreference,
            allowAuthOverwrite: prior?.allowAuthOverwrite,
          },
        ),
      );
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
      const key = rowKey(row.harness, row.profile);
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
    (mode.kind === 'resume'
      ? // Resume previews against the saved template; its freshness is what confirm re-plans re-bind.
        pending.length > 0 && resumeItems.length === pending.length
      : !!preview &&
        preview.blockers.length === 0 &&
        preview.affected.every((row) => row.connectionId));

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
      if (mode.kind === 'conflict' && preview && mode) {
        const saved = await saveFavorite(mode.draft, favorite, {
          connectionRemaps: preview.affected.map((row) => {
            const decision = decisions.get(rowKey(row.harness, row.profile));
            return decision ?? remapOf(row);
          }),
          overwriteApprovalId: preview.id,
        });
        revision = saved.revision;
        setCurrentRevision(revision);
      }
      const items = mode.kind === 'conflict' ? (preview?.items ?? []) : resumeItems;
      let interrupted = false;
      for (const item of items) {
        if (interrupted) {
          collected.push({ harness: item.harness, profile: item.profile, status: 'skipped' });
          continue;
        }
        const outcome = await applyItem(item, revision);
        collected.push(outcome);
        if (outcome.status === 'failed' && outcome.code === ERROR_CODES.favoritePlanStale) {
          interrupted = true;
          setStale(true);
        }
      }
      setResults(collected);
      setPhase('results');
      if (!collected.some((entry) => entry.status === 'failed' || entry.status === 'skipped')) {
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
        setPhase('results');
      }
    } finally {
      setBusy(false);
    }
  };

  const applyItem = async (
    item: FavoritePlanItem,
    expectedRevision: number,
  ): Promise<OverwriteResult> => {
    try {
      await planFavorite({
        favoriteId: favorite.id,
        expectedRevision,
        items: [
          {
            harness: item.harness,
            connectionId: item.connectionId,
            profile: item.profile,
            existing: true,
            mode: item.mode,
            overwriteDiverged: item.overwriteDiverged,
            ignorePreference: item.ignorePreference,
            ...(item.allowAuthOverwrite ? { allowAuthOverwrite: true } : {}),
          },
        ],
      });
      const operation = await applyFavorite(crypto.randomUUID());
      const applied = operation?.items.find((entry) => entry.harness === item.harness);
      const status = applied?.status ?? 'failed';
      return {
        harness: item.harness,
        profile: item.profile,
        status: status === 'applied' || status === 'unchanged' ? status : 'failed',
        code: applied?.code,
      };
    } catch (cause) {
      return {
        harness: item.harness,
        profile: item.profile,
        status: 'failed',
        code: cause instanceof ApiError ? cause.code : ERROR_CODES.requestFailed,
      };
    }
  };

  const retry = async (result: OverwriteResult) => {
    const original = [...(preview?.items ?? []), ...resumeItems].find(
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
    if (outcome.status === 'failed' && outcome.code === ERROR_CODES.favoritePlanStale) {
      setStale(true);
    }
    setBusy(false);
    if (!next.some((entry) => entry.status === 'failed' || entry.status === 'skipped')) {
      onDone();
    }
  };

  return {
    preview,
    phase,
    busy,
    error,
    stale,
    results,
    resumeItems,
    decisions,
    candidates,
    decide,
    consent,
    confirm,
    retry,
    refresh,
    loadResumePreview,
    canConfirm,
    close: () => {
      clearOverwrite();
      onClose();
    },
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
