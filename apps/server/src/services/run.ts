import { createHash } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import {
  ERROR_CODES,
  HARNESS_LABELS,
  type HarnessId,
  RUN_DIRECTORY_TOKEN,
  type RunnableHarnessId,
  type RunPlan,
  type RunPlanLink,
} from '@seaveyon/harness-switch-shared';
import { HttpError } from '../common/errors';
import { createDecorator, inject } from '../di';
import { IActivationService } from './activation';
import { IAdapterRegistry } from './adapters';
import { IEnvironmentService } from './environment';

export interface IRunService {
  readonly _serviceBrand: undefined;
  /** Renders a child-only launch plan. Never changes live config or the active pointer. */
  plan(harness: HarnessId, name: string, sharedSessions?: boolean, itemId?: string): RunPlan;
}

export const IRunService = createDecorator<IRunService>('runService');

const COMMANDS = {
  claude: 'claude',
  codex: 'codex',
  kimi: 'kimi',
  pi: 'pi',
} as const;

@inject(IEnvironmentService, IActivationService, IAdapterRegistry)
export class RunService implements IRunService {
  declare readonly _serviceBrand: undefined;

  constructor(
    private readonly environment: IEnvironmentService,
    private readonly activation: IActivationService,
    private readonly adapters: IAdapterRegistry,
  ) {}

  plan(harness: HarnessId, name: string, sharedSessions = false, itemId?: string): RunPlan {
    if (!isRunnable(harness)) {
      throw new HttpError(400, `${HARNESS_LABELS[harness]} 不支持终端隔离启动`, {
        code: ERROR_CODES.runUnsupported,
        params: { harness: HARNESS_LABELS[harness] },
      });
    }

    // Preview includes manual overrides but performs no writes, so this plan cannot alter
    // the user's global route. One-shot directories are created later by the local CLI.
    const { profile } = this.activation.resolveExecution(harness, name, itemId);
    const adapter = this.adapters.get(harness);
    adapter.validate?.(profile);
    const targets = this.activation.preview(harness, name, itemId);
    const persistent = sharedSessions && harness !== 'claude';
    // Each applied collection model gets its own directory: two shared-session launches of
    // different models must not race on one settings.json. A profile launched without an
    // item keeps the directory earlier releases already created for it.
    const directory = persistent
      ? join(
          this.environment.dataDir,
          'launches',
          `${harness}-${profileHash(itemId ? `${name}/${itemId}` : name)}`,
        )
      : RUN_DIRECTORY_TOKEN;
    const nativeHome = this.nativeHome(harness);
    const sqliteHome = this.environment.harnessHomes.codexSqlite;
    const files = targets.map((target) => ({
      relativePath: basename(target.path),
      content:
        harness === 'codex'
          ? target.content.replaceAll(
              join(nativeHome, 'harness-switch-models.json'),
              join(directory, 'harness-switch-models.json'),
            )
          : target.content,
    }));
    const env = adapter.envVars(profile);
    if (harness === 'codex') {
      env.CODEX_HOME = directory;
      // Current Codex releases separate SQLite state from CODEX_HOME. Point both profiles
      // at the native state home even before its first database exists.
      env.CODEX_SQLITE_HOME = sqliteHome;
    } else if (harness === 'kimi') {
      env.KIMI_CODE_HOME = directory;
    } else if (harness === 'pi') {
      env.PI_CODING_AGENT_DIR = directory;
    }

    return {
      harness,
      profile: name,
      directory,
      persistent,
      command: COMMANDS[harness],
      args: harness === 'claude' ? ['--settings', join(directory, 'settings.json')] : [],
      env,
      unsetEnv: harness === 'claude' ? ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY'] : [],
      files,
      links: launchLinks(harness, nativeHome, sqliteHome, sharedSessions),
    };
  }

  private nativeHome(harness: RunnableHarnessId): string {
    const homes = this.environment.harnessHomes;
    switch (harness) {
      case 'claude':
        return homes.claude;
      case 'codex':
        return homes.codex;
      case 'kimi':
        return homes.kimiCode;
      case 'pi':
        return homes.piAgent;
    }
  }
}

function isRunnable(harness: HarnessId): harness is RunnableHarnessId {
  return harness in COMMANDS;
}

function profileHash(name: string): string {
  return createHash('sha256').update(name).digest('hex').slice(0, 20);
}

function launchLinks(
  harness: RunnableHarnessId,
  home: string,
  sqliteHome: string,
  fullHistory: boolean,
): RunPlanLink[] {
  if (harness === 'claude') {
    // Claude's --settings overlays the ordinary home, so projects and resumes are shared
    // without redirecting CLAUDE_CONFIG_DIR in the first place.
    return [];
  }
  if (harness === 'kimi') {
    return [directoryLink('sessions', home), fileLink('session_index.jsonl', home)];
  }
  if (harness === 'pi') {
    return [directoryLink('sessions', home)];
  }

  const links = [directoryLink('sessions', home), ...sqliteLinks(sqliteHome)];
  if (fullHistory) {
    links.push(
      directoryLink('archived_sessions', home),
      fileLink('history.jsonl', home),
      fileLink('session_index.jsonl', home),
    );
  }
  return links;
}

function sqliteLinks(home: string): RunPlanLink[] {
  // These two are linked even when absent so first launches cannot create divergent
  // databases in private homes. Other schema versions are linked as they appear.
  const names = new Set(['state_5.sqlite', 'logs_2.sqlite']);
  if (existsSync(home)) {
    for (const entry of readdirSync(home, { withFileTypes: true })) {
      if (entry.isFile() && /\.sqlite3?$/.test(entry.name)) {
        names.add(entry.name);
      }
    }
  }
  const links: RunPlanLink[] = [];
  for (const name of names) {
    for (const suffix of ['', '-wal', '-shm']) {
      links.push(fileLink(`${name}${suffix}`, home));
    }
  }
  return links;
}

function directoryLink(name: string, home: string): RunPlanLink {
  return { relativePath: name, target: join(home, name), kind: 'directory', ensureTarget: true };
}

function fileLink(name: string, home: string): RunPlanLink {
  return { relativePath: name, target: join(home, name), kind: 'file' };
}
