import {
  ERROR_CODES,
  type TransferConflictPolicy,
  type TransferImportResponse,
  type TransferPreview,
} from '@seaveyon/harness-switch-shared';
import { useCallback, useState } from 'react';
import { ApiError } from '@/lib/api';
import { errorLine, type MessageLine } from '@/lib/messages';

/** The options the server folds into a preview, and that invalidate it when changed. */
export type TransferImportOptions = {
  conflictPolicy: TransferConflictPolicy;
  restoreActive: boolean;
  dropBrokenReferences: boolean;
};

const REPAIRABLE_TRANSFER_CODES: ReadonlySet<string> = new Set([
  ERROR_CODES.transferFavoriteMissing,
  ERROR_CODES.transferFavoriteConnectionMissing,
  ERROR_CODES.transferFavoriteBaselineProviderMissing,
  ERROR_CODES.transferFavoriteHarnessMismatch,
  ERROR_CODES.transferFavoriteProfileProviderMissing,
  ERROR_CODES.transferActiveProfileMissing,
]);

type UseTransferImportArgs = {
  fetchPreview: (options: TransferImportOptions) => Promise<TransferPreview>;
  runImport: (options: TransferImportOptions) => Promise<TransferImportResponse>;
  onImported: (result: TransferImportResponse) => void | Promise<void>;
};

/**
 * The inspect-then-import state machine shared by every source that speaks
 * `TransferPreview` — the encrypted file and the GitHub Gist.
 *
 * A preview is only valid for the options it was calculated with, so changing either
 * one marks it stale rather than silently importing under options the server never
 * saw. Callers supply the two requests; everything around them is identical.
 */
export function useTransferImport({ fetchPreview, runImport, onImported }: UseTransferImportArgs) {
  const [preview, setPreview] = useState<TransferPreview | null>(null);
  const [stale, setStale] = useState(false);
  const [conflictPolicy, setConflictPolicy] = useState<TransferConflictPolicy>('skip');
  const [restoreActive, setRestoreActive] = useState(true);
  const [dropBrokenReferences, setDropBrokenReferences] = useState(false);
  const [repairableError, setRepairableError] = useState(false);
  const [pending, setPending] = useState<'preview' | 'import' | null>(null);
  const [error, setError] = useState<MessageLine | null>(null);

  /** Drops a preview that no longer describes what would be imported. */
  const invalidate = useCallback(() => {
    setPreview(null);
    setStale(false);
    setDropBrokenReferences(false);
    setRepairableError(false);
  }, []);

  const reset = useCallback(() => {
    invalidate();
    setError(null);
    setPending(null);
  }, [invalidate]);

  const inspect = useCallback(
    async (overrides?: { dropBrokenReferences?: boolean }) => {
      const drop = overrides?.dropBrokenReferences ?? dropBrokenReferences;
      setDropBrokenReferences(drop);
      setPending('preview');
      setError(null);
      try {
        const result = await fetchPreview({
          conflictPolicy,
          restoreActive,
          dropBrokenReferences: drop,
        });
        setPreview(result);
        setStale(false);
        setRepairableError(false);
      } catch (caught) {
        setPreview(null);
        setError(errorLine(caught));
        setRepairableError(
          caught instanceof ApiError && REPAIRABLE_TRANSFER_CODES.has(caught.code ?? ''),
        );
      } finally {
        setPending(null);
      }
    },
    [fetchPreview, conflictPolicy, restoreActive, dropBrokenReferences],
  );

  const confirm = useCallback(async () => {
    if (!preview || stale) {
      return;
    }
    setPending('import');
    setError(null);
    try {
      const result = await runImport({
        conflictPolicy,
        restoreActive,
        dropBrokenReferences,
      });
      invalidate();
      await onImported(result);
    } catch (caught) {
      const repairable =
        caught instanceof ApiError && REPAIRABLE_TRANSFER_CODES.has(caught.code ?? '');
      setError(errorLine(caught));
      setRepairableError(repairable);
      if (repairable) {
        invalidate();
        setRepairableError(true);
      }
    } finally {
      setPending(null);
    }
  }, [
    preview,
    stale,
    dropBrokenReferences,
    runImport,
    conflictPolicy,
    restoreActive,
    invalidate,
    onImported,
  ]);

  // The server echoes the options it used; a mismatch means this preview predates an
  // edit the request has not been re-run with.
  const previewDrop =
    preview?.dropBrokenReferences === true || preview?.dropBrokenFavoriteLinks === true;
  const previewMatchesOptions =
    preview?.conflictPolicy === conflictPolicy &&
    preview?.restoreActive === restoreActive &&
    previewDrop === dropBrokenReferences;

  return {
    preview,
    conflictPolicy,
    restoreActive,
    pending,
    error,
    setError,
    /** True when only dropping broken references can let this backup import. */
    repairableError,
    /** True when the options moved on from the preview and it has to be re-checked. */
    stale: stale || (preview !== null && !previewMatchesOptions),
    canImport: preview !== null && previewMatchesOptions && !stale && pending === null,
    inspect,
    confirm,
    invalidate,
    reset,
    importDroppingBrokenReferences: useCallback(
      () => inspect({ dropBrokenReferences: true }),
      [inspect],
    ),
    changePolicy: useCallback((next: TransferConflictPolicy) => {
      setConflictPolicy(next);
      setStale(true);
    }, []),
    changeRestoreActive: useCallback((next: boolean) => {
      setRestoreActive(next);
      setStale(true);
    }, []),
  };
}
