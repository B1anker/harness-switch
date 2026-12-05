import { spawn } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { constants as osConstants } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import {
  RUN_DIRECTORY_TOKEN,
  type RunPlan,
  type RunPlanLink,
} from '@seaveyon/harness-switch-shared';
import { daemonDataDir } from '../daemon';
import { CliError } from './args';
import { cliText } from './i18n';

type Spawn = typeof spawn;

export type MaterializedRunPlan = {
  plan: RunPlan;
  /** Set only for a directory this CLI invocation created itself. */
  createdDirectory: string | undefined;
};

/** Materializes only the private launch home, then hands the terminal to the native CLI. */
export async function executeRunPlan(
  plan: RunPlan,
  childArgs: string[],
  spawnProcess: Spawn = spawn,
): Promise<number> {
  let createdDirectory: string | undefined;
  try {
    const materialized = materializeRunPlan(plan);
    createdDirectory = materialized.createdDirectory;
    const active = materialized.plan;
    const env = { ...process.env };
    for (const name of active.unsetEnv) {
      delete env[name];
    }
    Object.assign(env, active.env);
    const child = spawnProcess(active.command, [...active.args, ...childArgs], {
      cwd: process.cwd(),
      env,
      stdio: 'inherit',
    });
    return await new Promise<number>((resolveExit, reject) => {
      child.once('error', (error) => {
        reject(new CliError(cliText('cli.error.launchFailed', { reason: error.message })));
      });
      child.once('exit', (code, signal) => {
        if (code !== null) {
          resolveExit(code);
          return;
        }
        resolveExit(128 + (signal ? osConstants.signals[signal] || 0 : 0));
      });
    });
  } finally {
    if (createdDirectory) {
      rmSync(createdDirectory, { recursive: true, force: true });
    }
  }
}

/** Exported separately so launch tests can inspect a locally materialized plan. */
export function materializeRunPlan(plan: RunPlan): MaterializedRunPlan {
  const oneShot = !plan.persistent;
  const directory = oneShot ? createLaunchDirectory(plan.harness) : plan.directory;
  const active = withLaunchDirectory(plan, directory);
  try {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    for (const link of active.links) {
      materializeLink(directory, link);
    }
    for (const file of active.files) {
      const destination = join(directory, file.relativePath);
      const temporary = `${destination}.${process.pid}.tmp`;
      writeFileSync(temporary, file.content, { encoding: 'utf8', mode: 0o600 });
      renameSync(temporary, destination);
      try {
        chmodSync(destination, 0o600);
      } catch {
        // Windows has no POSIX permission bits; its user profile ACL is the boundary.
      }
    }
    return { plan: active, createdDirectory: oneShot ? directory : undefined };
  } catch (error) {
    if (oneShot) {
      rmSync(directory, { recursive: true, force: true });
    }
    throw error;
  }
}

function createLaunchDirectory(harness: string): string {
  const root = join(daemonDataDir(), 'launches');
  mkdirSync(root, { recursive: true, mode: 0o700 });
  return mkdtempSync(join(root, `${harness}-`));
}

function withLaunchDirectory(plan: RunPlan, directory: string): RunPlan {
  const replace = (value: string) => value.replaceAll(RUN_DIRECTORY_TOKEN, directory);
  return {
    ...plan,
    directory,
    args: plan.args.map(replace),
    env: Object.fromEntries(Object.entries(plan.env).map(([key, value]) => [key, replace(value)])),
    files: plan.files.map((file) => ({ ...file, content: replace(file.content) })),
  };
}

function materializeLink(directory: string, link: RunPlanLink): void {
  if (link.ensureTarget) {
    mkdirSync(link.target, { recursive: true, mode: 0o700 });
  } else {
    mkdirSync(dirname(link.target), { recursive: true, mode: 0o700 });
  }
  const destination = join(directory, link.relativePath);
  if (!existsSync(destination) && !isSymlink(destination)) {
    symlinkSync(link.target, destination, link.kind === 'directory' ? 'junction' : 'file');
    return;
  }

  const stat = lstatSync(destination);
  if (
    stat.isSymbolicLink() &&
    resolve(dirname(destination), readlinkSync(destination)) === resolve(link.target)
  ) {
    return;
  }
  // Never replace a real session directory or file: its contents are not ours to delete.
  throw new CliError(cliText('cli.error.launchEntryConflict', { path: destination }));
}

function isSymlink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}
