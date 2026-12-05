import type { SessionMessage, TokenUsage } from '@seaveyon/harness-switch-shared';
import { z } from 'zod';

export type IndexedHarness = 'claude' | 'codex' | 'kimi' | 'pi';

export type IndexedUsageEvent = {
  id: string;
  timestamp: string;
  model: string;
  usage: TokenUsage;
  recordedCostUsd?: number;
};

export type IndexedMessage = SessionMessage & {
  parentId?: string;
};

const usageSchema = z.object({
  inputTokens: z.number().nonnegative(),
  outputTokens: z.number().nonnegative(),
  cacheReadTokens: z.number().nonnegative(),
  cacheWriteTokens: z.number().nonnegative(),
  totalTokens: z.number().nonnegative(),
});

const eventSchema = z.object({
  id: z.string(),
  timestamp: z.string(),
  model: z.string(),
  usage: usageSchema,
  recordedCostUsd: z.number().nonnegative().optional(),
});

const messageSchema = z.object({
  id: z.string(),
  parentId: z.string().optional(),
  role: z.enum(['user', 'assistant', 'tool', 'system']),
  timestamp: z.string(),
  text: z.string(),
});

export const SESSION_PARSER_VERSION = 1;

export const indexedFileSchema = z.object({
  harness: z.enum(['claude', 'codex', 'kimi', 'pi']),
  path: z.string(),
  sessionId: z.string(),
  cwd: z.string(),
  title: z.string(),
  startedAt: z.string(),
  lastActivityAt: z.string(),
  offset: z.number().int().nonnegative(),
  lineNumber: z.number().int().nonnegative(),
  /** Rebuild once when parsing or de-duplication rules change. */
  parserVersion: z.number().int().nonnegative().default(0),
  device: z.number(),
  inode: z.number(),
  model: z.string().default(''),
  aliases: z.record(z.string(), z.string()).default({}),
  cumulativeUsage: usageSchema.optional(),
  events: z.record(z.string(), eventSchema),
  messages: z.array(messageSchema),
});

export type IndexedFile = z.infer<typeof indexedFileSchema>;

export const insightStateSchema = z.object({
  version: z.literal(1),
  updatedAt: z.string(),
  files: z.record(z.string(), indexedFileSchema),
});

export type InsightState = z.infer<typeof insightStateSchema>;

export function emptyState(): InsightState {
  return { version: 1, updatedAt: '', files: {} };
}

export function emptyUsage(): TokenUsage {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    totalTokens: 0,
  };
}

export function makeUsage(
  inputTokens: number,
  outputTokens: number,
  cacheReadTokens: number,
  cacheWriteTokens: number,
): TokenUsage {
  const values = [inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens].map(cleanCount);
  return {
    inputTokens: values[0]!,
    outputTokens: values[1]!,
    cacheReadTokens: values[2]!,
    cacheWriteTokens: values[3]!,
    totalTokens: values.reduce((total, value) => total + value, 0),
  };
}

export function addUsage(target: TokenUsage, source: TokenUsage): void {
  target.inputTokens += source.inputTokens;
  target.outputTokens += source.outputTokens;
  target.cacheReadTokens += source.cacheReadTokens;
  target.cacheWriteTokens += source.cacheWriteTokens;
  target.totalTokens += source.totalTokens;
}

function cleanCount(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0;
}
