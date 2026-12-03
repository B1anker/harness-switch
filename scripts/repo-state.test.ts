import { describe, expect, mock, test } from 'bun:test';

describe('loadCommits', () => {
  test('injects the same parser field mappings semantic-release does, or the commits lose hash and message', async () => {
    // compute-release.test.ts substitutes ./repo-state in the shared module
    // registry; the query keeps this import outside that substitution.
    const fields: Record<string, unknown> = {};
    mock.module('git-log-parser', () => ({
      default: { fields, parse: () => ({}) as NodeJS.ReadableStream },
    }));
    mock.module('get-stream', () => ({ default: { array: async () => [] } }));
    const { loadCommits } = await import('./repo-state?under-test');
    expect(await loadCommits('aaa', 'bbb')).toEqual([]);
    expect(fields).toEqual({
      hash: 'H',
      message: 'B',
      gitTags: 'd',
      committerDate: { key: 'ci', type: Date },
    });
  });
});
