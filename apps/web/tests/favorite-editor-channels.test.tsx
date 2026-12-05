import { expect, test } from '@rstest/core';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { FavoriteEditor } from '@/components/model-favorites/editor';
import { providerFixture, renderWithI18n, setStoreState, stubStoreActions } from './support';

const KIMI = 'Kimi（月之暗面）';

/** The entry the stubbed creator files, shaped like what the Kimi preset asked for. */
function createdKimi() {
  return providerFixture({
    id: 'kimi',
    name: KIMI,
    endpoints: [
      { key: 'openai', label: '', baseUrl: 'https://api.moonshot.cn/v1' },
      { key: 'anthropic', label: '', baseUrl: 'https://api.moonshot.cn/anthropic' },
    ],
  });
}

/** Stubs the creator so the test sees the request and the draft sees the new entry. */
function stubCreator(created: unknown[][]): void {
  setStoreState({
    providers: [],
    providersLoading: false,
    providersError: null,
    loadProviders: async () => {},
    probeDraft: async () => ({ ok: false, models: [] }),
    createProvider: async (...args: unknown[]) => {
      created.push(args);
      const entry = createdKimi();
      setStoreState({ providers: [entry] });
      return entry;
    },
  });
  stubStoreActions(['saveFavorite', 'loadFavoriteCatalog']);
}

/** Opens the in-place creator from `button`, fills it from the Kimi preset and saves. */
async function createKimiFrom(button: HTMLElement, created: unknown[][]): Promise<void> {
  fireEvent.click(button);
  const creator = await screen.findByRole('dialog', { name: '新建供应商' });
  fireEvent.click(within(creator).getByRole('button', { name: KIMI }));
  fireEvent.change(within(creator).getByLabelText('API Key'), { target: { value: 'sk-kimi' } });
  // The preset files both protocols; the channel connects through the Anthropic one.
  const connect = within(creator).getByRole('combobox', { name: '选择工具连接方式' });
  fireEvent.pointerDown(connect, { button: 0, pointerType: 'mouse' });
  fireEvent.click(await screen.findByRole('option', { name: /Anthropic Messages/ }));
  fireEvent.click(within(creator).getByRole('button', { name: '新增供应商' }));
  await waitFor(() => expect(created).toHaveLength(1));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '新建供应商' })).toBeNull());
}

test('a blank template starts with an add-channel empty state, not an empty card', () => {
  setStoreState({ providers: [providerFixture()] });
  renderWithI18n(<FavoriteEditor onClose={() => undefined} />);
  expect(screen.queryByRole('combobox', { name: '服务商账号' })).toBeNull();
  expect(
    screen.getByText('还没有渠道。添加一个供应商渠道，或先保存为待连接模板。'),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '添加模型连接' }));
  expect(screen.getByRole('combobox', { name: '服务商账号' })).toBeInTheDocument();
});

test('an empty vault creates the provider in place and binds the new entry to a new channel', async () => {
  const created: unknown[][] = [];
  stubCreator(created);
  const actions = stubStoreActions(['saveFavorite', 'loadFavoriteCatalog']);
  renderWithI18n(<FavoriteEditor onClose={() => undefined} />);

  await createKimiFrom(screen.getByRole('button', { name: '+ 新建供应商…' }), created);

  expect(created[0]?.[0]).toEqual({
    name: KIMI,
    apiKey: 'sk-kimi',
    notes: undefined,
    endpoints: [
      { key: 'openai', label: '', baseUrl: 'https://api.moonshot.cn/v1' },
      { key: 'anthropic', label: '', baseUrl: 'https://api.moonshot.cn/anthropic' },
    ],
  });
  // Nobody has to reopen a dropdown and look for what was just made.
  const account = screen.getByRole('combobox', { name: '服务商账号' });
  expect(account).toHaveTextContent(`${KIMI} · anthropic`);

  fireEvent.click(screen.getByRole('combobox', { name: /^模型(?:（可多选）)?$/ }));
  const search = screen.getByRole('combobox', { name: '搜索或输入模型 ID' });
  fireEvent.change(search, { target: { value: 'kimi-k2.5' } });
  fireEvent.keyDown(search, { key: 'Enter', code: 'Enter', keyCode: 13 });
  fireEvent.click(screen.getByRole('button', { name: '保存模板' }));
  await waitFor(() => expect(actions.saveFavorite).toHaveLength(1));
  // The protocol is the one the chosen endpoint speaks, not the picker's standing default.
  expect(actions.saveFavorite[0]?.[0]).toMatchObject({
    connections: [
      {
        providerId: 'kimi',
        endpointKey: 'anthropic',
        protocol: 'anthropic-messages',
        protocols: ['anthropic-messages'],
        requestModelId: 'kimi-k2.5',
      },
    ],
  });
});

test('a channel card creates its provider in place and keeps the channel it was opened from', async () => {
  const created: unknown[][] = [];
  stubCreator(created);
  renderWithI18n(<FavoriteEditor onClose={() => undefined} />);
  fireEvent.click(screen.getByRole('button', { name: '添加模型连接' }));

  // The empty state is gone, so the card's own entry is the only one left.
  expect(screen.getAllByRole('button', { name: '+ 新建供应商…' })).toHaveLength(1);
  await createKimiFrom(screen.getByRole('button', { name: '+ 新建供应商…' }), created);

  // Still one channel, now bound, rather than the blank one plus a second.
  const accounts = screen.getAllByRole('combobox', { name: '服务商账号' });
  expect(accounts).toHaveLength(1);
  expect(accounts[0]).toHaveTextContent(`${KIMI} · anthropic`);
});
