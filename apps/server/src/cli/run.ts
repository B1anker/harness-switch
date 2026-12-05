import { spawn } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { constants as osConstants } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { RunPlan, RunPlanLink } from '@seaveyon/harness-switch-shared';
import { CliError } from './args';
import { cliText } from './i18n';

type Spawn = typeof spawn;

/** Materializes only the private launch home, then hands the terminal to the native CLI. */
export async function executeRunPlan(
  plan: RunPlan,
  childArgs: string[],
  spawnProcess: Spawn = spawn,
): Promise<number> {
  try {
    materializeRunPlan(plan);
    const child = spawnProcess(plan.command, [...plan.args, ...childArgs], {
      cwd: process.cwd(),
      env: { ...process.env, ...plan.env },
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
    if (!plan.persistent) {
      rmSync(plan.directory, { recursive: true, force: true });
    }
  }
}

/** Exported separately so launch tests can verify links and permissions without a child. */
export function materializeRunPlan(plan: RunPlan): void {
  mkdirSync(plan.directory, { recursive: true, mode: 0o700 });
  for (const link of plan.links) {
    materializeLink(plan.directory, link);
  }
  for (const file of plan.files) {
    const destination = join(plan.directory, file.relativePath);
    const temporary = `${destination}.${process.pid}.tmp`;
    writeFileSync(temporary, file.content, { encoding: 'utf8', mode: 0o600 });
    renameSync(temporary, destination);
    try {
      chmodSync(destination, 0o600);
    } catch {
      // Windows has no POSIX permission bits; its user profile ACL is the boundary.
    }
  }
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
