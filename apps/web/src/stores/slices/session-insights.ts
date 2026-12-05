import type {
  SessionDetailResponse,
  SessionListQuery,
  SessionListResponse,
  SessionSummary,
  SessionUsageResponse,
} from '@seaveyon/harness-switch-shared';
import { api, insightsPath } from '@/lib/api';
import type { MessageLine } from '@/lib/messages';
import { loadResource } from '../resource';
import type { Slice } from '../types';

export type SessionInsightsSlice = {
  usage: SessionUsageResponse | null;
  usageLoading: boolean;
  usageError: MessageLine | null;
  sessionList: SessionSummary[] | null;
  sessionListLoading: boolean;
  sessionListError: MessageLine | null;
  sessionTotal: number;
  loadUsage: (days?: number) => Promise<void>;
  loadSessions: (query?: SessionListQuery) => Promise<void>;
  loadSessionDetail: (
    id: string,
    offset?: number,
    limit?: number,
  ) => Promise<SessionDetailResponse>;
  refreshInsights: (query?: SessionListQuery) => Promise<void>;
};

export const createSessionInsightsSlice: Slice<SessionInsightsSlice> = (set, get) => ({
  usage: null,
  usageLoading: false,
  usageError: null,
  sessionList: null,
  sessionListLoading: false,
  sessionListError: null,
  sessionTotal: 0,

  loadUsage: async (days = 30) => {
    await loadResource(set, 'usage', async () =>
      api<SessionUsageResponse>(insightsPath.usage(days)),
    );
  },

  loadSessions: async (query = { limit: 50 }) => {
    await loadResource(set, 'sessionList', async () => {
      const data = await api<SessionListResponse>(insightsPath.sessions(query));
      set({ sessionTotal: data.total });
      return data.items;
    });
  },

  loadSessionDetail: async (id, offset = 0, limit = 200) =>
    api<SessionDetailResponse>(insightsPath.session(id, offset, limit)),

  refreshInsights: async (query = { limit: 50 }) => {
    await api(insightsPath.refresh, { method: 'POST' });
    await Promise.all([get().loadUsage(30), get().loadSessions(query)]);
  },
});
