import { createHash } from 'node:crypto';
import {
  type CostFacts,
  type DailyUsage,
  ERROR_CODES,
  type HarnessId,
  type SessionDetailResponse,
  type SessionListQuery,
  type SessionListResponse,
  type SessionMessage,
  type SessionSummary,
  type SessionUsageResponse,
  type TokenUsage,
  type UsageTotals,
} from '@seaveyon/harness-switch-shared';
import { HttpError } from '../common/errors';
import { createDecorator, inject } from '../di';
import { IEnvironmentService } from './environment';
import { IFileService } from './files';
import { ILogService } from './log';
import { SessionIndexStore } from './session-index-store';
import type {
  IndexedFile,
  IndexedMessage,
  IndexedUsageEvent,
  InsightState,
} from './session-insights-types';
import { addUsage, emptyUsage } from './session-insights-types';
import { estimateCost } from './session-pricing';

export interface ISessionInsightsService {
  readonly _serviceBrand: undefined;
  startScheduler(): void;
  refresh(): Promise<void>;
  usage(days?: number): Promise<SessionUsageResponse>;
  sessions(query?: SessionListQuery): Promise<SessionListResponse>;
  detail(id: string, offset?: number, limit?: number): Promise<SessionDetailResponse>;
}

export const ISessionInsightsService =
  createDecorator<ISessionInsightsService>('sessionInsightsService');

type EventWithHarness = IndexedUsageEvent & { harness: HarnessId };
type SessionGroup = {
  harness: HarnessId;
  nativeId: string;
  files: IndexedFile[];
  events: EventWithHarness[];
  messages: IndexedMessage[];
};

@inject(IEnvironmentService, IFileService, ILogService)
export class SessionInsightsService implements ISessionInsightsService {
  declare readonly _serviceBrand: undefined;
  private readonly store: SessionIndexStore;
  private readonly refreshedAt = new Map<string, number>();
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly environment: IEnvironmentService,
    files: IFileService,
    log: ILogService,
  ) {
    this.store = new SessionIndexStore(environment, files, log);
  }

  startScheduler(): void {
    if (this.timer) {
      return;
    }
    void this.refresh().catch(() => undefined);
    const interval = Math.max(5_000, Number(process.env.HSW_SESSION_SCAN_INTERVAL_MS || 30_000));
    this.timer = setInterval(() => void this.refresh().catch(() => undefined), interval);
    this.timer.unref();
  }

  async refresh(): Promise<void> {
    await this.store.refresh();
    this.refreshedAt.set(this.environment.dataDir, Date.now());
  }

  async usage(days = 30): Promise<SessionUsageResponse> {
    await this.ensureFresh();
    return buildUsage(this.store.state(), days);
  }

  async sessions(query: SessionListQuery = {}): Promise<SessionListResponse> {
    await this.ensureFresh();
    const offset = query.offset ?? 0;
    const limit = query.limit ?? 50;
    const needle = query.query?.trim().toLocaleLowerCase() || '';
    const items = groupSessions(this.store.state())
      .map((group) => ({ group, session: toSummary(group) }))
      .filter(({ session }) => !query.harness || session.harness === query.harness)
      .filter(({ group, session }) => {
        if (!needle) {
          return true;
        }
        return (
          session.title.toLocaleLowerCase().includes(needle) ||
          session.nativeId.toLocaleLowerCase().includes(needle) ||
          session.cwd.toLocaleLowerCase().includes(needle) ||
          session.models.some((model) => model.toLocaleLowerCase().includes(needle)) ||
          group.messages.some((message) => message.text.toLocaleLowerCase().includes(needle))
        );
      })
      .toSorted((a, b) => b.session.lastActivityAt.localeCompare(a.session.lastActivityAt))
      .map(({ session }) => session);
    return { items: items.slice(offset, offset + limit), total: items.length, offset, limit };
  }

  async detail(id: string, offset = 0, limit = 200): Promise<SessionDetailResponse> {
    await this.ensureFresh();
    const group = groupForId(this.store.state(), id);
    if (!group) {
      throw new HttpError(404, '本地会话不存在或原生日志已删除', {
        code: ERROR_CODES.sessionNotFound,
      });
    }
    const messages = group.messages
      .map(publicMessage)
      .toSorted((a, b) => a.timestamp.localeCompare(b.timestamp) || a.id.localeCompare(b.id));
    return {
      session: toSummary(group),
      messages: messages.slice(offset, offset + limit),
      messageTotal: messages.length,
      offset,
      limit,
    };
  }

  private async ensureFresh(): Promise<void> {
    const key = this.environment.dataDir;
    const previous = this.refreshedAt.get(key) ?? 0;
    if (Date.now() - previous < 10_000) {
      return;
    }
    await this.refresh();
  }
}

function buildUsage(state: InsightState, days: number): SessionUsageResponse {
  const dates = recentDates(days);
  const wanted = new Set(dates);
  const daily = new Map<string, { usage: TokenUsage; events: EventWithHarness[] }>(
    dates.map((date) => [date, { usage: emptyUsage(), events: [] }]),
  );
  const events = dedupedEvents(state).filter((event) => wanted.has(localDate(event.timestamp)));
  for (const event of events) {
    const bucket = daily.get(localDate(event.timestamp))!;
    addUsage(bucket.usage, event.usage);
    bucket.events.push(event);
  }

  const totals = emptyUsage();
  for (const event of events) {
    addUsage(totals, event.usage);
  }
  const totalCost = costFacts(events);
  const totalsWithCost: UsageTotals = {
    ...totals,
    ...totalCost,
    unpricedModels: unpricedModels(events),
  };
  const rows: DailyUsage[] = dates.map((date) => {
    const bucket = daily.get(date)!;
    const byHarness = new Map<HarnessId, EventWithHarness[]>();
    for (const event of bucket.events) {
      const list = byHarness.get(event.harness) ?? [];
      list.push(event);
      byHarness.set(event.harness, list);
    }
    return {
      date,
      ...bucket.usage,
      ...costFacts(bucket.events),
      byHarness: [...byHarness].map(([harness, items]) => ({
        harness,
        ...sumUsage(items),
        ...costFacts(items),
      })),
    };
  });
  return {
    days,
    scannedAt: state.updatedAt || new Date().toISOString(),
    totals: totalsWithCost,
    daily: rows,
  };
}

function groupSessions(state: InsightState): SessionGroup[] {
  const groups = new Map<string, SessionGroup>();
  for (const file of Object.values(state.files)) {
    const key = `${file.harness}:${file.sessionId}`;
    const group = groups.get(key) ?? {
      harness: file.harness,
      nativeId: file.sessionId,
      files: [],
      events: [],
      messages: [],
    };
    group.files.push(file);
    for (const event of Object.values(file.events)) {
      group.events.push({ ...event, harness: file.harness });
    }
    group.messages.push(...file.messages);
    groups.set(key, group);
  }
  return [...groups.values()].map((group) => ({
    ...group,
    events: dedupeEvents(group.events, group.harness === 'claude'),
    messages: dedupeMessages(group.messages, group.harness === 'claude'),
  }));
}

function groupForId(state: InsightState, id: string): SessionGroup | undefined {
  return groupSessions(state).find((group) => sessionId(group) === id);
}

function toSummary(group: SessionGroup): SessionSummary {
  const files = group.files.toSorted((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt));
  const cwd = files.find((file) => file.cwd)?.cwd ?? '';
  const title = files.find((file) => file.title)?.title || group.nativeId;
  const startedAt = files.map((file) => file.startedAt).toSorted()[0] ?? '';
  const lastActivityAt =
    files
      .map((file) => file.lastActivityAt)
      .toSorted()
      .at(-1) ?? startedAt;
  const models = [...new Set(group.events.map((event) => event.model).filter(Boolean))].toSorted();
  const primary = files[0]!;
  return {
    id: sessionId(group),
    nativeId: group.nativeId,
    harness: group.harness,
    cwd,
    title,
    startedAt,
    lastActivityAt,
    models,
    ...sumUsage(group.events),
    ...costFacts(group.events),
    unpricedModels: unpricedModels(group.events),
    messageCount: group.messages.length,
    resumeCommand: resumeCommand(group.harness, group.nativeId, cwd, primary.path),
  };
}

function sessionId(group: SessionGroup): string {
  return createHash('sha256')
    .update(`${group.harness}:${group.nativeId}`)
    .digest('hex')
    .slice(0, 24);
}

function dedupedEvents(state: InsightState): EventWithHarness[] {
  return groupSessions(state).flatMap((group) => group.events);
}

function dedupeEvents(events: EventWithHarness[], claude: boolean): EventWithHarness[] {
  const unique = new Map<string, EventWithHarness>();
  for (const event of events) {
    if (event.usage.totalTokens === 0) {
      continue;
    }
    const key = claude
      ? `${event.id}:${event.model}`
      : `${event.id}:${event.model}:${event.timestamp}:${JSON.stringify(event.usage)}`;
    const previous = unique.get(key);
    if (!previous || previous.usage.outputTokens < event.usage.outputTokens) {
      unique.set(key, event);
    }
  }
  return [...unique.values()];
}

function dedupeMessages(messages: IndexedMessage[], claude: boolean): IndexedMessage[] {
  if (!claude) {
    return messages;
  }
  const unique = new Map<string, IndexedMessage>();
  for (const message of messages) {
    unique.set(`${message.role}:${message.id}`, message);
  }
  return [...unique.values()];
}

function sumUsage(events: Array<{ usage: TokenUsage }>): TokenUsage {
  const total = emptyUsage();
  for (const event of events) {
    addUsage(total, event.usage);
  }
  return total;
}

function costFacts(events: EventWithHarness[]): CostFacts {
  let costUsd = 0;
  let costComplete = true;
  let estimated = false;
  for (const event of events) {
    if (event.recordedCostUsd !== undefined) {
      costUsd += event.recordedCostUsd;
      continue;
    }
    const price = estimateCost(event.model, event.usage);
    if (price === undefined) {
      costComplete = false;
    } else {
      costUsd += price;
      estimated = true;
    }
  }
  return { costUsd, costComplete, estimated };
}

function unpricedModels(events: EventWithHarness[]): string[] {
  return [
    ...new Set(
      events
        .filter(
          (event) =>
            event.recordedCostUsd === undefined &&
            estimateCost(event.model, event.usage) === undefined,
        )
        .map((event) => event.model || 'unknown'),
    ),
  ].toSorted();
}

function recentDates(days: number): string[] {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Array.from({ length: days }, (_, index) => {
    const date = new Date(today);
    date.setDate(today.getDate() - (days - index - 1));
    return localDate(date);
  });
}

function localDate(value: string | Date): string {
  const date = typeof value === 'string' ? new Date(value) : value;
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function publicMessage(message: IndexedMessage): SessionMessage {
  return {
    id: message.id,
    role: message.role,
    timestamp: message.timestamp,
    text: message.text,
  };
}

function resumeCommand(harness: HarnessId, id: string, cwd: string, path: string): string {
  const command =
    harness === 'claude'
      ? `claude --resume ${shellQuote(id)}`
      : harness === 'codex'
        ? `codex resume ${shellQuote(id)}`
        : harness === 'kimi'
          ? `kimi --session ${shellQuote(id)}`
          : `pi --session ${shellQuote(path)}`;
  return cwd ? `cd ${shellQuote(cwd)} && ${command}` : command;
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'"'"'`)}'`;
}
