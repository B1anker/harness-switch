import type {
  ScanHarnessResult,
  ScanImportResponse,
  ScanImportSelection,
  ScanPruneResponse,
  ScanResponse,
} from '@seaveyon/harness-switch-shared';
import { api, scanImportPath, scanPath, scanPrunePath } from '@/lib/api';
import type { MessageLine } from '@/lib/messages';
import { loadResource } from '../resource';
import type { Slice } from '../types';

export type ScanSlice = {
  /** Unmanaged configuration found on disk for the adopt/prune wizard; null until first scan. */
  scan: ScanHarnessResult[] | null;
  scanLoading: boolean;
  scanError: MessageLine | null;
  /** Reads unmanaged entries from the supported tools' native files; never writes anything. */
  loadScan: () => Promise<void>;
  importScan: (selections: ScanImportSelection[]) => Promise<ScanImportResponse>;
  pruneScan: (ids: string[]) => Promise<ScanPruneResponse>;
};

export const createScanSlice: Slice<ScanSlice> = (set, get) => ({
  scan: null,
  scanLoading: false,
  scanError: null,

  loadScan: async () => {
    await loadResource(set, 'scan', async () => {
      const data = await api<ScanResponse>(scanPath());
      return data.items;
    });
  },

  importScan: async (selections) => {
    const result = await api<ScanImportResponse>(scanImportPath(), {
      method: 'POST',
      body: JSON.stringify({ selections }),
    });
    await Promise.all([get().loadHarnesses(), get().loadProviders(), get().loadScan()]);
    return result;
  },

  pruneScan: async (ids) => {
    const result = await api<ScanPruneResponse>(scanPrunePath(), {
      method: 'POST',
      body: JSON.stringify({ ids }),
    });
    await Promise.all([get().loadHarnesses(), get().loadBackups(), get().loadScan()]);
    return result;
  },
});
