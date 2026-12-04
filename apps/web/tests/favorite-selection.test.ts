import { expect, test } from '@rstest/core';
import { favoriteSelection } from '@/lib/favorite-selection';
import { favoriteFixture, harnessFixture, profileFixture } from './support';

test('a same-name unlinked profile is reused instead of creating a numbered copy', () => {
  const favorite = favoriteFixture('daily', 'model');
  const harness = harnessFixture({
    id: 'pi',
    profiles: [profileFixture({ harness: 'pi', name: 'daily' })],
  });

  expect(favoriteSelection(favorite, harness, undefined)).toMatchObject({
    harness: 'pi',
    existing: true,
    profile: 'daily',
  });
});
