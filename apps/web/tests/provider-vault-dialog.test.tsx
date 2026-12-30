import { expect, test } from '@rstest/core';
import type {
  HarnessSummary,
  ModelFavoriteLink,
  ProviderPublic,
} from '@seaveyon/harness-switch-shared';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ProviderVaultDialog } from '@/components/provider-vault-dialog';
import { ApiError } from '@/lib/api';
import type { FavoriteListItem } from '@/stores/slices/model-favorites';
import {
  favoriteFixture,
  harnessFixture,
  profileFixture,
  providerFixture,
  setStoreState,
} from './support';

type Recorded = {
  created: unknown[][];
  updated: unknown[][];
  deleted: string[];
  loads: number[];
  revealed: string[];
};

function setup(
  providers: ProviderPublic[],
  usage: { favorites?: FavoriteListItem[] | null; harnesses?: HarnessSummary[] } = {},
): Recorded {
  const recorded: Recorded = { created: [], updated: [], deleted: [], loads: [], revealed: [] };
  setStoreState({
    providers,
    providersLoading: false,
    providersError: null,
    loadProviders: async () => {
      recorded.loads.push(1);
    },
    loadFavorites: async () => {},
    loadHarnesses: async () => {},
    favorites: usage.favorites ?? null,
    harnesses: usage.harnesses ?? [],
    createProvider: async (...args: unknown[]) => {
      recorded.created.push(args);
      return providers[0] ?? providerFixture();
    },
    updateProvider: async (...args: unknown[]) => {
      recorded.updated.push(args);
      return { provider: providers[0] ?? providerFixture(), warnings: [] };
    },
    deleteProvider: async (id: string) => {
      recorded.deleted.push(id);
    },
    revealProvider: async (id: string) => {
      recorded.revealed.push(id);
      return { apiKey: 'sk-secret' };
    },
  });
  return recorded;
}

function renderDialog() {
  render(<ProviderVaultDialog open onOpenChange={() => {}} />);
}

function openCreate() {
  fireEvent.click(screen.getByRole('button', { name: '新增供应商' }));
}

/** A template whose channel points at the fixture entry's `main` endpoint. */
function templateOnEntry(name: string): FavoriteListItem {
  const favorite = favoriteFixture(name, 'model');
  favorite.connections[0]!.providerId = 'openrouter';
  favorite.connections[0]!.endpointKey = 'main';
  return favorite;
}

/** A profile bound to the fixture entry, owned by `favorite` when one is given. */
function profileOnEntry(favorite?: FavoriteListItem): HarnessSummary {
  return harnessFixture({
    profiles: [
      profileFixture({
        name: 'relay',
        providerId: 'openrouter',
        providerEndpoint: 'main',
        // Only the id is read; the rest of the link is the server's bookkeeping.
        ...(favorite ? { modelFavorite: { favoriteId: favorite.id } as ModelFavoriteLink } : {}),
      }),
    ],
  });
}

test('lists every entry with its metadata and never leaks a key', () => {
  setup([providerFixture()]);
  renderDialog();

  expect(screen.getByText('OpenRouter')).toBeInTheDocument();
  expect(screen.getByText('密钥已配置')).toBeInTheDocument();
  expect(screen.getByText('main')).toBeInTheDocument();
  expect(screen.getByText('https://openrouter.ai/api/v1')).toBeInTheDocument();
  expect(screen.queryByText(/sk-/)).toBeNull();
});

test('shows the empty state when the vault has no entries', () => {
  setup([]);
  renderDialog();

  expect(screen.getByText(/还没有供应商/)).toBeInTheDocument();
});

test('creating an entry submits name, key and endpoints', async () => {
  const recorded = setup([]);
  renderDialog();

  openCreate();
  fireEvent.change(screen.getByLabelText('名称'), { target: { value: 'DeepSeek' } });
  fireEvent.change(screen.getByLabelText('API Key'), { target: { value: 'sk-vault' } });
  fireEvent.click(screen.getByRole('button', { name: '添加 endpoint' }));
  fireEvent.change(screen.getByLabelText('Endpoint 1 名称'), { target: { value: 'main' } });
  fireEvent.change(screen.getByLabelText('Endpoint 1 Base URL'), {
    target: { value: 'https://api.deepseek.com/v1' },
  });
  fireEvent.click(screen.getByRole('button', { name: '新增供应商' }));

  await waitFor(() => expect(recorded.created).toHaveLength(1));
  expect(recorded.created[0]?.[0]).toEqual({
    name: 'DeepSeek',
    apiKey: 'sk-vault',
    notes: undefined,
    endpoints: [{ key: 'main', label: '', baseUrl: 'https://api.deepseek.com/v1' }],
  });
  expect(screen.getByText(/已新增供应商/)).toBeInTheDocument();
});

test('a preset fills in its name and every endpoint, and the key link follows the pick', () => {
  setup([]);
  renderDialog();
  openCreate();

  fireEvent.click(screen.getByRole('button', { name: 'Kimi（月之暗面）' }));
  expect(screen.getByLabelText('名称')).toHaveValue('Kimi（月之暗面）');
  expect(screen.getByLabelText('Endpoint 1 名称')).toHaveValue('openai');
  expect(screen.getByLabelText('Endpoint 1 Base URL')).toHaveValue('https://api.moonshot.cn/v1');
  expect(screen.getByLabelText('Endpoint 2 名称')).toHaveValue('anthropic');
  expect(screen.getByLabelText('Endpoint 2 Base URL')).toHaveValue(
    'https://api.moonshot.cn/anthropic',
  );
  expect(screen.getByRole('button', { name: 'Kimi（月之暗面）' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  expect(screen.getByRole('link', { name: /获取 API Key/ })).toHaveAttribute(
    'href',
    'https://platform.kimi.com/docs/get-api-key',
  );

  // The next pick replaces a name the preset gave, and swaps the endpoints with it.
  fireEvent.click(screen.getByRole('button', { name: 'DeepSeek' }));
  expect(screen.getByLabelText('名称')).toHaveValue('DeepSeek');
  expect(screen.getByLabelText('Endpoint 1 名称')).toHaveValue('main');
  expect(screen.getByLabelText('Endpoint 1 Base URL')).toHaveValue('https://api.deepseek.com/v1');
  expect(screen.getByRole('link', { name: /获取 API Key/ })).toHaveAttribute(
    'href',
    'https://api-docs.deepseek.com/',
  );

  // A name the user typed is theirs: a later pick leaves it alone.
  fireEvent.change(screen.getByLabelText('名称'), { target: { value: 'My relay' } });
  fireEvent.click(screen.getByRole('button', { name: '智谱 GLM' }));
  expect(screen.getByLabelText('名称')).toHaveValue('My relay');
  expect(screen.getByLabelText('Endpoint 1 Base URL')).toHaveValue(
    'https://open.bigmodel.cn/api/paas/v4',
  );
});

test('a preset-filled entry is saved with both of its endpoints', async () => {
  const recorded = setup([]);
  renderDialog();

  openCreate();
  fireEvent.click(screen.getByRole('button', { name: 'Kimi（月之暗面）' }));
  fireEvent.change(screen.getByLabelText('API Key'), { target: { value: 'sk-kimi' } });
  fireEvent.click(screen.getByRole('button', { name: '新增供应商' }));

  await waitFor(() => expect(recorded.created).toHaveLength(1));
  expect(recorded.created[0]?.[0]).toEqual({
    name: 'Kimi（月之暗面）',
    apiKey: 'sk-kimi',
    notes: undefined,
    endpoints: [
      { key: 'openai', label: '', baseUrl: 'https://api.moonshot.cn/v1' },
      { key: 'anthropic', label: '', baseUrl: 'https://api.moonshot.cn/anthropic' },
    ],
  });
});

test('editing rotates the key and submits the entry id', async () => {
  const recorded = setup([providerFixture()]);
  renderDialog();

  fireEvent.click(screen.getByRole('button', { name: '编辑 OpenRouter' }));
  fireEvent.change(screen.getByLabelText('API Key'), { target: { value: 'sk-rotated' } });
  fireEvent.click(screen.getByRole('button', { name: '保存修改' }));

  await waitFor(() => expect(recorded.updated).toHaveLength(1));
  const [id, payload] = recorded.updated[0] as [string, { apiKey: string; name: string }];
  expect(id).toBe('openrouter');
  expect(payload.apiKey).toBe('sk-rotated');
  expect(payload.name).toBe('OpenRouter');
});

test('editing has one aligned cancel/save action row without a duplicate close action', () => {
  setup([providerFixture()]);
  renderDialog();

  fireEvent.click(screen.getByRole('button', { name: '编辑 OpenRouter' }));

  expect(screen.getByRole('heading', { name: '编辑 OpenRouter' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '关闭' })).toBeNull();
  expect(screen.queryByRole('button', { name: /返回/ })).toBeNull();
  const cancel = screen.getByRole('button', { name: '取消' });
  const save = screen.getByRole('button', { name: '保存修改' });
  expect(cancel.parentElement).toBe(save.parentElement);
  expect(cancel.parentElement).toHaveClass('flex-row');
});

test('editing persists newly added named endpoints', async () => {
  const recorded = setup([providerFixture({ endpoints: [] })]);
  renderDialog();

  fireEvent.click(screen.getByRole('button', { name: '编辑 OpenRouter' }));
  fireEvent.click(screen.getByRole('button', { name: '添加 endpoint' }));
  fireEvent.change(screen.getByLabelText('Endpoint 1 名称'), { target: { value: ' main ' } });
  fireEvent.change(screen.getByLabelText('Endpoint 1 Base URL'), {
    target: { value: ' https://api.example.com/v1 ' },
  });
  fireEvent.change(screen.getByLabelText('Endpoint 1 标签'), { target: { value: ' 主入口 ' } });
  fireEvent.click(screen.getByRole('button', { name: '保存修改' }));

  await waitFor(() => expect(recorded.updated).toHaveLength(1));
  expect(recorded.updated[0]).toEqual([
    'openrouter',
    {
      name: 'OpenRouter',
      notes: undefined,
      endpoints: [{ key: 'main', label: '主入口', baseUrl: 'https://api.example.com/v1' }],
    },
  ]);
});

test('an incomplete endpoint is not silently discarded', async () => {
  const recorded = setup([providerFixture({ endpoints: [] })]);
  renderDialog();

  fireEvent.click(screen.getByRole('button', { name: '编辑 OpenRouter' }));
  fireEvent.click(screen.getByRole('button', { name: '添加 endpoint' }));
  fireEvent.change(screen.getByLabelText('Endpoint 1 名称'), { target: { value: 'main' } });
  fireEvent.click(screen.getByRole('button', { name: '保存修改' }));

  const baseUrl = screen.getByLabelText('Endpoint 1 Base URL');
  expect(await screen.findByText('请输入 Base URL')).toBeInTheDocument();
  expect(baseUrl).toHaveAttribute('aria-invalid', 'true');
  expect(screen.getByLabelText('Endpoint 1 名称').getAttribute('aria-invalid')).toBeNull();
  expect(recorded.updated).toEqual([]);
});

test('marks each invalid endpoint field and clears the state while correcting it', async () => {
  const recorded = setup([providerFixture({ endpoints: [] })]);
  renderDialog();

  fireEvent.click(screen.getByRole('button', { name: '编辑 OpenRouter' }));
  fireEvent.click(screen.getByRole('button', { name: '添加 endpoint' }));
  fireEvent.click(screen.getByRole('button', { name: '保存修改' }));

  const key = screen.getByLabelText('Endpoint 1 名称');
  const baseUrl = screen.getByLabelText('Endpoint 1 Base URL');
  expect(await screen.findByText('请输入 Endpoint 标识')).toBeInTheDocument();
  expect(screen.getByText('请输入 Base URL')).toBeInTheDocument();
  expect(key).toHaveAttribute('aria-invalid', 'true');
  expect(baseUrl).toHaveAttribute('aria-invalid', 'true');

  fireEvent.change(key, { target: { value: 'default' } });
  expect(key.getAttribute('aria-invalid')).toBeNull();
  expect(baseUrl).toHaveAttribute('aria-invalid', 'true');
  expect(recorded.updated).toEqual([]);
});

test('deleting asks for confirmation first and deletes on confirm', async () => {
  const recorded = setup([providerFixture()]);
  renderDialog();

  fireEvent.click(screen.getByRole('button', { name: '删除 OpenRouter' }));
  expect(recorded.deleted).toEqual([]);

  fireEvent.click(screen.getByRole('button', { name: '删除' }));
  await waitFor(() => expect(recorded.deleted).toEqual(['openrouter']));
  expect(screen.getByText('已删除。')).toBeInTheDocument();
});

test('a referenced provider shows the 409 reason instead of deleting', async () => {
  setStoreState({
    providers: [providerFixture()],
    loadFavorites: async () => {},
    deleteProvider: async () => {
      throw new ApiError(409, '供应商正被 2 个配置引用，请先解除引用', {
        code: 'provider.inUse',
        data: { count: 2 },
      });
    },
  });
  renderDialog();

  fireEvent.click(screen.getByRole('button', { name: '删除 OpenRouter' }));
  fireEvent.click(screen.getByRole('button', { name: '删除' }));

  expect(await screen.findByText(/该供应商正被 2 个配置引用/)).toBeInTheDocument();
});

test('revealing toggles the plaintext key from the store action', async () => {
  const recorded = setup([providerFixture()]);
  renderDialog();

  expect(screen.queryByText('sk-secret')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '显示 OpenRouter 的密钥' }));
  expect(await screen.findByText('sk-secret')).toBeInTheDocument();
  expect(recorded.revealed).toEqual(['openrouter']);

  fireEvent.click(screen.getByRole('button', { name: '隐藏 OpenRouter 的密钥' }));
  expect(screen.queryByText('sk-secret')).toBeNull();
});

/* ------------------------------------------------------------------ */
/* What uses an entry                                                 */
/* ------------------------------------------------------------------ */

test('an entry lists its templates and profiles by name, and cannot be deleted', () => {
  const daily = templateOnEntry('daily');
  setup([providerFixture()], { favorites: [daily], harnesses: [profileOnEntry()] });
  renderDialog();

  expect(screen.getByText('1 个模板 · 1 个独立配置')).toBeInTheDocument();
  expect(screen.getByText('模板：daily')).toBeInTheDocument();
  expect(screen.getByText('配置：Claude Code / relay')).toBeInTheDocument();
  const remove = screen.getByRole('button', { name: '删除 OpenRouter' });
  expect(remove).toBeDisabled();
  expect(remove).toHaveAttribute('title', '先解除这些模板和配置的引用，才能删除。');
});

test('an unused entry says so and can be deleted', async () => {
  const recorded = setup([providerFixture()], {
    favorites: [],
    harnesses: [harnessFixture()],
  });
  renderDialog();

  expect(screen.getByText('暂未被引用')).toBeInTheDocument();
  expect(screen.queryByText('引用情况')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '删除 OpenRouter' }));
  fireEvent.click(screen.getByRole('button', { name: '删除' }));
  await waitFor(() => expect(recorded.deleted).toEqual(['openrouter']));
});

test('nothing is called unused before the templates have loaded', () => {
  setup([providerFixture()], { favorites: null, harnesses: [harnessFixture()] });
  renderDialog();

  expect(screen.queryByText('暂未被引用')).toBeNull();
  // The server's refusal is what the user sees, as before the usage existed.
  expect(screen.getByRole('button', { name: '删除 OpenRouter' })).toBeEnabled();
});

test('a profile owned by a template is that template’s reference, not a second one', () => {
  const daily = templateOnEntry('daily');
  setup([providerFixture()], { favorites: [daily], harnesses: [profileOnEntry(daily)] });
  renderDialog();

  expect(screen.getByText('1 个模板')).toBeInTheDocument();
  expect(screen.queryByText(/独立配置/)).toBeNull();
  expect(screen.getByRole('button', { name: '删除 OpenRouter' })).toBeDisabled();
});

test('a profile whose template moved on is the reference the template list leaves out', () => {
  // The template still owns the profile, but its channel points somewhere else now.
  const daily = favoriteFixture('daily', 'model');
  setup([providerFixture()], { favorites: [daily], harnesses: [profileOnEntry(daily)] });
  renderDialog();

  expect(screen.getByText('1 个独立配置')).toBeInTheDocument();
  expect(screen.getByText('配置：Claude Code / relay')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '删除 OpenRouter' })).toBeDisabled();
});

test('collapses long profile reference lists behind an expand toggle', () => {
  setup([providerFixture()], {
    favorites: [],
    harnesses: [
      harnessFixture({
        profiles: ['alpha', 'beta', 'gamma', 'delta'].map((name) =>
          profileFixture({ name, providerId: 'openrouter', providerEndpoint: 'main' }),
        ),
      }),
    ],
  });
  renderDialog();

  expect(screen.getByText('4 个独立配置')).toBeInTheDocument();
  const expand = screen.getByRole('button', { name: '展开其余 2 项' });
  expect(screen.queryByText('Claude Code / delta')).toBeNull();

  fireEvent.click(expand);
  expect(screen.getByText('Claude Code / delta')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '收起列表' })).toBeInTheDocument();
});
