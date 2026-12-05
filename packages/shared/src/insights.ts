import type { HarnessId } from './harnesses';

export type TokenUsage = {
  /** Uncached input. Cached input is reported only in its own fields. */
  inputTokens: number;
  /** Includes reasoning output where the native counter already includes it. */
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
};

export type CostFacts = {
  /** Sum of recorded and estimated prices; excludes unpriced usage. */
  costUsd: number;
  /** False when any usage has no recorded cost or known price. */
  costComplete: boolean;
  /** True when at least one event used the local API price table. */
  estimated: boolean;
};

export type HarnessUsage = TokenUsage &
  CostFacts & {
    harness: HarnessId;
  };

export type DailyUsage = TokenUsage &
  CostFacts & {
    date: string;
    byHarness: HarnessUsage[];
  };

export type UsageTotals = TokenUsage &
  CostFacts & {
    unpricedModels: string[];
  };

export type SessionUsageResponse = {
  days: number;
  scannedAt: string;
  totals: UsageTotals;
  daily: DailyUsage[];
};

export type SessionSummary = TokenUsage &
  CostFacts & {
    /** Stable local index id, safe to use in a URL. */
    id: string;
    /** Id understood by the native resume command. */
    nativeId: string;
    harness: HarnessId;
    cwd: string;
    title: string;
    startedAt: string;
    lastActivityAt: string;
    models: string[];
    unpricedModels: string[];
    messageCount: number;
    resumeCommand: string;
  };

export type SessionListResponse = {
  items: SessionSummary[];
  total: number;
  offset: number;
  limit: number;
};

export type SessionMessage = {
  id: string;
  role: 'user' | 'assistant' | 'tool' | 'system';
  timestamp: string;
  text: string;
};

export type SessionDetailResponse = {
  session: SessionSummary;
  messages: SessionMessage[];
  messageTotal: number;
  offset: number;
  limit: number;
};

export type SessionListQuery = {
  query?: string;
  harness?: HarnessId;
  offset?: number;
  limit?: number;
};
