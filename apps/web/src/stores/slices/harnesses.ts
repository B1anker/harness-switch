import type {
  ActivateResponse,
  CreateProfileRequest,
  ExtractProfileProviderRequest,
  ExtractProfileProviderResponse,
  HarnessesResponse,
  HarnessId,
  HarnessSummary,
  PreviewResponse,
  PreviewTarget,
  TargetFileInspection,
  TargetFilesResponse,
  UpdateProfileRequest,
} from '@seaveyon/harness-switch-shared';
import {
  ApiError,
  api,
  harnessesPath,
  harnessTargetsPath,
  officialActivatePath,
  officialPreviewPath,
  profileActivatePath,
  profileExtractProviderPath,
  profilePath,
  profilePreviewPath,
  profilesCollectionPath,
} from '@/lib/api';
import { errorLine, messageLine } from '@/lib/messages';
import type { Slice } from '../types';

export type HarnessSlice = {
  envFile: string;
  /** Present on Windows: the PowerShell env file written beside env.sh. */
  envPsFile: string;
  harnesses: HarnessSummary[];
  loadHarnesses: () => Promise<void>;
  createProfile: (harnessId: HarnessId, input: CreateProfileRequest) => Promise<void>;
  updateProfile: (harnessId: HarnessId, name: string, input: UpdateProfileRequest) => Promise<void>;
  deleteProfile: (harnessId: HarnessId, name: string) => Promise<void>;
  /**
   * Moves a saved profile's inline credential into a new provider entry and rebinds the
   * profile to it. The server does the whole move, so no key passes through the browser.
   */
  extractProfileProvider: (
    harnessId: HarnessId,
    name: string,
    input: ExtractProfileProviderRequest,
  ) => Promise<ExtractProfileProviderResponse>;
  activateProfile: (harnessId: HarnessId, name: string, itemId?: string) => Promise<void>;
  activateOfficial: (harnessId: HarnessId) => Promise<void>;
  previewProfile: (harnessId: HarnessId, name: string, itemId?: string) => Promise<PreviewTarget[]>;
  previewOfficial: (harnessId: HarnessId) => Promise<PreviewTarget[]>;
  inspectTargets: (harnessId: HarnessId) => Promise<TargetFileInspection[]>;
};

export const createHarnessSlice: Slice<HarnessSlice> = (set, get) => {
  /** A switch reports through the toast and always leaves the harness list refreshed. */
  async function activate(path: string): Promise<void> {
    const result = await api<ActivateResponse>(path, { method: 'POST' });
    set({
      notice: [
        { key: 'notice.switchDone', undoOperationId: result.operationId },
        ...result.warnings.map(messageLine),
      ],
    });
    await get().loadHarnesses();
  }

  return {
    envFile: '',
    envPsFile: '',
    harnesses: [],

    loadHarnesses: async () => {
      set({ loading: true, error: null });
      try {
        const data = await api<HarnessesResponse>(harnessesPath());
        set({
          harnesses: data.items,
          envFile: data.envFile,
          envPsFile: data.envPsFile ?? '',
          loading: false,
        });
        // Drift depends on the active profile, so refresh it whenever the harness
        // list changes. A drift failure must never block the harness load.
        await get().loadDrift();
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) {
          set({ authenticated: false, loading: false, harnesses: [] });
          return;
        }
        set({ loading: false, error: errorLine(error) });
      }
    },

    createProfile: async (harnessId, input) => {
      await api(profilesCollectionPath(harnessId), {
        method: 'POST',
        body: JSON.stringify(input),
      });
      await get().loadHarnesses();
    },

    updateProfile: async (harnessId, name, input) => {
      await api(profilePath(harnessId, name), {
        method: 'PATCH',
        body: JSON.stringify(input),
      });
      await get().loadHarnesses();
    },

    deleteProfile: async (harnessId, name) => {
      await api(profilePath(harnessId, name), { method: 'DELETE' });
      await get().loadHarnesses();
    },

    extractProfileProvider: async (harnessId, name, input) => {
      const result = await api<ExtractProfileProviderResponse>(
        profileExtractProviderPath(harnessId, name),
        { method: 'POST', body: JSON.stringify(input) },
      );
      // The profile now references an entry that was not in the list a moment ago.
      await Promise.all([get().loadProviders(), get().loadHarnesses()]);
      return result;
    },

    activateProfile: async (harnessId, name, itemId) => {
      await activate(profileActivatePath(harnessId, name, itemId));
    },

    activateOfficial: async (harnessId) => {
      await activate(officialActivatePath(harnessId));
    },

    previewProfile: async (harnessId, name, itemId) => {
      const result = await api<PreviewResponse>(profilePreviewPath(harnessId, name, itemId));
      return result.targets;
    },

    previewOfficial: async (harnessId) => {
      const result = await api<PreviewResponse>(officialPreviewPath(harnessId));
      return result.targets;
    },

    inspectTargets: async (harnessId) => {
      const result = await api<TargetFilesResponse>(harnessTargetsPath(harnessId));
      return result.targets;
    },
  };
};
