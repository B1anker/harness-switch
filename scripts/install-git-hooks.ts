import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = join(import.meta.dir, '..');
const hooksDir = resolveHooksDir();
if (!hooksDir) {
  process.exit(0);
}
mkdirSync(hooksDir, { recursive: true });

const source = join(root, '.githooks/pre-commit');
const dest = join(hooksDir, 'pre-commit');
copyFileSync(source, dest);
chmodSync(dest, 0o755);
chmodSync(source, 0o755);

/**
 * A linked worktree has a `.git` file pointing at the main repository, so its hooks live
 * in the common git dir rather than beside the checkout. Ask git where they belong
 * instead of assuming `.git` is a directory.
 */
function resolveHooksDir(): string | undefined {
  try {
    const out = execFileSync('git', ['rev-parse', '--git-path', 'hooks'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (out) {
      return resolve(root, out);
    }
  } catch {
    // No git on PATH: fall back to a plain repository layout below.
  }
  const gitDir = join(root, '.git');
  try {
    return existsSync(gitDir) && statSync(gitDir).isDirectory() ? join(gitDir, 'hooks') : undefined;
  } catch {
    return undefined;
  }
}
