import { randomUUID } from 'node:crypto';
import { expect, test } from '@rstest/core';
import type {
  ToolModelsPreview,
  ToolModelsRequest,
  ToolModelsState,
} from '@seaveyon/harness-switch-shared';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { ToolModelsDialog } from '@/components/tool-models-dialog';
import { useAppStore } from '@/stores/app-store';
import {
  favoriteFixture,
  harnessFixture,
  profileFixture,
  providerFixture,
  renderWithI18n,
  setStoreState,
  stubFetch,
} from './support';

test('a preview response arriving after editing is discarded', async () => {
  let finish!: (body: unknown) => void;
  stubFetch(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const request: ToolModelsRequest = {
    expectedRevision: 0,
    draft: { items: [], defaultItemId: null },
  };
  const pending = useAppStore.getState().previewToolModels('kimi', request);
  useAppStore.getState().clearToolModelsPreview();
  finish({ data: { id: 'stale', items: [], removed: [], defaultItemId: null, files: [] } });
  await pending;
  expect(useAppStore.getState().toolModelsPreview).toBeNull();
});

const EMPTY_STATE: ToolModelsState = {
  revision: 0,
  draft: { items: [], defaultItemId: null },
  applied: [],
};

function piCollectionSetup(state: Partial<ToolModelsState> = {}) {
  const favorite = favoriteFixture('daily', 'vendor/main');
  const profile = profileFixture({ harness: 'pi', name: 'standalone', model: 'vendor/raw' });
  setStoreState({
    favorites: [favorite],
    providers: [
      providerFixture({
        id: 'vault',
        name: 'Shared account',
        endpoints: [{ key: 'api', label: '', baseUrl: 'https://example.com/v1' }],
      }),
    ],
    harnesses: [harnessFixture({ id: 'pi', profiles: [profile] })],
    toolModels: [{ harness: 'pi', state: { ...EMPTY_STATE, ...state } }],
  });
  const previews: ToolModelsRequest[] = [];
  setStoreState({
    loadProviders: async () => undefined,
    loadToolModels: async () => undefined,
    previewToolModels: async (_harness, request) => {
      previews.push(request);
      setStoreState({
        toolModelsPreview: previewFor(request),
      });
    },
  });
  renderWithI18n(<ToolModelsDialog harness="pi" onClose={() => undefined} />);
  return { favorite, previews };
}

function previewFor(request: ToolModelsRequest): ToolModelsPreview {
  return {
    id: randomUUID(),
    items: [],
    removed: [],
    defaultItemId: request.draft.defaultItemId,
    defaultAction: request.draft.items.length ? 'select' : 'clear',
    files: [],
  };
}

test('pi collection merges template and standalone sources and requires a replacement default', async () => {
  const { favorite, previews } = piCollectionSetup();
  fireEvent.click(screen.getByRole('checkbox', { name: /daily · route/ }));
  fireEvent.click(screen.getByRole('checkbox', { name: /普通档案 · standalone/ }));
  fireEvent.click(screen.getByRole('combobox', { name: '应用后的默认模型' }));
  const options = await screen.findAllByRole('option');
  fireEvent.click(options[0]!);
  fireEvent.click(screen.getByRole('checkbox', { name: /daily · route/ }));
  expect(screen.getByRole('button', { name: '预览应用' })).toBeDisabled();
  fireEvent.click(screen.getByRole('combobox', { name: '应用后的默认模型' }));
  fireEvent.click(await screen.findByRole('option', { name: /standalone/ }));
  fireEvent.click(screen.getByRole('button', { name: '预览应用' }));
  await waitFor(() => expect(previews).toHaveLength(1));
  expect(previews[0]!.draft.items).toHaveLength(1);
  expect(previews[0]!.draft.items[0]!.source).toEqual({ kind: 'profile', name: 'standalone' });
  expect(previews[0]!.draft.defaultItemId).toBe(previews[0]!.draft.items[0]!.id);
  expect(favorite.connections).toHaveLength(1);
});

test('pi collection allows an empty draft and explains the default cleanup', async () => {
  const { previews } = piCollectionSetup();
  fireEvent.click(screen.getByRole('checkbox', { name: /daily · route/ }));
  fireEvent.click(screen.getByRole('button', { name: '清空集合' }));
  fireEvent.click(screen.getByRole('button', { name: '预览应用' }));
  await waitFor(() => expect(previews).toHaveLength(1));
  expect(previews[0]!.draft).toEqual({ items: [], defaultItemId: null });
  expect(screen.getByText('清除指向集合的默认模型，其他默认项保持不变。')).toBeInTheDocument();
});

test('stepping back from a preview keeps the edits that produced it', async () => {
  const { previews } = piCollectionSetup();
  fireEvent.click(screen.getByRole('checkbox', { name: /daily · route/ }));
  fireEvent.click(screen.getByRole('button', { name: '预览应用' }));
  await waitFor(() => expect(previews).toHaveLength(1));
  fireEvent.click(screen.getByRole('button', { name: /返回选择/ }));
  expect(screen.getByRole('checkbox', { name: /daily · route/ })).toBeChecked();
  expect(screen.getByRole('button', { name: '预览应用' })).toBeEnabled();
  expect(useAppStore.getState().toolModelsPreview).toBeNull();
});

test('sources name their account and endpoint so alike models stay apart', () => {
  piCollectionSetup();
  const template = screen.getByRole('checkbox', { name: /daily · route/ }).closest('label')!;
  expect(template).toHaveTextContent('Shared account · example.com');
  const standalone = screen
    .getByRole('checkbox', { name: /普通档案 · standalone/ })
    .closest('label')!;
  expect(standalone).toHaveTextContent('api.example.com');
});

test('applied items are marked and the startup model is reported wherever it points', () => {
  const item = { id: randomUUID(), profile: 'daily' };
  piCollectionSetup({
    applied: [item],
    nativeStatus: 'drifted',
    currentDefault: { kind: 'external', providerId: 'openai', modelId: 'gpt-external' },
    draft: {
      items: [
        {
          id: item.id,
          source: {
            kind: 'favorite',
            favoriteId: '00000000-0000-4000-8000-000000000001',
            connectionId: '00000000-0000-4000-8000-000000000002',
          },
          factOverrides: {},
          preferenceOverrides: {},
        },
      ],
      defaultItemId: item.id,
    },
  });
  expect(screen.getByText('已应用')).toBeInTheDocument();
  expect(screen.getByText('当前启动模型不在集合内：openai / gpt-external')).toBeInTheDocument();
  expect(screen.getByText('工具中的模型配置已发生变化，请预览差异后再应用。')).toBeInTheDocument();
});

test('a draft item whose source is gone stays listed and can be removed on its own', async () => {
  const stale = {
    id: randomUUID(),
    source: {
      kind: 'favorite' as const,
      favoriteId: randomUUID(),
      connectionId: randomUUID(),
    },
    factOverrides: {},
    preferenceOverrides: {},
  };
  const kept = {
    id: randomUUID(),
    source: { kind: 'profile' as const, name: 'standalone' },
    factOverrides: {},
    preferenceOverrides: {},
  };
  const { previews } = piCollectionSetup({
    revision: 3,
    draft: { items: [kept, stale], defaultItemId: stale.id },
  });
  const staleRow = screen.getByRole('checkbox', { name: '模板或连接已不存在' });
  expect(staleRow).toBeChecked();
  expect(staleRow.closest('label')).toHaveTextContent('来源已不存在，取消勾选即可从草稿移除。');

  // Unchecking is the only way to let it go; the rest of the draft stays as it was.
  fireEvent.click(staleRow);
  expect(screen.queryByRole('checkbox', { name: '模板或连接已不存在' })).toBeNull();
  expect(screen.getByRole('checkbox', { name: /普通档案 · standalone/ })).toBeChecked();
  expect(screen.getByRole('button', { name: '预览应用' })).toBeDisabled();
  fireEvent.click(screen.getByRole('combobox', { name: '应用后的默认模型' }));
  fireEvent.click(await screen.findByRole('option', { name: /standalone/ }));
  fireEvent.click(screen.getByRole('button', { name: '预览应用' }));
  await waitFor(() => expect(previews).toHaveLength(1));
  expect(previews[0]).toMatchObject({
    expectedRevision: 3,
    draft: { items: [kept], defaultItemId: kept.id },
  });
});
