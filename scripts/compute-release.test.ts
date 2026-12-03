import { describe, expect, mock, test } from 'bun:test';
import { planRelease, type ReleasePlan } from './compute-release';

const RELEASE = {
  nextRelease: { version: '0.33.0', notes: '### Bug Fixes\n\n* something' },
} as const;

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
