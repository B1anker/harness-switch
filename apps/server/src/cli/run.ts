import { spawn } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readlinkSync,
  rmSync,
  statSync,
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
import { commandInvocation } from '../common/executable';
import { renameReplacing } from '../common/rename';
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
    const invocation = commandInvocation(active.command, [...active.args, ...childArgs]);
    const child = spawnProcess(invocation.file, invocation.args, {
      cwd: process.cwd(),
      env,
      stdio: 'inherit',
      ...(invocation.verbatim ? { windowsVerbatimArguments: true } : {}),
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
      renameReplacing(temporary, destination);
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
  if (linkExists(destination)) {
    if (pointsAt(destination, link)) {
      return;
    }
    // Never replace a real session directory or file: its contents are not ours to delete.
    throw new CliError(cliText('cli.error.launchEntryConflict', { path: destination }));
  }
  if (link.kind === 'directory') {
    // Junctions need no elevation on Windows; POSIX ignores the type hint.
    symlinkSync(link.target, destination, process.platform === 'win32' ? 'junction' : 'dir');
    return;
  }
  linkFile(link.target, destination);
}

function linkExists(path: string): boolean {
  return existsSync(path) || isSymlink(path);
}

/** Whether an entry already at `destination` is our link to the planned target. */
function pointsAt(destination: string, link: RunPlanLink): boolean {
  if (isSymlink(destination)) {
    const target = resolve(dirname(destination), readlinkSync(destination));
    return samePath(target, resolve(link.target));
  }
  if (process.platform !== 'win32' || link.kind !== 'file') {
    return false;
  }
  // The unprivileged Windows fallback is a hard link: same file, different name.
  try {
    const found = statSync(destination, { bigint: true });
    const target = statSync(link.target, { bigint: true });
    return (
      found.isFile() && target.isFile() && found.dev === target.dev && found.ino === target.ino
    );
  } catch {
    return false;
  }
}

function samePath(left: string, right: string): boolean {
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
}

/**
 * Links a file in the private launch home to its native counterpart. POSIX and
 * privileged Windows use a symlink, which may dangle until the tool writes through it.
 * An unprivileged Windows account cannot create file symlinks, so it gets a hard link:
 * same file, written in place by SQLite and the session indexes. A target that does not
 * exist yet is created empty first, since a hard link cannot dangle.
 */
function linkFile(target: string, destination: string): void {
  if (process.platform !== 'win32') {
    symlinkSync(target, destination, 'file');
    return;
  }
  try {
    symlinkSync(target, destination, 'file');
    return;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'EPERM' && code !== 'EACCES' && code !== 'ENOSYS') {
      throw error;
    }
  }
  ensurePlaceholder(target);
  linkSync(target, destination);
}

function ensurePlaceholder(target: string): void {
  if (existsSync(target)) {
    return;
  }
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
  try {
    writeFileSync(target, '', { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
      throw error;
    }
  }
}

function isSymlink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}
