import { expect, rs, test } from '@rstest/core';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { HarnessCard } from '@/components/harness-card';
import { ModelSelectionGroups } from '@/components/model-favorites/editor/model-selection-groups';
import { profileGroups } from '@/lib/profile-groups';
import {
  favoriteFixture,
  harnessFixture,
  profileFixture,
  renderWithI18n,
  setStoreState,
  stubStoreActions,
} from './support';

test('group check-all selects only the visible models in that group', () => {
  const first = favoriteFixture('daily', 'model-one').connections[0]!;
  const connections = [
    { ...first, id: 'one', groupId: 'group-a', label: 'Group A' },
    { ...first, id: 'two', groupId: 'group-a', label: 'Group A', requestModelId: 'model-two' },
    { ...first, id: 'three', groupId: 'group-b', label: 'Group B', requestModelId: 'model-three' },
  ];
  const onChange = rs.fn();
  function Harness({ initial }: { initial: string[] }) {
    const [selectedIds, setSelectedIds] = useState(initial);
    return (
      <ModelSelectionGroups
        connections={connections}
        selectedIds={selectedIds}
        onChange={(ids) => {
          onChange(ids);
          setSelectedIds(ids);
        }}
      />
    );
  }
  renderWithI18n(<Harness initial={['one', 'three']} />);
  fireEvent.click(screen.getByRole('button', { name: /Group A/ }));
  // Partial → full for the group, then full → empty; other groups stay untouched.
  fireEvent.click(screen.getByRole('checkbox', { name: '全选' }));
  expect(onChange).toHaveBeenLastCalledWith(['one', 'three', 'two']);
  fireEvent.click(screen.getByRole('checkbox', { name: '全选' }));
  expect(onChange).toHaveBeenLastCalledWith(['three']);
  fireEvent.change(screen.getByRole('textbox', { name: '搜索连接或模型' }), {
    target: { value: 'model-two' },
  });
  fireEvent.click(screen.getByRole('checkbox', { name: '全选' }));
  expect(onChange).toHaveBeenLastCalledWith(['three', 'two']);
  expect(screen.queryByRole('checkbox', { name: 'model-one' })).toBeNull();
});

test.each([{ id: 'kimi' as const }, { id: 'dsh' as const }])(
  '%s presents one template configuration with multiple selectable models',
  async ({ id }) => {
    const favorite = favoriteFixture('Daily template', 'model-one');
    const itemIds = [
      '00000000-0000-4000-8000-000000000001',
      '00000000-0000-4000-8000-000000000002',
    ];
    const profile = profileFixture({
      harness: id,
      name: 'Daily template',
      toolModelId: favorite.id,
      toolModelItemId: itemIds[1],
      toolModelOptions: ['model-one', 'model-two'].map((model, index) => ({
        id: itemIds[index]!,
        name: `channel · ${model}`,
        model,
        baseUrl: 'https://example.com/v1',
        providerId: 'provider',
        providerEndpoint: 'api',
      })),
      model: 'model-two',
      modelFavorite: {
        favoriteId: favorite.id,
        connectionId: favorite.connections[0]!.id,
        appliedRevision: 1,
        projectionVersion: 1,
        baseline: {
          harness: id,
          model: 'model-two',
          providerId: '',
          providerEndpoint: '',
          extras: {},
        },
        collectionOverrides: { factOverrides: {}, preferenceOverrides: {} },
      },
    });
    const harness = harnessFixture({
      id,
      profiles: [profile],
      official: undefined,
      active: {
        name: 'Daily template',
        toolModelId: favorite.id,
        toolModelItemId: itemIds[1],
        baseUrl: profile.baseUrl,
        model: 'model-two',
      },
    });
    expect(profileGroups(harness)).toHaveLength(1);
    expect(profileGroups(harness)[0]!.selected.model).toBe('model-two');
    expect(profileGroups(harnessFixture({ profiles: [profile] }))).toHaveLength(1);
    setStoreState({ favorites: [favorite] });
    const actions = stubStoreActions(['activateProfile']);
    renderWithI18n(
      <HarnessCard
        harness={harness}
        onAdd={() => undefined}
        onEdit={() => undefined}
        onOpenTemplate={() => undefined}
      />,
    );
    expect(screen.getByText('Daily template')).toBeVisible();
    expect(screen.getByText('多模型配置 · 2 个模型')).toBeVisible();
    expect(
      screen.queryByRole('button', { name: '编辑 Daily template · channel · model-one' }),
    ).toBeNull();
    fireEvent.click(screen.getByRole('combobox', { name: '启动默认模型' }));
    expect(screen.getByRole('option', { name: 'model-one' })).toBeVisible();
    expect(screen.getByRole('option', { name: 'model-two' })).toBeVisible();
    expect(screen.queryByText(/channel · model-one/)).toBeNull();
    fireEvent.click(screen.getByRole('option', { name: 'model-one' }));
    await waitFor(() =>
      expect(actions.activateProfile).toEqual([[id, 'Daily template', itemIds[0]]]),
    );
  },
);
