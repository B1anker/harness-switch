import type {
  AuditEntry,
  AuditResponse,
  HarnessId,
  OperationReceipt,
  OperationsResponse,
  OperationUndoResponse,
} from '@seaveyon/harness-switch-shared';
import { api, auditPath, operationsPath, operationUndoPath } from '@/lib/api';
import type { MessageLine } from '@/lib/messages';
import { loadResource } from '../resource';
import type { Slice } from '../types';
import { byHarness, harnessLabel } from './helpers';

export type OperationSlice = {
  /** Operation receipts, newest first; null until the first load. */
  operations: OperationReceipt[] | null;
  operationsLoading: boolean;
  operationsError: MessageLine | null;
  /** Security audit trail entries, newest first; null until the first load. */
  audit: AuditEntry[] | null;
  auditLoading: boolean;
  auditError: MessageLine | null;
  loadOperations: (harnessId?: HarnessId) => Promise<void>;
  undoOperation: (id: string) => Promise<void>;
  loadAudit: () => Promise<void>;
};

export const createOperationSlice: Slice<OperationSlice> = (set, get) => ({
  operations: null,
  operationsLoading: false,
  operationsError: null,
  audit: null,
  auditLoading: false,
  auditError: null,

  loadOperations: async (harnessId) => {
    await loadResource(set, 'operations', async () => {
      const data = await api<OperationsResponse>(operationsPath(harnessId));
      return harnessId ? byHarness(get().operations, data.items, harnessId) : data.items;
    });
  },

  undoOperation: async (id) => {
    const { receipt } = await api<OperationUndoResponse>(operationUndoPath(id), {
      method: 'POST',
    });
    set({
      notice: [
        { key: 'operations.undone', params: { harness: harnessLabel(get(), receipt.harness) } },
      ],
    });
    await Promise.all([get().loadHarnesses(), get().loadOperations(receipt.harness)]);
  },

  loadAudit: async () => {
    await loadResource(set, 'audit', async () => {
      const data = await api<AuditResponse>(auditPath());
      return data.items;
    });
  },
});
