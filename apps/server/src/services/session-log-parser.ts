import type { TokenUsage } from '@seaveyon/harness-switch-shared';
import { z } from 'zod';
import { type IndexedFile, type IndexedMessage, makeUsage } from './session-insights-types';

const claudeUsageSchema = z.object({
  input_tokens: z.number().optional(),
  output_tokens: z.number().optional(),
  cache_creation_input_tokens: z.number().optional(),
  cache_read_input_tokens: z.number().optional(),
});

const claudeSchema = z.object({
  type: z.string(),
  uuid: z.string().optional(),
  sessionId: z.string().optional(),
  timestamp: z.string().optional(),
  cwd: z.string().optional(),
  requestId: z.string().optional(),
  summary: z.string().optional(),
  costUSD: z.number().nonnegative().optional(),
  message: z
    .object({
      id: z.string().optional(),
      model: z.string().optional(),
      role: z.string().optional(),
      content: z.unknown().optional(),
      usage: claudeUsageSchema.optional(),
    })
    .passthrough()
    .optional(),
});

const envelopeSchema = z.object({
  type: z.string().optional(),
  timestamp: z.unknown().optional(),
  time: z.unknown().optional(),
});

const codexUsageSchema = z.object({
  input_tokens: z.number().optional(),
  cached_input_tokens: z.number().optional(),
  output_tokens: z.number().optional(),
});

const kimiUsageSchema = z.object({
  inputOther: z.number().optional(),
  output: z.number().optional(),
  inputCacheRead: z.number().optional(),
  inputCacheCreation: z.number().optional(),
});

const legacyKimiUsageSchema = z.object({
  input_other: z.number().optional(),
  output: z.number().optional(),
  input_cache_read: z.number().optional(),
  input_cache_creation: z.number().optional(),
});

const piUsageSchema = z.object({
  input: z.number().optional(),
  output: z.number().optional(),
  cacheRead: z.number().optional(),
  cacheWrite: z.number().optional(),
  cost: z.object({ total: z.number().nonnegative().optional() }).optional(),
});

type ParsedMessage = { role: IndexedMessage['role']; text: string };

/** One already complete JSONL line; offsets are stable event ids across incremental scans. */
export function parseLogLine(file: IndexedFile, line: string, offset: number): void {
  try {
    switch (file.harness) {
      case 'claude':
        parseClaude(file, line, offset);
        return;
      case 'codex':
        parseCodex(file, line, offset);
        return;
      case 'kimi':
        parseKimi(file, line, offset);
        return;
      case 'pi':
        parsePi(file, line, offset);
    }
  } catch {
    // A malformed or newer record must not hide later valid lines in the same file.
  }
}

function parseClaude(file: IndexedFile, line: string, offset: number): void {
  const parsed = claudeSchema.safeParse(JSON.parse(line));
  if (!parsed.success) {
    return;
  }
  const record = parsed.data;
  const timestamp = isoTime(record.timestamp) ?? file.lastActivityAt;
  metadata(file, timestamp, record.sessionId, record.cwd);
  if (record.summary) {
    file.title = record.summary;
  }
  const message = record.message;
  if (!message) {
    return;
  }
  file.model = message.model || file.model;
  const role = message.role || record.type;
  if (role === 'user' || role === 'assistant') {
    const text = contentText(message.content);
    if (text) {
      putMessage(file, {
        id: (role === 'assistant' ? message.id : undefined) ?? record.uuid ?? `claude:${offset}`,
        role,
        timestamp,
        text,
      });
    }
  }
  const usage = message.usage;
  if (!usage || !message.model) {
    return;
  }
  const id = `${message.id ?? record.uuid ?? `claude:${offset}`}:${record.requestId ?? ''}`;
  const previous = file.events[id];
  if (previous && previous.usage.outputTokens >= (usage.output_tokens ?? 0)) {
    return;
  }
  file.events[id] = {
    id,
    timestamp,
    model: message.model,
    usage: makeUsage(
      usage.input_tokens ?? 0,
      usage.output_tokens ?? 0,
      usage.cache_read_input_tokens ?? 0,
      usage.cache_creation_input_tokens ?? 0,
    ),
    ...(record.costUSD !== undefined ? { recordedCostUsd: record.costUSD } : {}),
  };
}

function parseCodex(file: IndexedFile, line: string, offset: number): void {
  const envelope = envelopeSchema.safeParse(JSON.parse(line));
  if (!envelope.success) {
    return;
  }
  const record = readRecord(JSON.parse(line));
  if (!record) {
    return;
  }
  const timestamp = isoTime(record.timestamp) ?? file.lastActivityAt;
  metadata(file, timestamp);
  const payload = readRecord(record.payload);
  if (!payload) {
    return;
  }
  const payloadType = readString(payload.type);
  if (payloadType === 'session_meta') {
    metadata(file, timestamp, readString(payload.id), readString(payload.cwd));
  }
  if (payloadType === 'turn_context') {
    metadata(file, timestamp, undefined, readString(payload.cwd));
    file.model = readString(payload.model) || file.model;
  }

  const message = codexMessage(payloadType, payload);
  if (message) {
    putMessage(file, {
      id: readString(payload.id) || `codex:${offset}`,
      role: message.role,
      timestamp,
      text: message.text,
    });
  }

  if (payloadType !== 'token_count') {
    return;
  }
  const info = readRecord(payload.info);
  const last = codexUsage(info?.last_token_usage);
  const total = codexUsage(info?.total_token_usage);
  const previous = file.cumulativeUsage;
  // Rate-limit refreshes can repeat last_token_usage while the cumulative counters stay
  // unchanged. Only a changed cumulative snapshot may produce another billable event.
  if (total && previous && sameUsage(total, previous)) {
    return;
  }
  let usage = last;
  if (!usage && total) {
    usage = previous
      ? makeUsage(
          total.inputTokens - previous.inputTokens,
          total.outputTokens - previous.outputTokens,
          total.cacheReadTokens - previous.cacheReadTokens,
          total.cacheWriteTokens - previous.cacheWriteTokens,
        )
      : total;
  }
  if (total) {
    file.cumulativeUsage = total;
  }
  if (!usage || usage.totalTokens === 0) {
    return;
  }
  const id = `codex:${offset}`;
  file.events[id] = {
    id,
    timestamp,
    model: file.model,
    usage,
  };
}

function codexUsage(value: unknown) {
  const parsed = codexUsageSchema.safeParse(value);
  if (!parsed.success) {
    return undefined;
  }
  const cached = parsed.data.cached_input_tokens ?? 0;
  return makeUsage(
    (parsed.data.input_tokens ?? 0) - cached,
    parsed.data.output_tokens ?? 0,
    cached,
    0,
  );
}

function sameUsage(left: TokenUsage, right: TokenUsage): boolean {
  return (
    left.inputTokens === right.inputTokens &&
    left.outputTokens === right.outputTokens &&
    left.cacheReadTokens === right.cacheReadTokens &&
    left.cacheWriteTokens === right.cacheWriteTokens
  );
}

function codexMessage(type: string, payload: Record<string, unknown>): ParsedMessage | undefined {
  if (type === 'user_message' || type === 'agent_message') {
    const text = contentText(payload.message ?? payload.text);
    return text
      ? { role: type === 'user_message' ? ('user' as const) : ('assistant' as const), text }
      : undefined;
  }
  if (type === 'exec_command_begin') {
    const text = contentText(payload.command);
    return text ? { role: 'tool' as const, text } : undefined;
  }
  if (type !== 'message') {
    return undefined;
  }
  const role = readString(payload.role);
  const text = contentText(payload.content);
  if (!text || (role !== 'user' && role !== 'assistant' && role !== 'system')) {
    return undefined;
  }
  return { role, text };
}

function parseKimi(file: IndexedFile, line: string, offset: number): void {
  const envelope = envelopeSchema.safeParse(JSON.parse(line));
  if (!envelope.success) {
    return;
  }
  const record = readRecord(JSON.parse(line));
  if (!record) {
    return;
  }
  const timestamp = isoTime(record.time ?? record.timestamp) ?? file.lastActivityAt;
  metadata(file, timestamp);
  const type = readString(record.type);

  if (type === 'llm.request') {
    const alias = readString(record.modelAlias);
    const model = readString(record.model);
    if (alias && model) {
      file.aliases[alias] = model;
    }
    file.model = model || file.model;
  }

  const message = kimiMessage(type, record);
  if (message) {
    putMessage(file, {
      id: readString(record.id) || `kimi:${offset}`,
      role: message.role,
      timestamp,
      text: message.text,
    });
  }

  if (type === 'usage.record' && readString(record.usageScope) === 'turn') {
    const usage = kimiUsageSchema.safeParse(record.usage);
    if (usage.success) {
      const alias = readString(record.model) || file.model;
      const id = `kimi:${offset}`;
      file.events[id] = {
        id,
        timestamp,
        model: file.aliases[alias] || alias,
        usage: makeUsage(
          usage.data.inputOther ?? 0,
          usage.data.output ?? 0,
          usage.data.inputCacheRead ?? 0,
          usage.data.inputCacheCreation ?? 0,
        ),
      };
    }
  }

  const nested = readRecord(record.message);
  if (readString(nested?.type) !== 'StatusUpdate') {
    return;
  }
  const statusPayload = readRecord(nested?.payload);
  const usage = legacyKimiUsageSchema.safeParse(statusPayload?.token_usage);
  if (!usage.success) {
    return;
  }
  const id = `kimi:${offset}`;
  file.events[id] = {
    id,
    timestamp,
    model: file.model,
    usage: makeUsage(
      usage.data.input_other ?? 0,
      usage.data.output ?? 0,
      usage.data.input_cache_read ?? 0,
      usage.data.input_cache_creation ?? 0,
    ),
  };
}

function kimiMessage(type: string, record: Record<string, unknown>): ParsedMessage | undefined {
  if (type === 'turn.prompt') {
    const text = contentText(record.input);
    return text ? { role: 'user' as const, text } : undefined;
  }
  if (type === 'context.append_message' || type === 'agent.message.appended') {
    return nestedMessage(record.message);
  }
  if (type !== 'context.append_loop_event') {
    return undefined;
  }
  const event = readRecord(record.event);
  const eventType = readString(event?.type);
  if (eventType === 'tool.call') {
    const text = [readString(event?.name), contentText(event?.input ?? event?.arguments)]
      .filter(Boolean)
      .join('\n');
    return text ? { role: 'tool' as const, text } : undefined;
  }
  if (eventType === 'tool.result') {
    const text = contentText(event?.output ?? event?.content);
    return text ? { role: 'tool' as const, text } : undefined;
  }
  return nestedMessage(event?.message);
}

function nestedMessage(value: unknown): ParsedMessage | undefined {
  const message = readRecord(value);
  const rawRole = readString(message?.role);
  const role =
    rawRole === 'user' || rawRole === 'assistant' || rawRole === 'system'
      ? rawRole
      : rawRole === 'toolResult'
        ? 'tool'
        : undefined;
  const text = contentText(message?.content);
  return role && text ? { role, text } : undefined;
}

function parsePi(file: IndexedFile, line: string, offset: number): void {
  const envelope = envelopeSchema.safeParse(JSON.parse(line));
  if (!envelope.success) {
    return;
  }
  const record = readRecord(JSON.parse(line));
  if (!record) {
    return;
  }
  const timestamp = isoTime(record.timestamp) ?? file.lastActivityAt;
  const type = readString(record.type);
  if (type === 'session') {
    metadata(file, timestamp, readString(record.id), readString(record.cwd));
  } else {
    metadata(file, timestamp);
  }
  if (type === 'model_change') {
    file.model = readString(record.modelId) || file.model;
  }
  if (type === 'session_info') {
    file.title = readString(record.name) || file.title;
  }
  if (type === 'compaction' || type === 'branch_summary') {
    const text = contentText(record.summary);
    if (text) {
      putMessage(file, {
        id: readString(record.id) || `pi:${offset}`,
        parentId: readString(record.parentId),
        role: 'system',
        timestamp,
        text,
      });
    }
  }

  const message = readRecord(record.message);
  if (type === 'message' && message) {
    const converted = piMessage(message);
    if (converted) {
      putMessage(file, {
        id: readString(record.id) || `pi:${offset}`,
        parentId: readString(record.parentId),
        role: converted.role,
        timestamp: isoTime(message.timestamp) ?? timestamp,
        text: converted.text,
      });
    }
    file.model = readString(message.model) || file.model;
  }

  const rawUsage = type === 'usage' ? record.usage : message?.usage;
  const parsed = piUsageSchema.safeParse(rawUsage);
  if (!parsed.success) {
    return;
  }
  const id = readString(record.id) || `pi:${offset}`;
  file.events[id] = {
    id,
    timestamp,
    model: type === 'usage' ? readString(record.model) || file.model : file.model,
    usage: makeUsage(
      parsed.data.input ?? 0,
      parsed.data.output ?? 0,
      parsed.data.cacheRead ?? 0,
      parsed.data.cacheWrite ?? 0,
    ),
    ...(parsed.data.cost?.total !== undefined ? { recordedCostUsd: parsed.data.cost.total } : {}),
  };
}

function piMessage(message: Record<string, unknown>): ParsedMessage | undefined {
  const role = readString(message.role);
  if (role === 'bashExecution') {
    const text = [contentText(message.command), contentText(message.output)]
      .filter(Boolean)
      .join('\n');
    return text ? { role: 'tool' as const, text } : undefined;
  }
  if (role === 'branchSummary' || role === 'compactionSummary') {
    const text = contentText(message.summary);
    return text ? { role: 'system' as const, text } : undefined;
  }
  const converted =
    role === 'user' || role === 'assistant' || role === 'system'
      ? role
      : role === 'toolResult'
        ? 'tool'
        : undefined;
  const text = contentText(message.content);
  return converted && text ? { role: converted, text } : undefined;
}

function metadata(file: IndexedFile, timestamp: string, sessionId?: string, cwd?: string): void {
  if (sessionId) {
    file.sessionId = sessionId;
  }
  if (cwd) {
    file.cwd = cwd;
  }
  if (timestamp < file.startedAt) {
    file.startedAt = timestamp;
  }
  if (timestamp > file.lastActivityAt) {
    file.lastActivityAt = timestamp;
  }
}

function putMessage(file: IndexedFile, message: IndexedMessage): void {
  const clean = { ...message, text: message.text.slice(0, 200_000) };
  const existing = file.messages.findIndex((candidate) => candidate.id === message.id);
  if (existing === -1) {
    file.messages.push(clean);
  } else {
    file.messages[existing] = clean;
  }
  if (!file.title && clean.role === 'user') {
    file.title = clean.text.replace(/\s+/g, ' ').trim().slice(0, 160);
  }
}

function contentText(value: unknown): string {
  if (typeof value === 'string') {
    return value.trim();
  }
  if (Array.isArray(value)) {
    return value.map(contentText).filter(Boolean).join('\n');
  }
  const record = readRecord(value);
  if (!record) {
    return '';
  }
  for (const key of ['text', 'thinking', 'summary']) {
    const text = readString(record[key]);
    if (text) {
      return text;
    }
  }
  const type = readString(record.type);
  if (type === 'tool_use' || type === 'toolCall') {
    return [
      readString(record.name),
      contentText(record.input ?? record.arguments) || jsonText(record.input ?? record.arguments),
    ]
      .filter(Boolean)
      .join('\n');
  }
  for (const key of ['content', 'input', 'output', 'message', 'command']) {
    const text = contentText(record[key]);
    if (text) {
      return text;
    }
  }
  return '';
}

function jsonText(value: unknown): string {
  try {
    return value === undefined ? '' : JSON.stringify(value);
  } catch {
    return '';
  }
}

function readRecord(value: unknown): Record<string, unknown> | undefined {
  const parsed = z.record(z.string(), z.unknown()).safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function isoTime(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const milliseconds = value < 10_000_000_000 ? value * 1000 : value;
    return new Date(milliseconds).toISOString();
  }
  if (typeof value === 'string') {
    const milliseconds = Date.parse(value);
    if (Number.isFinite(milliseconds)) {
      return new Date(milliseconds).toISOString();
    }
  }
  return undefined;
}
