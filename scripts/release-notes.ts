// Generates the GitHub release body with the same plugins that compute the
// version, without letting semantic-release write anything: the workflow's
// release step tags the checked-out commit itself and creates the release from
// this notes file. semantic-release is run in dry-run mode, so no tag, release
// or commit can come out of this script.

import { writeFileSync } from 'node:fs';
import semanticRelease from 'semantic-release';

async function main(): Promise<number> {
  const [version, output] = process.argv.slice(2);
  if (!version || !output) {
    console.error('usage: bun scripts/release-notes.ts <version> <output-file>');
    return 2;
  }

  let result: Awaited<ReturnType<typeof semanticRelease>>;
  try {
    result = await semanticRelease({ dryRun: true }, { cwd: process.cwd(), env: process.env });
  } catch (error) {
    console.error(
      `release-notes: semantic-release failed: ${error instanceof Error ? error.message : error}`,
    );
    return 1;
  }
  if (!result?.nextRelease) {
    console.error(
      'release-notes: semantic-release computed no release (no releasable commits, or the branch check skipped the run) — see the log above',
    );
    return 1;
  }
  const next = result.nextRelease;
  if (next.version !== version) {
    console.error(
      `release-notes: computed version ${next.version} differs from the requested ${version}; refusing to publish notes that do not match the published tarball`,
    );
    return 1;
  }
  writeFileSync(output, next.notes ?? '');
  console.log(`release-notes: wrote notes for ${next.version} to ${output}`);
  return 0;
}

if (import.meta.main) {
  process.exit(await main());
}
