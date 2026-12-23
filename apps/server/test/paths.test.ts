import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { isInside } from '../src/common/paths';
import { POSIX } from './support';

describe('path containment', () => {
  test('accepts the root itself and descendants, refuses siblings with a shared prefix', () => {
    const root = join('/tmp', 'home');
    expect(isInside(root, root)).toBe(true);
    expect(isInside(root, join(root, 'child', 'file.json'))).toBe(true);
    expect(isInside(root, join('/tmp', 'home-other', 'file.json'))).toBe(false);
    expect(isInside(root, '/tmp')).toBe(false);
  });

  test.skipIf(POSIX)('compares Windows paths case-insensitively', () => {
    expect(isInside('C:\\Users\\Ada', 'c:\\users\\ada\\.claude\\settings.json')).toBe(true);
    expect(isInside('C:\\Users\\Ada', 'C:\\Users\\Ada2\\settings.json')).toBe(false);
  });
});
