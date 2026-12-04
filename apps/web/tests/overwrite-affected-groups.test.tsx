import { expect, rs, test } from '@rstest/core';
import type { OverwriteAffected } from '@seaveyon/harness-switch-shared';
import { screen } from '@testing-library/react';
import { AffectedRows } from '@/components/model-favorites/overwrite-dialog/affected-rows';
import { favoriteFixture, renderWithI18n } from './support';

function collectionRow(itemId: string, model: string): OverwriteAffected {
  return {
    harness: 'kimi',
    itemId,
    collectionId: '10000000-0000-4000-8000-000000000000',
    inUse: true,
    collectionManaged: true,
    from: {
      connectionId: `old-${model}`,
      providerId: 'provider',
      endpointKey: 'api',
      requestModelId: model,
    },
    resolution: 'none',
  };
}

function profileRow(profile: string): OverwriteAffected {
  return {
    harness: 'kimi',
    profile,
    inUse: false,
    collectionManaged: false,
    from: {
      connectionId: `old-${profile}`,
      providerId: 'provider',
      endpointKey: 'api',
      requestModelId: profile,
    },
    resolution: 'none',
  };
}

test('overwrite groups model remaps into one binding and keeps ordinary profiles separate', () => {
  const favorite = favoriteFixture('Daily template', 'model-old');
  renderWithI18n(
    <AffectedRows
      rows={[
        collectionRow('00000000-0000-4000-8000-000000000001', 'model-one'),
        collectionRow('00000000-0000-4000-8000-000000000002', 'model-two'),
        profileRow('ordinary-one'),
        profileRow('ordinary-two'),
      ]}
      draft={favorite}
      decisions={new Map()}
      candidates={() => []}
      decide={rs.fn()}
      consent={rs.fn()}
      items={[]}
      busy={false}
    />,
  );

  expect(screen.getAllByRole('rowgroup')).toHaveLength(3);
  expect(screen.getByRole('rowgroup', { name: /Daily template/ })).toBeVisible();
  expect(screen.getByText('多模型配置 · 2 个模型')).toBeVisible();
  expect(screen.getByRole('rowgroup', { name: /ordinary-one/ })).toBeVisible();
  expect(screen.getByRole('rowgroup', { name: /ordinary-two/ })).toBeVisible();
});
