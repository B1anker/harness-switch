import { type HarnessId, isHarnessId } from '@seaveyon/harness-switch-shared';

const STORAGE_KEY = 'hs-harness';

/**
 * The dashboard's selected agent, kept beside the theme and language preferences so a
 * reload reopens the tool the user left off on. Values are stored and read back by
 * harness id — the stable identifier — and unknown values fall back to the default
 * rather than selecting a tool that no longer exists.
 */
export function readStoredHarness(): HarnessId | null {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return stored && isHarnessId(stored) ? stored : null;
  } catch {
    return null;
  }
}

export function storeHarness(id: HarnessId): void {
  try {
    localStorage.setItem(STORAGE_KEY, id);
  } catch {
    /* private mode */
  }
}
