import { accessSync, constants, statSync } from 'node:fs';
import { delimiter, join } from 'node:path';

/** What cmd.exe treats as runnable when `PATHEXT` is unset. */
const DEFAULT_PATHEXT = '.COM;.EXE;.BAT;.CMD';
const CMD_META = /([()\][%!^"`<>&|;, *?])/g;
const NPM_SHIM = /node_modules[\\/]\.bin[\\/][^\\/]+\.cmd$/i;

export type CommandInvocation = {
  file: string;
  args: string[];
  /** The arguments already form a Windows command line; spawn must pass them verbatim. */
  verbatim?: boolean;
};

/**
 * Resolves `bin` against the current `PATH`. Windows decides what is runnable by suffix
 * (`PATHEXT`), POSIX by the execute bit. No shell is involved, so doctor, the auto-update
 * runner and isolated launches all answer the same question.
 */
export function resolveOnPath(bin: string): string | undefined {
  const names =
    process.platform === 'win32' && !/\.[a-z0-9]+$/i.test(bin)
      ? [...pathext().map((ext) => bin + ext), bin]
      : [bin];
  for (const rawDir of (process.env.PATH ?? '').split(delimiter)) {
    const dir = rawDir.trim().replace(/^"(.*)"$/, '$1');
    if (dir === '') {
      continue;
    }
    for (const name of names) {
      const candidate = join(dir, name);
      try {
        if (!statSync(candidate).isFile()) {
          continue;
        }
        if (process.platform !== 'win32') {
          accessSync(candidate, constants.X_OK);
        }
        return candidate;
      } catch {
        // Absent, or present without the execute bit: keep looking.
      }
    }
  }
  return undefined;
}

/** Whether `bin` resolves on the current `PATH`. */
export function commandOnPath(bin: string): boolean {
  return resolveOnPath(bin) !== undefined;
}

/**
 * How to spawn a command on this platform. On Windows an npm or Bun global install is a
 * `.cmd` shim, which CreateProcess cannot start directly; those go through `cmd.exe` with
 * every argument escaped for its parser. Elsewhere the command is passed through as-is so
 * the caller's own spawn options stay untouched.
 */
export function commandInvocation(command: string, args: string[]): CommandInvocation {
  if (process.platform !== 'win32') {
    return { file: command, args };
  }
  const resolved = resolveOnPath(command) ?? command;
  if (!/\.(?:cmd|bat)$/i.test(resolved)) {
    return { file: resolved, args };
  }
  const doubleEscape = NPM_SHIM.test(resolved);
  const line = [
    escapeCmdCommand(resolved),
    ...args.map((arg) => escapeCmdArgument(arg, doubleEscape)),
  ].join(' ');
  return {
    file: process.env.ComSpec || 'cmd.exe',
    args: ['/d', '/s', '/c', `"${line}"`],
    verbatim: true,
  };
}

function pathext(): string[] {
  return (process.env.PATHEXT || DEFAULT_PATHEXT)
    .split(';')
    .map((ext) => ext.trim())
    .filter(Boolean);
}

function escapeCmdCommand(command: string): string {
  return command.replace(CMD_META, '^$1');
}

/**
 * Quotes one argument for cmd.exe's parser (the algorithm from https://qntm.org/cmd):
 * backslashes before a quote or the closing quote double up, then every cmd
 * metacharacter gains a caret. A `.cmd` shim strips one round of carets itself, so its
 * arguments get a second round.
 */
function escapeCmdArgument(arg: string, doubleEscape: boolean): string {
  let escaped = arg.replace(/(?=(\\+?)?)\1"/g, '$1$1\\"').replace(/(?=(\\+?)?)\1$/, '$1$1');
  escaped = `"${escaped}"`.replace(CMD_META, '^$1');
  return doubleEscape ? escaped.replace(CMD_META, '^$1') : escaped;
}
