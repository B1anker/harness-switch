import { expect, test } from '@rstest/core';
import type {
  DailyUsage,
  SessionDetailResponse,
  SessionSummary,
  SessionUsageResponse,
} from '@seaveyon/harness-switch-shared';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { SessionInsights } from '@/components/session-insights';
import { setStoreState } from './support';

const session: SessionSummary = {
  id: 'local-session-id',
  nativeId: 'native-id',
  harness: 'claude',
  cwd: '/tmp/project',
  title: '修复缓存回归',
  startedAt: '2026-12-05T08:00:00.000Z',
  lastActivityAt: '2026-12-05T09:00:00.000Z',
  models: ['claude-opus-4-6'],
  inputTokens: 100,
  outputTokens: 50,
  cacheReadTokens: 200,
  cacheWriteTokens: 20,
  totalTokens: 370,
  costUsd: 0.5,
  costComplete: false,
  estimated: true,
  unpricedModels: ['custom/model'],
  messageCount: 2,
  resumeCommand: "cd '/tmp/project' && claude --resume 'native-id'",
};

const day: DailyUsage = {
  date: '2026-12-05',
  inputTokens: 100,
  outputTokens: 50,
  cacheReadTokens: 200,
  cacheWriteTokens: 20,
  totalTokens: 370,
  costUsd: 0.5,
  costComplete: false,
  estimated: true,
  byHarness: [{ ...session, harness: 'claude' }],
};

const usage: SessionUsageResponse = {
  days: 30,
  scannedAt: '2026-12-05T10:00:00.000Z',
  totals: {
    inputTokens: 100,
    outputTokens: 50,
    cacheReadTokens: 200,
    cacheWriteTokens: 20,
    totalTokens: 370,
    costUsd: 0.5,
    costComplete: false,
    estimated: true,
    unpricedModels: ['custom/model'],
  },
  daily: [day],
};

function seed() {
  const loads: Array<unknown[]> = [];
  setStoreState({
    usage,
    usageLoading: false,
    usageError: null,
    sessionList: [session],
    sessionListLoading: false,
    sessionListError: null,
    sessionTotal: 1,
    loadUsage: async (...args: unknown[]) => {
      loads.push(args);
    },
    loadSessions: async (...args: unknown[]) => {
      loads.push(args);
    },
    refreshInsights: async () => {},
  });
  return loads;
}

test('shows cost completeness, full-text filters, and copies the native resume command', async () => {
  const loads = seed();
  const writes: string[] = [];
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: async (text: string) => writes.push(text) },
  });
  render(<SessionInsights />);

  expect(screen.getByText('近 30 天跨工具成本趋势')).toBeInTheDocument();
  expect(screen.getByText(/未定价：custom\/model/)).toBeInTheDocument();
  expect(loads).toContainEqual([30]);
  expect(loads).toContainEqual([{ limit: 50 }]);

  fireEvent.change(screen.getByRole('textbox', { name: '搜索本地会话全文' }), {
    target: { value: '缓存回归' },
  });
  fireEvent.click(screen.getByRole('button', { name: '搜索' }));
  expect(loads.at(-1)).toEqual([{ query: '缓存回归', harness: undefined, offset: 0, limit: 50 }]);

  fireEvent.click(screen.getByRole('button', { name: '复制 修复缓存回归 的恢复命令' }));
  expect(writes).toEqual([session.resumeCommand]);
});

test('opens a transcript and loads later pages with the correct offset', async () => {
  seed();
  const responses: SessionDetailResponse[] = [
    {
      session,
      messages: [{ id: 'm1', role: 'user', timestamp: session.startedAt, text: '第一条消息' }],
      messageTotal: 2,
      offset: 0,
      limit: 200,
    },
    {
      session,
      messages: [
        { id: 'm2', role: 'assistant', timestamp: session.lastActivityAt, text: '第二条消息' },
      ],
      messageTotal: 2,
      offset: 1,
      limit: 200,
    },
  ];
  const offsets: Array<number | undefined> = [];
  setStoreState({
    loadSessionDetail: async (_id, offset) => {
      offsets.push(offset);
      return responses[offset === 0 ? 0 : 1]!;
    },
  });
  render(<SessionInsights />);

  fireEvent.click(screen.getByRole('button', { name: '打开会话 修复缓存回归' }));
  const dialog = await screen.findByRole('dialog');
  expect(await within(dialog).findByText('第一条消息')).toBeInTheDocument();
  fireEvent.click(within(dialog).getByRole('button', { name: '加载更多' }));
  await waitFor(() => expect(within(dialog).getByText('第二条消息')).toBeInTheDocument());
  expect(offsets).toEqual([0, 1]);
});

test('paginates beyond fifty sessions and resets to the first page on filter changes', async () => {
  seed();
  const firstPage = Array.from({ length: 50 }, (_, index) => ({
    ...session,
    id: `session-${index}`,
    title: `第 ${index + 1} 条会话`,
  }));
  const secondPage = { ...session, id: 'session-51', title: '第 51 条会话' };
  const requests: Array<{ offset?: number; harness?: string; query?: string; limit?: number }> = [];
  const writes: string[] = [];
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: async (text: string) => writes.push(text) },
  });
  setStoreState({
    sessionList: firstPage,
    sessionTotal: 51,
    loadSessions: async (query = {}) => {
      requests.push(query);
      setStoreState({
        sessionList: (query.offset ?? 0) === 0 ? firstPage : [secondPage],
        sessionTotal: 51,
      });
    },
    loadSessionDetail: async () => ({
      session: secondPage,
      messages: [
        {
          id: 'second-page-message',
          role: 'user',
          timestamp: secondPage.startedAt,
          text: '第二页消息',
        },
      ],
      messageTotal: 1,
      offset: 0,
      limit: 200,
    }),
  });
  render(<SessionInsights />);

  fireEvent.click(await screen.findByRole('button', { name: '下一页' }));
  expect(await screen.findByText('第 51 条会话')).toBeInTheDocument();
  expect(requests.at(-1)).toMatchObject({ offset: 50, limit: 50 });

  fireEvent.click(screen.getByRole('button', { name: '打开会话 第 51 条会话' }));
  const dialog = await screen.findByRole('dialog');
  expect(await within(dialog).findByText('第二页消息')).toBeInTheDocument();
  fireEvent.click(within(dialog).getByRole('button', { name: '复制恢复命令' }));
  expect(writes).toEqual([secondPage.resumeCommand]);
  fireEvent.click(within(dialog).getByRole('button', { name: '关闭对话框' }));

  fireEvent.click(screen.getByRole('combobox', { name: '按工具筛选' }));
  fireEvent.click(await screen.findByRole('option', { name: 'Codex' }));
  await waitFor(() => expect(requests.at(-1)).toMatchObject({ harness: 'codex', offset: 0 }));
  expect(screen.getByText('第 1 / 2 页')).toBeInTheDocument();
});
