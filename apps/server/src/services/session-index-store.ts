import { createReadStream } from 'node:fs';
import { open, readdir, readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { z } from 'zod';
import type { IEnvironmentService } from './environment';
import type { IFileService } from './files';
import type { ILogService } from './log';
import {
  emptyState,
  type IndexedFile,
  type IndexedHarness,
  type InsightState,
  indexedFileSchema,
  insightStateSchema,
  SESSION_PARSER_VERSION,
} from './session-insights-types';
import { parseLogLine } from './session-log-parser';

type Source = {
  harness: IndexedHarness;
  root: string;
  wireOnly?: boolean;
};

const storedStateSchema = z.object({
  version: z.literal(1),
  updatedAt: z.string().optional(),
  files: z.record(z.string(), z.unknown()).optional(),
});

const kimiStateSchema = z.object({
  id: z.string().optional(),
  cwd: z.string().optional(),
  workDir: z.string().optional(),
  title: z.string().optional(),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
});

/** Persistent, append-only native-log index. All parsing stays on the local machine. */
export class SessionIndexStore {
  private readonly states = new Map<string, InsightState>();
  private readonly pending = new Map<string, Promise<InsightState>>();

  constructor(
    private readonly environment: IEnvironmentService,
    private readonly files: IFileService,
    private readonly log: ILogService,
  ) {}

  state(): InsightState {
    const key = this.environment.dataDir;
    const cached = this.states.get(key);
    if (cached) {
      return cached;
    }
    const path = this.environment.files.sessionInsights;
    const raw = this.files.readJsonStrict<unknown>(path, emptyState());
    const current = insightStateSchema.safeParse(raw);
    if (current.success) {
      this.states.set(key, current.data);
      return current.data;
    }

    // This cache is disposable, unlike the profile store. Drop only entries written in an
    // incompatible shape and rebuild them from native logs instead of failing every scan.
    const legacy = storedStateSchema.safeParse(raw);
    const migrated = emptyState();
    if (legacy.success) {
      migrated.updatedAt = legacy.data.updatedAt ?? '';
      for (const [file, value] of Object.entries(legacy.data.files ?? {})) {
        const parsed = indexedFileSchema.safeParse(value);
        if (parsed.success) {
          migrated.files[file] = parsed.data;
        }
      }
    }
    this.files.writeJson(path, migrated);
    this.states.set(key, migrated);
    return migrated;
  }

  refresh(): Promise<InsightState> {
    const key = this.environment.dataDir;
    const running = this.pending.get(key);
    if (running) {
      return running;
    }
    const promise = this.scan()
      .catch((error) => {
        this.log.error('native session scan failed', error);
        throw error;
      })
      .finally(() => this.pending.delete(key));
    this.pending.set(key, promise);
    return promise;
  }

  private async scan(): Promise<InsightState> {
    const state = this.state();
    const discovered = new Map<string, { harness: IndexedHarness; sessionId: string }>();
    for (const source of this.sources()) {
      for (const path of await walk(source)) {
        discovered.set(path, {
          harness: source.harness,
          sessionId: fallbackSessionId(source.harness, path),
        });
      }
    }

    let changed = false;
    for (const path of Object.keys(state.files)) {
      if (!discovered.has(path)) {
        delete state.files[path];
        changed = true;
      }
    }

    for (const [path, identity] of discovered) {
      const previous = state.files[path];
      try {
        const result = await this.scanFile(path, identity, previous);
        if (result) {
          state.files[path] = result.file;
          changed ||= result.changed;
        }
      } catch (error) {
        // Keep the last complete snapshot. A file being rotated or permission-tightened
        // must not erase already indexed history or abort every other harness.
        this.log.warn(`session log unreadable: ${path}: ${String(error)}`);
      }
    }

    if (changed) {
      state.updatedAt = new Date().toISOString();
      this.files.writeJson(this.environment.files.sessionInsights, state);
    }
    return state;
  }

  private async scanFile(
    path: string,
    identity: { harness: IndexedHarness; sessionId: string },
    previous: IndexedFile | undefined,
  ): Promise<{ file: IndexedFile; changed: boolean } | undefined> {
    const handle = await open(path, 'r');
    try {
      const stat = await handle.stat();
      const reused =
        previous &&
        previous.harness === identity.harness &&
        previous.parserVersion === SESSION_PARSER_VERSION &&
        previous.device === stat.dev &&
        previous.inode === stat.ino &&
        previous.offset <= stat.size;
      const file: IndexedFile = reused
        ? structuredClone(previous)
        : newIndexedFile(identity.harness, path, identity.sessionId, stat);
      const before = `${file.lineNumber}:${file.sessionId}:${file.cwd}:${file.title}`;
      if (file.offset < stat.size) {
        const finalByte = Buffer.alloc(1);
        await handle.read(finalByte, 0, 1, stat.size - 1);
        const complete = finalByte[0] === 10;
        file.offset = await appendLines(path, file, stat.size, complete);
      }
      if (identity.harness === 'kimi') {
        await enrichKimiState(path, file);
      }
      const after = `${file.lineNumber}:${file.sessionId}:${file.cwd}:${file.title}`;
      return { file, changed: !reused || before !== after };
    } finally {
      await handle.close();
    }
  }

  private sources(): Source[] {
    const homes = this.environment.harnessHomes;
    return [
      { harness: 'claude', root: join(homes.claude, 'projects') },
      { harness: 'codex', root: join(homes.codex, 'sessions') },
      { harness: 'codex', root: join(homes.codex, 'archived_sessions') },
      { harness: 'kimi', root: join(homes.kimiCode, 'sessions'), wireOnly: true },
      {
        harness: 'kimi',
        root: join(this.environment.homeDir, '.kimi', 'sessions'),
        wireOnly: true,
      },
      { harness: 'pi', root: join(homes.piAgent, 'sessions') },
    ];
  }
}

async function appendLines(
  path: string,
  file: IndexedFile,
  end: number,
  complete: boolean,
): Promise<number> {
  const input = createReadStream(path, { start: file.offset, end: end - 1 });
  let pending = Buffer.alloc(0);
  try {
    for await (const chunk of input) {
      const data = pending.length > 0 ? Buffer.concat([pending, chunk]) : chunk;
      let start = 0;
      let newline = data.indexOf(10, start);
      while (newline !== -1) {
        const line = data.subarray(start, newline);
        // Decode only complete lines: a UTF-8 codepoint may be split at any byte boundary.
        parseLogLine(
          file,
          line.subarray(0, line.at(-1) === 13 ? -1 : undefined).toString('utf8'),
          file.lineNumber,
        );
        file.lineNumber++;
        start = newline + 1;
        newline = data.indexOf(10, start);
      }
      pending = data.subarray(start);
    }
  } finally {
    input.destroy();
  }
  // A partial trailing line is re-read from its first raw byte after the writer finishes it.
  return complete ? end : end - pending.length;
}

function newIndexedFile(
  harness: IndexedHarness,
  path: string,
  sessionId: string,
  stat: { dev: number; ino: number; birthtimeMs: number; mtimeMs: number },
): IndexedFile {
  const created = new Date(stat.birthtimeMs || stat.mtimeMs).toISOString();
  return {
    harness,
    path,
    sessionId,
    cwd: '',
    title: '',
    startedAt: created,
    lastActivityAt: created,
    offset: 0,
    lineNumber: 0,
    parserVersion: SESSION_PARSER_VERSION,
    device: stat.dev,
    inode: stat.ino,
    model: '',
    aliases: {},
    events: {},
    messages: [],
  };
}

async function walk(source: Source): Promise<string[]> {
  const output: string[] = [];
  async function visit(directory: string): Promise<void> {
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        await visit(path);
      } else if (
        entry.isFile() &&
        (source.wireOnly ? entry.name === 'wire.jsonl' : entry.name.endsWith('.jsonl'))
      ) {
        output.push(path);
      }
    }
  }
  await visit(source.root);
  return output;
}

function fallbackSessionId(harness: IndexedHarness, path: string): string {
  const parts = path.split(/[\\/]/);
  if (harness === 'kimi') {
    const agents = parts.lastIndexOf('agents');
    if (agents > 0) {
      return parts[agents - 1]!;
    }
    return parts.at(-2) ?? basename(path, '.jsonl');
  }
  if (harness === 'codex') {
    const match = basename(path).match(
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i,
    );
    if (match) {
      return match[0];
    }
  }
  return basename(path, '.jsonl');
}

async function enrichKimiState(path: string, file: IndexedFile): Promise<void> {
  const parts = path.split(/[\\/]/);
  const wire = parts.lastIndexOf('wire.jsonl');
  if (wire < 2 || parts.at(-2) !== 'main') {
    return;
  }
  let root: string;
  if (parts.at(-3) === 'agents') {
    root = parts.slice(0, -3).join('/') || '/';
  } else {
    root = parts.slice(0, -1).join('/') || '/';
  }
  try {
    const parsed = kimiStateSchema.safeParse(
      JSON.parse(await readFile(join(root, 'state.json'), 'utf8')),
    );
    if (!parsed.success) {
      return;
    }
    file.sessionId = parsed.data.id || file.sessionId;
    file.cwd = parsed.data.cwd || parsed.data.workDir || file.cwd;
    file.title = parsed.data.title || file.title;
    if (parsed.data.createdAt && parsed.data.createdAt < file.startedAt) {
      file.startedAt = parsed.data.createdAt;
    }
    if (parsed.data.updatedAt && parsed.data.updatedAt > file.lastActivityAt) {
      file.lastActivityAt = parsed.data.updatedAt;
    }
  } catch {
    // The wire log remains a complete usage source even while state.json is mid-write.
  }
}
