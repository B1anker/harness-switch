import { expect, rs, test } from '@rstest/core';
import type { FavoriteConnection, FavoriteInput } from '@seaveyon/harness-switch-shared';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { ConnectionCard } from '@/components/model-favorites/connection-card';
import { FavoriteEditor } from '@/components/model-favorites/editor';
import { useAppStore } from '@/stores/app-store';
import {
  favoriteFixture,
  providerFixture,
  renderWithI18n,
  setStoreState,
  stubFetch,
} from './support';

function setup() {
  const connection = favoriteFixture('test', 'manual/model').connections[0]!;
  connection.providerId = 'openrouter';
  connection.endpointKey = 'main';
  setStoreState({ providers: [providerFixture()] });
  return connection;
}

test('multi-model picker refreshes a cached remote catalog without replacing selected models', async () => {
  const connection = setup();
  const onModelsChange = rs.fn();
  setStoreState({
    favoriteCatalogs: { 'openrouter/main': { ok: true, models: ['cached/model'] } },
  });
  const requests: unknown[] = [];
  stubFetch((_url, init) => {
    requests.push(JSON.parse(init.body as string));
    // The refreshed catalog still lists the selected model, so the selection itself
    // has nothing stale to prune.
    return { result: { ok: true, models: ['remote/one', 'remote/two', 'manual/model'] } };
  });
  renderWithI18n(
    <ConnectionCard
      connection={connection}
      models={[connection]}
      index={0}
      disabled={false}
      onChange={() => undefined}
      onModelsChange={onModelsChange}
      onRemove={() => undefined}
    />,
  );
  expect(requests).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: '刷新模型列表' }));
  await screen.findByText(/目录中有 3 个模型/);
  expect(requests).toEqual([{ endpoint: 'main', completion: false }]);
  expect(onModelsChange).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('combobox', { name: '模型（可多选）' }));
  expect(await screen.findByRole('option', { name: 'remote/one' })).toBeVisible();
  expect(screen.getByRole('option', { name: 'remote/two' })).toBeVisible();
  expect(screen.getByRole('option', { name: connection.requestModelId })).toBeVisible();
  expect(screen.queryByRole('option', { name: 'cached/model' })).toBeNull();
  fireEvent.click(screen.getByRole('option', { name: 'remote/two' }));
  expect(onModelsChange).toHaveBeenCalledWith([connection.requestModelId, 'remote/two']);
});

test('StrictMode cleanup does not leave the catalog loading after the next request succeeds', async () => {
  const connection = setup();
  const signals: AbortSignal[] = [];
  stubFetch((_url, init) => {
    const signal = init.signal!;
    signals.push(signal);
    if (signals.length === 1) {
      return new Promise((_resolve, reject) =>
        signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), {
          once: true,
        }),
      );
    }
    return { result: { ok: true, models: ['loaded/model'] } };
  });
  renderWithI18n(
    <ConnectionCard
      connection={connection}
      index={0}
      disabled={false}
      onChange={() => undefined}
      onRemove={() => undefined}
    />,
    { reactStrictMode: true },
  );
  await screen.findByText(/目录中有 1 个模型/);
  expect(signals).toHaveLength(2);
  expect(signals[0]!.aborted).toBe(true);
  expect(screen.queryByText('正在获取模型列表…')).toBeNull();
});

test('a stalled catalog times out and can be retried while manual model input remains available', async () => {
  rs.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const connection = setup();
    let attempts = 0;
    stubFetch((_url, init) => {
      if (++attempts === 1) {
        return new Promise((_resolve, reject) =>
          init.signal!.addEventListener(
            'abort',
            () => reject(new DOMException('Aborted', 'AbortError')),
            { once: true },
          ),
        );
      }
      return { result: { ok: true, models: ['retry/model'] } };
    });
    renderWithI18n(
      <ConnectionCard
        connection={connection}
        index={0}
        disabled={false}
        onChange={() => undefined}
        onRemove={() => undefined}
      />,
    );
    expect(screen.getByText('正在获取模型列表…')).toBeInTheDocument();
    await act(async () => {
      await rs.advanceTimersByTimeAsync(25_000);
    });
    expect(screen.queryByText('正在获取模型列表…')).toBeNull();
    expect(screen.getByText('暂时无法获取列表，可手动输入模型 ID。')).toBeVisible();
    expect(screen.getByRole('combobox', { name: /^模型(?:（可多选）)?$/ })).toBeEnabled();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '重试' }));
    });
    expect(screen.getByText(/目录中有 1 个模型/)).toBeVisible();
    expect(attempts).toBe(2);
  } finally {
    rs.useRealTimers();
  }
});

test('switching to a cached route cancels the pending request and ignores its late response', async () => {
  const connection = setup();
  let finish!: (value: unknown) => void;
  let signal: AbortSignal | undefined;
  stubFetch((_url, init) => {
    signal = init.signal!;
    return new Promise((resolve) => {
      finish = resolve;
    });
  });
  setStoreState({
    favoriteCatalogs: { 'openrouter/second': { ok: true, models: ['cached/model'] } },
  });
  const { rerender } = renderWithI18n(
    <ConnectionCard
      connection={connection}
      index={0}
      disabled={false}
      onChange={() => undefined}
      onRemove={() => undefined}
    />,
  );
  rerender(
    <ConnectionCard
      connection={{ ...connection, endpointKey: 'second' }}
      index={0}
      disabled={false}
      onChange={() => undefined}
      onRemove={() => undefined}
    />,
  );
  await waitFor(() => expect(screen.queryByText('正在获取模型列表…')).toBeNull());
  expect(signal!.aborted).toBe(true);
  await act(async () => finish({ result: { ok: true, models: ['stale/model'] } }));
  expect(useAppStore.getState().favoriteCatalogs['openrouter/main']).toBeUndefined();
  expect(screen.getByText(/目录中有 1 个模型/)).toBeVisible();
});

function multiSelectFixture() {
  const kept = favoriteFixture('test', 'manual/model').connections[0]!;
  kept.providerId = 'openrouter';
  kept.endpointKey = 'main';
  const stale = {
    ...kept,
    id: '00000000-0000-4000-8000-000000000022',
    groupId: kept.id,
    requestModelId: 'stale/model',
  };
  setStoreState({ providers: [providerFixture()] });
  return { kept, stale };
}

function renderMultiSelect(
  models: FavoriteConnection[],
  onModelsChange: (models: string[]) => void,
) {
  const kept = models[0]!;
  return renderWithI18n(
    <ConnectionCard
      connection={kept}
      models={models}
      index={0}
      disabled={false}
      onChange={() => undefined}
      onModelsChange={onModelsChange}
      onRemove={() => undefined}
    />,
  );
}

test('a manual refresh prunes selected models the refreshed catalog no longer lists', async () => {
  const { kept, stale } = multiSelectFixture();
  const onModelsChange = rs.fn();
  stubFetch(() => ({ result: { ok: true, models: ['remote/one', 'manual/model'] } }));
  const { unmount } = renderMultiSelect([kept, stale], onModelsChange);
  // The mount auto-load lands first; on its own it must leave the selection alone.
  await screen.findByText(/目录中有 2 个模型/);
  expect(onModelsChange).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '刷新模型列表' }));
  await waitFor(() => expect(onModelsChange).toHaveBeenCalledWith(['manual/model']));
  expect(onModelsChange).toHaveBeenCalledTimes(1);
  unmount();
});

test('a manual refresh with an explicitly empty catalog clears the selection', async () => {
  const { kept } = multiSelectFixture();
  setStoreState({
    favoriteCatalogs: { 'openrouter/main': { ok: true, models: ['manual/model'] } },
  });
  const onModelsChange = rs.fn();
  stubFetch(() => ({ result: { ok: true, models: [] } }));
  renderMultiSelect([kept], onModelsChange);
  fireEvent.click(screen.getByRole('button', { name: '刷新模型列表' }));
  await screen.findByText('暂无可用目录，仍可手动输入模型 ID。');
  expect(onModelsChange).toHaveBeenCalledWith([]);
});

test('a full-page catalog may be truncated, so the refresh leaves the selection untouched', async () => {
  const { kept } = multiSelectFixture();
  setStoreState({
    favoriteCatalogs: { 'openrouter/main': { ok: true, models: ['manual/model'] } },
  });
  const onModelsChange = rs.fn();
  stubFetch(() => ({
    result: { ok: true, models: Array.from({ length: 1000 }, (_, index) => `m${index}`) },
  }));
  renderMultiSelect([kept], onModelsChange);
  fireEvent.click(screen.getByRole('button', { name: '刷新模型列表' }));
  await screen.findByText(/目录中有 1000 个模型/);
  expect(onModelsChange).not.toHaveBeenCalled();
});

test('a failed refresh leaves the selection untouched', async () => {
  const { kept } = multiSelectFixture();
  setStoreState({
    favoriteCatalogs: { 'openrouter/main': { ok: true, models: ['manual/model'] } },
  });
  const onModelsChange = rs.fn();
  stubFetch(() => ({ result: { ok: false, code: 'probe.timeout' } }));
  renderMultiSelect([kept], onModelsChange);
  fireEvent.click(screen.getByRole('button', { name: '刷新模型列表' }));
  await screen.findByText(/可手动输入/);
  expect(onModelsChange).not.toHaveBeenCalled();
});

test('a late response from a superseded refresh does not prune the selection', async () => {
  const { kept } = multiSelectFixture();
  setStoreState({
    favoriteCatalogs: { 'openrouter/second': { ok: true, models: ['cached/model'] } },
  });
  let finish!: (value: unknown) => void;
  stubFetch(() => {
    return new Promise((resolve) => {
      finish = resolve;
    });
  });
  const onModelsChange = rs.fn();
  const { rerender } = renderMultiSelect([kept], onModelsChange);
  rerender(
    <ConnectionCard
      connection={{ ...kept, endpointKey: 'second' }}
      models={[kept]}
      index={0}
      disabled={false}
      onChange={() => undefined}
      onModelsChange={onModelsChange}
      onRemove={() => undefined}
    />,
  );
  await waitFor(() => expect(screen.queryByText('正在获取模型列表…')).toBeNull());
  await act(async () => finish({ result: { ok: true, models: ['stale/model'] } }));
  expect(onModelsChange).not.toHaveBeenCalled();
});

test('a model added while the refresh is in flight survives the prune', async () => {
  const { kept } = multiSelectFixture();
  setStoreState({
    favoriteCatalogs: { 'openrouter/main': { ok: true, models: ['manual/model'] } },
  });
  let finish!: (value: unknown) => void;
  stubFetch(() => {
    return new Promise((resolve) => {
      finish = resolve;
    });
  });
  const onModelsChange = rs.fn();
  const added = {
    ...kept,
    id: '00000000-0000-4000-8000-000000000033',
    groupId: kept.id,
    requestModelId: 'added/model',
  };
  const { rerender } = renderMultiSelect([kept], onModelsChange);
  fireEvent.click(screen.getByRole('button', { name: '刷新模型列表' }));
  rerender(
    <ConnectionCard
      connection={kept}
      models={[kept, added]}
      index={0}
      disabled={false}
      onChange={() => undefined}
      onModelsChange={onModelsChange}
      onRemove={() => undefined}
    />,
  );
  await act(async () => finish({ result: { ok: true, models: ['added/model'] } }));
  // The selection read at landing time includes the mid-flight addition; a prune
  // against the click-time selection would have produced [] instead.
  expect(onModelsChange).toHaveBeenCalledWith(['added/model']);
});

test('the pruned selection is what the editor saves', async () => {
  const favorite = favoriteFixture('test', 'manual/model');
  favorite.connections[0]!.providerId = 'openrouter';
  favorite.connections[0]!.endpointKey = 'main';
  favorite.connections.push({
    ...favorite.connections[0]!,
    id: '00000000-0000-4000-8000-000000000022',
    groupId: favorite.connections[0]!.id,
    requestModelId: 'stale/model',
  });
  const saves: FavoriteInput[] = [];
  setStoreState({
    providers: [providerFixture()],
    saveFavorite: async (input) => {
      saves.push(input);
      return favorite;
    },
  });
  stubFetch(() => ({ result: { ok: true, models: ['remote/one', 'manual/model'] } }));
  renderWithI18n(<FavoriteEditor initialDraft={favorite} onClose={() => undefined} />);
  await screen.findByText(/目录中有 2 个模型/);
  expect(screen.getByRole('button', { name: /展开或收起连接/ })).toHaveTextContent('2 个模型');
  fireEvent.click(screen.getByRole('button', { name: '刷新模型列表' }));
  await waitFor(() =>
    expect(screen.getByRole('button', { name: /展开或收起连接/ })).toHaveTextContent('1 个模型'),
  );
  expect(screen.queryByText('stale/model')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '保存模板' }));
  await waitFor(() => expect(saves).toHaveLength(1));
  expect(saves[0]!.connections.map((connection) => connection.requestModelId)).toEqual([
    'manual/model',
  ]);
});
