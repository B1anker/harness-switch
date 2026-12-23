import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { commandInvocation, commandOnPath, resolveOnPath } from '../src/common/executable';
import { POSIX } from './support';

let dir: string;
let previousPath: string | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'hsw-exe-'));
  previousPath = process.env.PATH;
  process.env.PATH = dir;
});

afterEach(() => {
  process.env.PATH = previousPath;
  rmSync(dir, { recursive: true, force: true });
});

describe('executable lookup', () => {
  test('resolves a runnable command on PATH and ignores a missing one', () => {
    const file = join(dir, process.platform === 'win32' ? 'tool.cmd' : 'tool');
    writeFileSync(file, process.platform === 'win32' ? '@exit /b 0\r\n' : '#!/bin/sh\nexit 0\n');
    if (POSIX) {
      chmodSync(file, 0o755);
    }

    const found = resolveOnPath('tool');
    // PATHEXT is conventionally upper-case, so Windows reports the suffix that way.
    expect(POSIX ? found : found?.toLowerCase()).toBe(POSIX ? file : file.toLowerCase());
    expect(commandOnPath('tool')).toBe(true);
    expect(resolveOnPath('missing')).toBeUndefined();
    expect(commandOnPath('missing')).toBe(false);
  });

  test.skipIf(!POSIX)('POSIX requires the execute bit', () => {
    writeFileSync(join(dir, 'tool'), '#!/bin/sh\nexit 0\n', { mode: 0o644 });
    expect(resolveOnPath('tool')).toBeUndefined();
  });
});

describe('command invocation', () => {
  test.skipIf(POSIX)('runs a Windows cmd shim through cmd.exe and preserves every argument', () => {
    const printer = join(dir, 'print.mjs');
    writeFileSync(printer, 'process.stdout.write(JSON.stringify(process.argv.slice(2)))\n');
    const shim = join(dir, 'tool.cmd');
    writeFileSync(shim, `@echo off\r\n"${process.execPath}" "${printer}" %*\r\n`);
    const args = ['plain', '--flag', 'hello world', 'a&b', 'a|b', 'say "hi"', '%PATH%', 'trail\\'];

    const invocation = commandInvocation('tool', args);
    expect(invocation.file).toBe(process.env.ComSpec || 'cmd.exe');
    expect(invocation.verbatim).toBe(true);
    expect(invocation.args.slice(0, 3)).toEqual(['/d', '/s', '/c']);
    const result = spawnSync(invocation.file, invocation.args, {
      encoding: 'utf8',
      windowsVerbatimArguments: invocation.verbatim,
    });
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout) as string[]).toEqual(args);
  });

  test('passes a POSIX command and its arguments through unchanged', () => {
    const args = ['--model', 'name with space', 'quote"inside'];
    expect(commandInvocation('claude', args)).toEqual({ file: 'claude', args });
  });
});
