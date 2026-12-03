// Git and repository queries for the release scripts, kept in one module so
// tests can substitute it with bun's mock.module and never touch a real repo.

import { spawnSync } from 'node:child_process';

const VERSION_TAG = /^v\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/;

export type RawCommit = { hash?: string; message: string; gitTags: string; [key: string]: unknown };

function git(...args: string[]): string {
  const result = spawnSync('git', args, { cwd: process.cwd(), encoding: 'utf8' });
  if (result.error || result.status !== 0) {
    const reason = result.error ?? result.stderr;
    throw new Error(`git ${args.join(' ')} failed: ${reason}`);
  }
  return result.stdout.trim();
}

export function headSha(): string {
  return git('rev-parse', 'HEAD');
}

export function mainSha(): string {
  return git('rev-parse', 'origin/main');
}

function numericParts(tag: string): number[] {
  return tag
    .slice(1)
    .split(/[-+]/)[0]!
    .split('.')
    .map((n) => Number.parseInt(n, 10));
}

// Compares v-prefixed semver tags so that with several version tags on one
// commit the newest wins.
export function compareVersionTags(a: string, b: string): number {
  const aParts = numericParts(a);
  const bParts = numericParts(b);
  for (let i = 0; i < 3; i += 1) {
    if (aParts[i] !== bParts[i]) {
      return (aParts[i] ?? 0) - (bParts[i] ?? 0);
    }
  }
  return a < b ? -1 : a > b ? 1 : 0;
}

// Picks the version tag pointing at HEAD, following the .releaserc tag format
// (v${version}); anything else is ignored, and none returns null.
export function pickVersionTag(tags: string[]): string | null {
  const versionTags = tags.filter((tag) => VERSION_TAG.test(tag));
  if (versionTags.length === 0) {
    return null;
  }
  return versionTags.toSorted(compareVersionTags)[versionTags.length - 1]!;
}

export function versionTagOnHead(): string | null {
  return pickVersionTag(
    git('tag', '--list', 'v*', '--points-at', 'HEAD').split('\n').filter(Boolean),
  );
}

// True when HEAD is an ancestor of origin/main, false when it is not, and a
// thrown error for anything git could not answer.
export function headIsAncestorOfMain(): boolean {
  const result = spawnSync('git', ['merge-base', '--is-ancestor', 'HEAD', 'origin/main'], {
    cwd: process.cwd(),
    encoding: 'utf8',
  });
  if (result.status === 0) {
    return true;
  }
  if (result.status === 1) {
    return false;
  }
  throw new Error(`git merge-base --is-ancestor failed: ${result.error ?? result.stderr}`);
}

// The newest version tag reachable from the parent of `tag` — the release that
// immediately preceded it. --tags is required because this repo's tags are
// lightweight; describe reports "cannot describe" when none is found.
export function previousVersionTag(tag: string): string | null {
  const result = spawnSync(
    'git',
    ['describe', '--tags', '--match', 'v[0-9]*', '--abbrev=0', `${tag}^{commit}^`],
    {
      cwd: process.cwd(),
      encoding: 'utf8',
    },
  );
  if (result.status === 0) {
    return result.stdout.trim();
  }
  if (
    /cannot describe|no tags can describe|no annotated tags|no names found/i.test(
      result.stderr ?? '',
    )
  ) {
    return null;
  }
  throw new Error(`git describe failed: ${result.error ?? result.stderr}`);
}

export function commitShaOf(ref: string): string {
  return git('rev-parse', `${ref}^{commit}`);
}

// The git remote without embedded credentials, so they can never reach the
// release notes' commit links.
export function repositoryUrl(): string {
  return git('remote', 'get-url', 'origin').replace(/^https?:\/\/[^/@]+@/, '');
}

// The same git log shape semantic-release feeds its plugins, so regenerated
// notes are byte-identical to first-release notes.
export async function loadCommits(from: string | null, to: string): Promise<RawCommit[]> {
  const gitLogParser: {
    fields: Record<string, unknown>;
    parse: (fields: Record<string, unknown>, opts: unknown) => NodeJS.ReadableStream;
  } = (await import('git-log-parser')).default;
  // semantic-release (lib/git.js) injects these mappings into the parser's
  // shared field registry before parsing; without them the commits carry no
  // hash or message and the notes would come out empty.
  Object.assign(gitLogParser.fields, {
    hash: 'H',
    message: 'B',
    gitTags: 'd',
    committerDate: { key: 'ci', type: Date },
  });
  const getStream: {
    array: (stream: NodeJS.ReadableStream) => Promise<Array<Record<string, unknown>>>;
  } = (await import('get-stream')).default;
  const commits = await getStream.array(
    gitLogParser.parse(
      { _: `${from ? `${from}..` : ''}${to}` },
      { cwd: process.cwd(), env: process.env },
    ),
  );
  return commits.map(({ message, gitTags, ...commit }) => ({
    ...commit,
    message: String(message).trim(),
    gitTags: String(gitTags).trim(),
  }));
}
