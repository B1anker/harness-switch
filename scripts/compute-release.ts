// Computes the next version and the release notes for the publish workflow and
// owns the whole run-mode decision, so no step of the workflow ever parses
// semantic-release output or log text. semantic-release and the notes generator
// run in dry-run mode with only the commit analyzer and the notes generator, so
// nothing here can write to the repository.
//
// Run modes, in decision order:
// - resume:   HEAD carries an exact version tag (v${version}, pointing at
//             HEAD). The commit was already published; this run only repairs
//             its tag/Release. Checked first, because it is safe even when main
//             has moved on — unlike a fresh release, it cannot mislabel code.
// - compute:  HEAD is origin/main; a dry-run decides release vs nothing.
// - superseded: HEAD is an ancestor of origin/main (back-to-back merges); the
//             newer commit's run publishes these changes, so this is a green
//             skip with a warning annotation.
// - diverged: anything else is a failure.
//
// The Compute step captures this script's stdout as the version, so logging
// goes to stderr and stdout is exactly the version when there is something to
// release (notes are written to the given file) and exactly empty otherwise.
// In resume mode it also records `resume=true` in GITHUB_OUTPUT when running
// inside Actions, which makes the Publish step verify the npm source instead
// of publishing.

import { appendFileSync, writeFileSync } from 'node:fs';
import * as repo from './repo-state';

export type ReleasePlan =
  | { action: 'release'; version: string; notes: string }
  | { action: 'nothing' };

export type ReleaseMode = 'resume' | 'compute' | 'superseded' | 'diverged';

// Resume mode wins over the superseded skip: republishing notes for an already
// tagged commit is safe no matter how far main has moved.
export function decideRelease(state: {
  versionTag: string | null;
  headSha: string;
  mainSha: string;
  headIsAncestor: boolean;
}): ReleaseMode {
  if (state.versionTag) {
    return 'resume';
  }
  if (state.headSha === state.mainSha) {
    return 'compute';
  }
  if (state.headIsAncestor) {
    return 'superseded';
  }
  return 'diverged';
}

// Maps a semantic-release result onto the two outcomes the workflow cares
// about. Exported pure so the tests can cover the mapping without a repo.
export function planRelease(
  result: { nextRelease?: { version?: unknown; notes?: unknown } | null } | null | undefined,
): ReleasePlan {
  const next = result?.nextRelease;
  if (!next || typeof next.version !== 'string') {
    return { action: 'nothing' };
  }
  return {
    action: 'release',
    version: next.version,
    notes: typeof next.notes === 'string' ? next.notes : '',
  };
}

// Imported lazily so tests can substitute the module with bun's mock.module.
export async function computeRelease(): Promise<ReleasePlan> {
  const semanticRelease = (await import('semantic-release')).default;
  let result: Awaited<ReturnType<typeof semanticRelease>>;
  try {
    result = await semanticRelease(
      { dryRun: true },
      { cwd: process.cwd(), env: process.env, stdout: process.stderr, stderr: process.stderr },
    );
  } catch (error) {
    throw new Error(`semantic-release failed: ${error instanceof Error ? error.message : error}`, {
      cause: error,
    });
  }
  return planRelease(result);
}

function versionFromTag(tag: string): string {
  const version = /^v(\d+\.\d+\.\d+(?:[-+][\w.+-]+)?)$/.exec(tag)?.[1];
  if (!version) {
    throw new Error(`tag ${tag} does not match the tagFormat v\${version}`);
  }
  return version;
}

// Regenerates the notes for a tagged-but-possibly-unreleased commit with the
// same notes generator and the same commit range the first release used
// (previous version tag .. this tag), so repaired releases carry identical
// notes.
export async function resumeRelease(tag: string): Promise<ReleasePlan> {
  const version = versionFromTag(tag);
  const previousTag = repo.previousVersionTag(tag);
  const head = repo.commitShaOf(tag);
  const from = previousTag ? repo.commitShaOf(previousTag) : null;
  const commits = await repo.loadCommits(from, head);
  const { generateNotes } = await import('@semantic-release/release-notes-generator');
  const notes = await generateNotes(
    {},
    {
      commits,
      lastRelease: previousTag
        ? { version: versionFromTag(previousTag), gitTag: previousTag, gitHead: from }
        : {},
      nextRelease: { version, gitTag: tag, gitHead: head },
      options: { repositoryUrl: repo.repositoryUrl() },
      cwd: process.cwd(),
    },
  );
  return { action: 'release', version, notes: notes ?? '' };
}

async function main(): Promise<number> {
  const [output] = process.argv.slice(2);
  if (!output) {
    console.error('usage: bun scripts/compute-release.ts <notes-file>');
    return 2;
  }

  const state = {
    versionTag: repo.versionTagOnHead(),
    headSha: repo.headSha(),
    mainSha: repo.mainSha(),
    headIsAncestor: repo.headIsAncestorOfMain(),
  };
  const mode = decideRelease(state);
  if (mode === 'diverged') {
    console.error(
      `::error::HEAD ${state.headSha} is not origin/main (${state.mainSha}) and not one of its ancestors; refusing to release from a diverged checkout`,
    );
    return 1;
  }
  if (mode === 'superseded') {
    console.error(
      `::warning::commit ${state.headSha} has been superseded by ${state.mainSha} on main; this run releases nothing and the newer commit's run carries these changes`,
    );
    return 0;
  }

  let plan: ReleasePlan;
  try {
    plan = mode === 'resume' ? await resumeRelease(state.versionTag!) : await computeRelease();
  } catch (error) {
    console.error(`compute-release: ${error instanceof Error ? error.message : error}`);
    return 1;
  }
  if (plan.action === 'nothing') {
    console.error('compute-release: no releasable content; the run will skip');
    return 0;
  }
  writeFileSync(output, plan.notes);
  console.error(
    `compute-release: next release ${plan.version} (${mode} mode), notes written to ${output}`,
  );
  console.log(plan.version);
  const githubOutput = process.env.GITHUB_OUTPUT;
  if (mode === 'resume' && githubOutput) {
    appendFileSync(githubOutput, 'resume=true\n');
  }
  return 0;
}

if (import.meta.main) {
  process.exit(await main());
}
