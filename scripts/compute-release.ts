// Computes the next version and the release notes for the publish workflow; the
// Compute and Release steps share this one script. semantic-release runs in
// dry-run mode with only the commit analyzer and the notes generator, so it can
// never write to the repository. Its logging is routed to stderr because the
// Compute step captures this script's stdout as the version:
//
//   version=$(bun scripts/compute-release.ts "$notes_file")
//
// stdout is exactly the version when there is something to release (the notes
// are written to the given file), and exactly empty when there is not. A
// non-zero exit means the computation itself failed.

import { writeFileSync } from 'node:fs';

export type ReleasePlan =
  | { action: 'release'; version: string; notes: string }
  | { action: 'nothing' };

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

async function main(): Promise<number> {
  const [output] = process.argv.slice(2);
  if (!output) {
    console.error('usage: bun scripts/compute-release.ts <notes-file>');
    return 2;
  }

  let plan: ReleasePlan;
  try {
    plan = await computeRelease();
  } catch (error) {
    console.error(`compute-release: ${error instanceof Error ? error.message : error}`);
    return 1;
  }
  if (plan.action === 'nothing') {
    console.error('compute-release: no releasable content; the run will skip');
    return 0;
  }
  writeFileSync(output, plan.notes);
  console.error(`compute-release: next release ${plan.version}, notes written to ${output}`);
  console.log(plan.version);
  return 0;
}

if (import.meta.main) {
  process.exit(await main());
}
