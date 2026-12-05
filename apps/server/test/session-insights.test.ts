import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type {
  SessionDetailResponse,
  SessionListResponse,
  SessionUsageResponse,
} from '@seaveyon/harness-switch-shared';
import { createSandbox, createTestApp, type Sandbox, type TestApp } from './support';
import { expectResponseError } from './support/http-error';

let sandbox: Sandbox;
let context: TestApp;
const baseTime = Date.now();

beforeEach(async () => {
  sandbox = createSandbox('hsw-insights', {
    env: (home) => ({
      CODEX_HOME: home('.codex'),
      KIMI_CODE_HOME: home('.kimi-code'),
      PI_CODING_AGENT_DIR: home('.pi', 'agent'),
    }),
  });
  context = await createTestApp();
});

afterEach(() => sandbox.dispose());

function write(path: string, lines: unknown[]): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`);
}

function ago(hours: number): string {
  return new Date(baseTime - hours * 3_600_000).toISOString();
}

function seedClaude(): string {
  const path = sandbox.home('.claude', 'projects', '-tmp-project', 'session-1.jsonl');
  write(path, [
    {
      type: 'user',
      uuid: 'user-1',
      sessionId: 'session-1',
      cwd: '/tmp/project',
      timestamp: ago(5),
      message: { role: 'user', content: '修复 cache regression' },
    },
    {
      type: 'assistant',
      uuid: 'assistant-1',
      requestId: 'request-1',
      sessionId: 'session-1',
      cwd: '/tmp/project',
      timestamp: ago(4),
      message: {
        id: 'message-1',
        role: 'assistant',
        model: 'claude-opus-4-6',
        content: [{ type: 'text', text: '已定位缓存问题' }],
        usage: {
          input_tokens: 100,
          output_tokens: 50,
          cache_read_input_tokens: 200,
          cache_creation_input_tokens: 20,
        },
      },
    },
    {
      type: 'assistant',
      uuid: 'assistant-1-stream-copy',
      requestId: 'request-1',
      sessionId: 'session-1',
      timestamp: ago(4),
      message: {
        id: 'message-1',
        role: 'assistant',
        model: 'claude-opus-4-6',
        content: [{ type: 'text', text: '已定位缓存问题' }],
        usage: { input_tokens: 100, output_tokens: 40, cache_read_input_tokens: 200 },
      },
    },
  ]);
  return path;
}

function seedCodex(): string {
  const id = '123e4567-e89b-42d3-a456-426614174000';
  const path = sandbox.home('.codex', 'sessions', '2026', '12', '05', `rollout-test-${id}.jsonl`);
  write(path, [
    {
      timestamp: ago(5),
      type: 'session_meta',
      payload: { type: 'session_meta', id, cwd: '/tmp/project' },
    },
    {
      timestamp: ago(5),
      type: 'turn_context',
      payload: { type: 'turn_context', model: 'gpt-5.2' },
    },
    {
      timestamp: ago(4),
      type: 'response_item',
      payload: {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: '优化解析器' }],
      },
    },
    {
      timestamp: ago(3),
      type: 'event_msg',
      payload: {
        type: 'token_count',
        info: {
          last_token_usage: { input_tokens: 1000, cached_input_tokens: 800, output_tokens: 100 },
        },
      },
    },
    {
      timestamp: ago(2),
      type: 'event_msg',
      payload: {
        type: 'token_count',
        info: {
          last_token_usage: { input_tokens: 500, cached_input_tokens: 100, output_tokens: 50 },
        },
      },
    },
  ]);
  return path;
}

function seedKimi(): void {
  const session = sandbox.home('.kimi-code', 'sessions', 'wd_test', 'session_abc');
  mkdirSync(session, { recursive: true });
  writeFileSync(
    join(session, 'state.json'),
    JSON.stringify({
      id: 'session_abc',
      cwd: '/tmp/project',
      title: '批量重构',
      createdAt: ago(6),
    }),
  );
  write(join(session, 'agents', 'main', 'wire.jsonl'), [
    { type: 'turn.prompt', input: '批量重构', time: baseTime - 5 * 3_600_000 },
    {
      type: 'llm.request',
      model: 'kimi-k2-thinking-turbo',
      modelAlias: 'kimi-code/k3',
      time: baseTime - 4 * 3_600_000,
    },
    {
      type: 'usage.record',
      model: 'kimi-code/k3',
      usageScope: 'turn',
      usage: { inputOther: 300, output: 40, inputCacheRead: 100, inputCacheCreation: 20 },
      time: baseTime - 3 * 3_600_000,
    },
    {
      type: 'usage.record',
      model: 'kimi-code/k3',
      usageScope: 'session',
      usage: { inputOther: 999999, output: 999, inputCacheRead: 0, inputCacheCreation: 0 },
      time: baseTime - 3 * 3_600_000,
    },
  ]);
  write(join(session, 'agents', 'agent-0', 'wire.jsonl'), [
    {
      type: 'usage.record',
      model: 'kimi-k2-thinking-turbo',
      usageScope: 'turn',
      usage: { inputOther: 50, output: 5, inputCacheRead: 10, inputCacheCreation: 0 },
      time: baseTime - 2 * 3_600_000,
    },
  ]);
}

function seedPi(): void {
  write(sandbox.home('.pi', 'agent', 'sessions', '--tmp-project', 'session-pi.jsonl'), [
    { type: 'session', id: 'pi-1', cwd: '/tmp/project', timestamp: ago(5) },
    {
      type: 'message',
      id: 'user-1',
      timestamp: ago(5),
      message: { role: 'user', content: '检查会话成本' },
    },
    {
      type: 'message',
      id: 'assistant-1',
      timestamp: ago(4),
      message: {
        role: 'assistant',
        model: 'custom/unpriced',
        content: [{ type: 'text', text: '成本已记录' }],
        usage: {
          input: 100,
          output: 20,
          cacheRead: 0,
          cacheWrite: 0,
          cost: { total: 0.0123 },
        },
      },
    },
  ]);
}

describe('native session insights', () => {
  test('aggregates all four formats without duplicate or cumulative overcounting', async () => {
    seedClaude();
    seedCodex();
    seedKimi();
    seedPi();

    const usage = await context.json<SessionUsageResponse>('/api/insights/usage?days=30');
    expect(usage.totals).toMatchObject({
      inputTokens: 1150,
      outputTokens: 265,
      cacheReadTokens: 1210,
      cacheWriteTokens: 40,
      totalTokens: 2665,
      costComplete: true,
      estimated: true,
    });
    expect(usage.totals.costUsd).toBeGreaterThan(0.0123);
    expect(usage.daily).toHaveLength(30);

    const sessions = await context.json<SessionListResponse>('/api/insights/sessions');
    expect(sessions.items).toHaveLength(4);
    const kimi = sessions.items.find((item) => item.harness === 'kimi')!;
    expect(kimi.outputTokens).toBe(45);
    expect(kimi.resumeCommand).toBe("cd '/tmp/project' && kimi --session 'session_abc'");

    const found = await context.json<SessionListResponse>(
      `/api/insights/sessions?query=${encodeURIComponent('批量重构')}`,
    );
    expect(found.total).toBe(1);
    expect(found.items[0]?.harness).toBe('kimi');

    const detail = await context.json<SessionDetailResponse>(
      `/api/insights/sessions/${found.items[0]!.id}`,
    );
    expect(detail.messages[0]?.text).toBe('批量重构');
    expect(detail.messageTotal).toBe(1);
  });

  test('recorded Pi cost wins when its model has no public price', async () => {
    seedPi();
    const sessions = await context.json<SessionListResponse>('/api/insights/sessions');
    expect(sessions.items[0]).toMatchObject({
      costUsd: 0.0123,
      costComplete: true,
      estimated: false,
      unpricedModels: [],
    });
  });

  test('incremental scans ignore a partial last line and never count it twice', async () => {
    const path = sandbox.home('.claude', 'projects', '-tmp-project', 'append.jsonl');
    write(path, [
      {
        type: 'user',
        uuid: 'user-1',
        sessionId: 'append',
        cwd: '/tmp/project',
        timestamp: ago(3),
        message: { role: 'user', content: '先写一行' },
      },
    ]);
    const initial = await context.json<SessionListResponse>('/api/insights/sessions');
    expect(initial.items[0]?.totalTokens).toBe(0);

    const complete = {
      type: 'assistant',
      uuid: 'assistant-1',
      sessionId: 'append',
      timestamp: ago(2),
      message: {
        id: 'message-1',
        role: 'assistant',
        model: 'claude-sonnet-4-6',
        content: [{ type: 'text', text: '后半行稍后到达' }],
        usage: { input_tokens: 10, output_tokens: 5 },
      },
    };
    const serialized = `${JSON.stringify(complete)}\n`;
    appendFileSync(path, serialized.slice(0, serialized.length - 5));
    await context.post('/api/insights/refresh');
    let sessions = await context.json<SessionListResponse>('/api/insights/sessions');
    expect(sessions.items[0]?.totalTokens).toBe(0);

    appendFileSync(path, serialized.slice(-5));
    await context.post('/api/insights/refresh');
    sessions = await context.json<SessionListResponse>('/api/insights/sessions');
    expect(sessions.items[0]?.totalTokens).toBe(15);
    expect(sessions.items[0]?.outputTokens).toBe(5);

    await context.post('/api/insights/refresh');
    sessions = await context.json<SessionListResponse>('/api/insights/sessions');
    expect(sessions.items[0]?.totalTokens).toBe(15);
  });

  test('legacy entries without cursors are rebuilt after restart without losing valid files', async () => {
    seedClaude();
    const codexPath = seedCodex();
    expect((await context.post('/api/insights/refresh')).status).toBe(200);

    const cachePath = sandbox.data('session-insights.json');
    const cache = JSON.parse(await Bun.file(cachePath).text()) as {
      files: Record<string, { offset?: number; lineNumber?: number }>;
    };
    delete cache.files[codexPath]!.offset;
    delete cache.files[codexPath]!.lineNumber;
    writeFileSync(cachePath, JSON.stringify(cache));

    context = await createTestApp();
    expect((await context.post('/api/insights/refresh')).status).toBe(200);
    const sessions = await context.json<SessionListResponse>('/api/insights/sessions');
    expect(sessions.items).toHaveLength(2);
    const usage = await context.json<SessionUsageResponse>('/api/insights/usage');
    expect(usage.totals).toMatchObject({
      inputTokens: 700,
      outputTokens: 200,
      cacheReadTokens: 1100,
      cacheWriteTokens: 20,
      totalTokens: 2020,
    });

    expect((await context.post('/api/insights/refresh')).status).toBe(200);
    const rebuilt = JSON.parse(await Bun.file(cachePath).text()) as typeof cache;
    expect(typeof rebuilt.files[codexPath]?.offset).toBe('number');
    expect(typeof rebuilt.files[codexPath]?.lineNumber).toBe('number');
  });

  test('messages without native ids stay distinct and legacy indexes are rebuilt', async () => {
    const id = '123e4567-e89b-42d3-a456-426614174000';
    write(sandbox.home('.codex', 'sessions', '2026', '12', '05', `rollout-${id}.jsonl`), [
      {
        timestamp: ago(5),
        type: 'session_meta',
        payload: { type: 'session_meta', id, cwd: '/tmp/project' },
      },
      {
        timestamp: ago(4),
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: 'Codex 第一条无 ID 消息' }],
        },
      },
      {
        timestamp: ago(3),
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: 'Codex 第二条无 ID 消息' }],
        },
      },
    ]);
    const kimiSession = sandbox.home('.kimi-code', 'sessions', 'wd_test', 'session_noid');
    write(join(kimiSession, 'agents', 'main', 'wire.jsonl'), [
      { type: 'turn.prompt', input: 'Kimi 第一条无 ID 消息', time: baseTime - 1000 },
      { type: 'turn.prompt', input: 'Kimi 第二条无 ID 消息', time: baseTime },
    ]);

    await context.post('/api/insights/refresh');
    const initial = await context.json<SessionListResponse>('/api/insights/sessions');
    expect(initial.items).toHaveLength(2);
    for (const item of initial.items) {
      const detail = await context.json<SessionDetailResponse>(`/api/insights/sessions/${item.id}`);
      expect(detail.messages).toHaveLength(2);
      expect(detail.messages[0]?.text).toContain('第一条无 ID 消息');
      expect(detail.messages[1]?.text).toContain('第二条无 ID 消息');
    }

    const cachePath = sandbox.data('session-insights.json');
    const cache = JSON.parse(await Bun.file(cachePath).text()) as {
      files: Record<string, { parserVersion: number; messages: unknown[] }>;
    };
    for (const file of Object.values(cache.files)) {
      file.parserVersion = 0;
      file.messages = file.messages.slice(-1);
    }
    writeFileSync(cachePath, JSON.stringify(cache));
    context = await createTestApp();
    await context.post('/api/insights/refresh');

    const rebuilt = await context.json<SessionListResponse>('/api/insights/sessions');
    for (const item of rebuilt.items) {
      const detail = await context.json<SessionDetailResponse>(`/api/insights/sessions/${item.id}`);
      expect(detail.messages).toHaveLength(2);
    }
  });

  test('an unchanged Codex cumulative snapshot is counted once even with nonzero last usage', async () => {
    const id = '123e4567-e89b-42d3-a456-426614174000';
    const tokenEvent = {
      timestamp: ago(2),
      type: 'event_msg',
      payload: {
        type: 'token_count',
        info: {
          total_token_usage: { input_tokens: 100, output_tokens: 10, cached_input_tokens: 0 },
          last_token_usage: { input_tokens: 100, output_tokens: 10, cached_input_tokens: 0 },
        },
      },
    };
    write(sandbox.home('.codex', 'sessions', '2026', '12', '05', `rollout-${id}.jsonl`), [
      {
        timestamp: ago(5),
        type: 'session_meta',
        payload: { type: 'session_meta', id, cwd: '/tmp/project' },
      },
      {
        timestamp: ago(4),
        type: 'turn_context',
        payload: { type: 'turn_context', model: 'gpt-5.2' },
      },
      tokenEvent,
      { ...tokenEvent, timestamp: ago(1) },
    ]);

    const usage = await context.json<SessionUsageResponse>('/api/insights/usage');
    expect(usage.totals.totalTokens).toBe(110);
    expect(usage.totals.inputTokens).toBe(100);
    expect(usage.totals.outputTokens).toBe(10);
  });

  test('a UTF-8 character split across two writes is decoded after the line completes', async () => {
    const path = sandbox.home('.claude', 'projects', '-tmp-project', 'utf8.jsonl');
    mkdirSync(dirname(path), { recursive: true });
    const line = Buffer.from(
      `${JSON.stringify({
        type: 'user',
        uuid: 'user-1',
        sessionId: 'utf8',
        cwd: '/tmp/project',
        timestamp: ago(1),
        message: { role: 'user', content: '中文字符分两次写入' },
      })}\n`,
    );
    const chineseStart = line.indexOf(Buffer.from('中'));
    writeFileSync(path, line.subarray(0, chineseStart + 1));
    await context.post('/api/insights/refresh');
    let sessions = await context.json<SessionListResponse>('/api/insights/sessions');
    expect(sessions.items[0]?.messageCount).toBe(0);

    appendFileSync(path, line.subarray(chineseStart + 1));
    await context.post('/api/insights/refresh');
    sessions = await context.json<SessionListResponse>('/api/insights/sessions');
    const detail = await context.json<SessionDetailResponse>(
      `/api/insights/sessions/${sessions.items[0]!.id}`,
    );
    expect(detail.messages).toHaveLength(1);
    expect(detail.messages[0]?.text).toBe('中文字符分两次写入');
  });

  test('empty roots return an honest zero report and invalid windows are rejected', async () => {
    const usage = await context.json<SessionUsageResponse>('/api/insights/usage');
    expect(usage.totals.totalTokens).toBe(0);
    expect(usage.totals.costUsd).toBe(0);
    expect(usage.totals.unpricedModels).toEqual([]);

    const response = await context.get('/api/insights/usage?days=0');
    await expectResponseError(response, 'http.invalidRequest', 400);
  });
});
