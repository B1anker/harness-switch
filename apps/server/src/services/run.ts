import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { basename, join } from 'node:path';
import {
  ERROR_CODES,
  HARNESS_LABELS,
  type HarnessId,
  type RunnableHarnessId,
  type RunPlan,
  type RunPlanLink,
} from '@seaveyon/harness-switch-shared';
import { HttpError } from '../common/errors';
import { createDecorator, inject } from '../di';
import { IActivationService } from './activation';
import { IAdapterRegistry } from './adapters';
import { IEnvironmentService } from './environment';
import { IProfileService } from './profiles';

export interface IRunService {
  readonly _serviceBrand: undefined;
  /** Renders a child-only launch plan. Never changes live config or the active pointer. */
  plan(harness: HarnessId, name: string, sharedSessions?: boolean): RunPlan;
}

export const IRunService = createDecorator<IRunService>('runService');

const COMMANDS = {
  claude: 'claude',
  codex: 'codex',
  kimi: 'kimi',
  pi: 'pi',
} as const;

@inject(IEnvironmentService, IProfileService, IActivationService, IAdapterRegistry)
export class RunService implements IRunService {
  declare readonly _serviceBrand: undefined;

  constructor(
    private readonly environment: IEnvironmentService,
    private readonly profiles: IProfileService,
    private readonly activation: IActivationService,
    private readonly adapters: IAdapterRegistry,
  ) {}

  plan(harness: HarnessId, name: string, sharedSessions = false): RunPlan {
    if (!isRunnable(harness)) {
      throw new HttpError(400, `${HARNESS_LABELS[harness]} 不支持终端隔离启动`, {
        code: ERROR_CODES.runUnsupported,
        params: { harness: HARNESS_LABELS[harness] },
      });
    }

    // Resolve and validate before creating the launch directory. Preview includes manual
    // overrides but performs no writes, so this plan cannot alter the user's global route.
    const profile = this.profiles.decrypt(harness, name);
    const adapter = this.adapters.get(harness);
    adapter.validate?.(profile);
    const targets = this.activation.preview(harness, name);
    const root = join(this.environment.dataDir, 'launches');
    mkdirSync(root, { recursive: true, mode: 0o700 });
    const persistent = sharedSessions && harness !== 'claude';
    const directory = persistent
      ? join(root, `${harness}-${profileHash(name)}`)
      : mkdtempSync(join(root, `${harness}-`));
    const existed = existsSync(directory);
    try {
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      const nativeHome = this.nativeHome(harness);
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
        files,
        links: sharedSessions ? sharedLinks(harness, nativeHome) : [],
      };
    } catch (error) {
      if (!persistent || !existed) {
        rmSync(directory, { recursive: true, force: true });
      }
      throw error;
    }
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

function sharedLinks(harness: RunnableHarnessId, home: string): RunPlanLink[] {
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

  const links = [
    directoryLink('sessions', home),
    directoryLink('archived_sessions', home),
    fileLink('history.jsonl', home),
    fileLink('session_index.jsonl', home),
  ];
  // SQLite databases and their future WAL/SHM siblings must stay in the same shared home;
  // linking only the main db would let a private WAL diverge from the shared index.
  const databases = existsSync(home)
    ? readdirSync(home, { withFileTypes: true }).filter(
        (entry) => entry.isFile() && /\.sqlite3?$/.test(entry.name),
      )
    : [];
  for (const entry of databases) {
    for (const suffix of ['', '-wal', '-shm']) {
      links.push(fileLink(`${entry.name}${suffix}`, home));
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
