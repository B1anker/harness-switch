import { describe, expect, mock, test } from 'bun:test';
import { decideRelease, planRelease, type ReleasePlan } from './compute-release';
import { pickVersionTag } from './repo-state';

const RELEASE = {
  nextRelease: { version: '0.33.0', notes: '### Bug Fixes\n\n* something' },
} as const;

const MAIN = 'a'.repeat(40);
const HEAD = 'b'.repeat(40);
const FROM = 'c'.repeat(40);
const COMMITS = [{ hash: HEAD, message: 'fix: x', gitTags: '' }];

describe('planRelease', () => {
  test('maps a nextRelease to a release plan', () => {
    expect(planRelease(RELEASE)).toEqual({
      action: 'release',
      version: '0.33.0',
      notes: RELEASE.nextRelease.notes,
    });
  });

  test('falls back to empty notes when semantic-release omits them', () => {
    expect(planRelease({ nextRelease: { version: '1.2.3' } })).toEqual({
      action: 'release',
      version: '1.2.3',
      notes: '',
    });
  });

  test('maps every shape of "nothing to release" to the nothing plan', () => {
    const nothing: ReleasePlan = { action: 'nothing' };
    expect(planRelease(null)).toEqual(nothing);
    expect(planRelease(undefined)).toEqual(nothing);
    expect(planRelease({})).toEqual(nothing);
    expect(planRelease({ nextRelease: null })).toEqual(nothing);
    expect(planRelease({ nextRelease: { version: 42 } })).toEqual(nothing);
  });
});

describe('decideRelease', () => {
  test('a version tag on HEAD is a resume run even when main moved on — it wins over the superseded skip', () => {
    expect(
      decideRelease({ versionTag: 'v0.32.0', headSha: HEAD, mainSha: MAIN, headIsAncestor: true }),
    ).toBe('resume');
  });

  test('a version tag on HEAD at the tip of main is still a resume run', () => {
    expect(
      decideRelease({ versionTag: 'v0.32.0', headSha: MAIN, mainSha: MAIN, headIsAncestor: false }),
    ).toBe('resume');
  });

  test('no tag at the tip of main computes normally', () => {
    expect(
      decideRelease({ versionTag: null, headSha: MAIN, mainSha: MAIN, headIsAncestor: false }),
    ).toBe('compute');
  });

  test('no tag behind main is the superseded skip', () => {
    expect(
      decideRelease({ versionTag: null, headSha: HEAD, mainSha: MAIN, headIsAncestor: true }),
    ).toBe('superseded');
  });

  test('a diverged checkout without a tag fails', () => {
    expect(
      decideRelease({ versionTag: null, headSha: HEAD, mainSha: MAIN, headIsAncestor: false }),
    ).toBe('diverged');
  });
});

describe('pickVersionTag', () => {
  test('takes the highest version among the tags pointing at one commit', () => {
    expect(pickVersionTag(['v0.2.0', 'v0.10.0', 'v0.9.1'])).toBe('v0.10.0');
  });

  test('ignores tags that do not follow the v${version} format', () => {
    expect(pickVersionTag(['nightly', 'vX', 'release-1'])).toBeNull();
    expect(pickVersionTag(['v0.32.0-rc.1', 'notes'])).toBe('v0.32.0-rc.1');
  });

  test('returns null when nothing points at HEAD', () => {
    expect(pickVersionTag([])).toBeNull();
  });
});

describe('resumeRelease', () => {
  test('re-derives the version from the tag and feeds the generator the same range a first release used', async () => {
    let captured: Record<string, unknown> | undefined;
    stubRepo({ previousVersionTag: () => 'v0.31.0' });
    mockNotes((_config, context) => {
      captured = context as unknown as Record<string, unknown>;
      return `notes:${context.lastRelease.gitTag}..${context.nextRelease.gitTag}`;
    });
    const { resumeRelease: mocked } = await import('./compute-release');
    const plan = await mocked('v0.32.0');
    expect(plan).toEqual({ action: 'release', version: '0.32.0', notes: 'notes:v0.31.0..v0.32.0' });
    expect(captured?.lastRelease).toEqual({ version: '0.31.0', gitTag: 'v0.31.0', gitHead: FROM });
    expect(captured?.nextRelease).toEqual({ version: '0.32.0', gitTag: 'v0.32.0', gitHead: HEAD });
    expect(captured?.commits).toEqual(COMMITS);
    expect(captured?.options).toEqual({
      repositoryUrl: 'https://github.com/B1anker/harness-switch',
    });
  });

  test('treats a missing previous tag like a first release', async () => {
    stubRepo({ previousVersionTag: () => null });
    mockNotes(() => 'first-notes');
    const { resumeRelease: mocked } = await import('./compute-release');
    expect(await mocked('v1.0.0')).toEqual({
      action: 'release',
      version: '1.0.0',
      notes: 'first-notes',
    });
  });

  function stubRepo(overrides: { previousVersionTag: () => string | null }) {
    mock.module('./repo-state', () => ({
      previousVersionTag: overrides.previousVersionTag,
      commitShaOf: (ref: string) => (ref === 'v0.31.0' ? FROM : HEAD),
      loadCommits: async () => COMMITS,
      repositoryUrl: () => 'https://github.com/B1anker/harness-switch',
    }));
  }
});

function mockNotes(
  generate: (
    config: unknown,
    context: { lastRelease: { gitTag: string }; nextRelease: { gitTag: string } },
  ) => string,
) {
  mock.module('@semantic-release/release-notes-generator', () => ({
    generateNotes: async (config: unknown, context: Parameters<typeof generate>[1]) =>
      generate(config, context),
  }));
}

describe('computeRelease', () => {
  test('propagates a release plan from semantic-release', async () => {
    mock.module('semantic-release', () => ({ default: async () => RELEASE }));
    const { computeRelease: mocked } = await import('./compute-release');
    expect(await mocked()).toEqual({
      action: 'release',
      version: '0.33.0',
      notes: RELEASE.nextRelease.notes,
    });
  });

  test('maps a falsy semantic-release result to nothing', async () => {
    mock.module('semantic-release', () => ({ default: async () => null }));
    const { computeRelease: mocked } = await import('./compute-release');
    expect(await mocked()).toEqual({ action: 'nothing' });
  });

  test('surfaces a semantic-release throw as the computation failure', async () => {
    mock.module('semantic-release', () => ({
      default: async () => {
        throw new Error('EGITNOPERMISSION');
      },
    }));
    const { computeRelease: mocked } = await import('./compute-release');
    try {
      await mocked();
      throw new Error('expected computeRelease to reject');
    } catch (error) {
      expect((error as Error).message).toContain('EGITNOPERMISSION');
    }
  });
});
