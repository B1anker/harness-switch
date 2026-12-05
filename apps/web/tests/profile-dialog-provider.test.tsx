import { expect, test } from '@rstest/core';
import type {
  CreateProviderRequest,
  ExtractProfileProviderResponse,
  ProfilePublic,
  ProviderPublic,
} from '@seaveyon/harness-switch-shared';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ProfileDialog } from '@/components/profile-dialog';
import { harnessFixture, profileFixture, providerFixture, setStoreState } from './support';

const DEEPSEEK = providerFixture({
  id: 'deepseek',
  name: 'DeepSeek',
  endpoints: [
    { key: 'main', label: '', baseUrl: 'https://api.deepseek.com/v1' },
    { key: 'anthropic', label: '', baseUrl: 'https://api.deepseek.com/anthropic' },
  ],
});

type Recorded = {
  created: unknown[][];
  updated: unknown[][];
  providers: unknown[][];
  probes: unknown[][];
  extracts: unknown[][];
};

type SetupOptions = {
  createProfile?: (input: unknown) => Promise<void>;
  /** What a catalog lookup answers; defaults to a healthy two-model list. */
  catalog?: { ok: boolean; models?: string[] };
};

/**
 * Stubs every action the dialog can reach, so nothing here talks to a network. Creating a
 * provider files it into the store the way the real action's reload would.
 */
function setup(providers: ProviderPublic[] = [], options: SetupOptions = {}): Recorded {
  const recorded: Recorded = { created: [], updated: [], providers: [], probes: [], extracts: [] };
  const catalog = options.catalog ?? { ok: true, models: ['model-a', 'model-b'] };
  setStoreState({
    providers,
    providersLoading: false,
    providersError: null,
    loadProviders: async () => {},
    probeDraft: async (...args: unknown[]) => {
      recorded.probes.push(args);
      return catalog;
    },
    createProvider: async (...args: unknown[]) => {
      recorded.providers.push(args);
      const request = args[0] as CreateProviderRequest;
      const entry: ProviderPublic = {
        id: request.name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, ''),
        name: request.name,
        apiKeyConfigured: true,
        endpoints: (request.endpoints ?? []).map((endpoint) => ({
          key: endpoint.key,
          label: endpoint.label || endpoint.key,
          baseUrl: endpoint.baseUrl,
        })),
        updatedAt: '2026-12-05T00:00:00.000Z',
      };
      setStoreState({ providers: [...(providers ?? []), entry] });
      return entry;
    },
    createProfile: async (...args: unknown[]) => {
      recorded.created.push(args);
      await options.createProfile?.(args[1]);
    },
    updateProfile: async (...args: unknown[]) => {
      recorded.updated.push(args);
    },
    extractProfileProvider: async (...args: unknown[]) => {
      recorded.extracts.push(args);
      const entry: ProviderPublic = {
        id: 'legacy',
        name: 'legacy',
        apiKeyConfigured: true,
        endpoints: [{ key: 'main', label: 'main', baseUrl: 'https://api.example.com/v1' }],
        updatedAt: '2026-12-05T00:00:00.000Z',
      };
      setStoreState({ providers: [...(providers ?? []), entry] });
      return {
        provider: entry,
        profile: profileFixture({ providerId: entry.id, providerEndpoint: 'main' }),
      } satisfies ExtractProfileProviderResponse;
    },
  });
  return recorded;
}

function renderDialog(profile: ProfilePublic | null = null) {
  return render(
    <ProfileDialog harness={harnessFixture()} profile={profile} onOpenChange={() => {}} />,
  );
}

function openSelect(name: string) {
  fireEvent.pointerDown(screen.getByRole('combobox', { name }), {
    button: 0,
    pointerType: 'mouse',
  });
}

function pickProvider(name: string) {
  openSelect('供应商');
  fireEvent.click(screen.getByRole('option', { name }));
}

function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

function save() {
  fireEvent.click(screen.getByRole('button', { name: '保存配置' }));
}

function goInline() {
  fireEvent.click(screen.getByRole('button', { name: '仅此配置独立填写' }));
}

/* ------------------------------------------------------------------ */
/* The two connection modes                                           */
/* ------------------------------------------------------------------ */

test('a new profile starts on the provider vault, with inline as the explicit exception', () => {
  setup([providerFixture()]);
  renderDialog();

  expect(screen.getByRole('button', { name: '复用 / 存入供应商库' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  expect(screen.getByRole('button', { name: '仅此配置独立填写' })).toHaveAttribute(
    'aria-pressed',
    'false',
  );
  expect(screen.getByRole('combobox', { name: '供应商' })).toBeInTheDocument();
  // Nothing is typed until there is something to type into: no key field without a choice.
  expect(screen.queryByLabelText('API Key')).toBeNull();
});

test('switching to inline keeps the key on the profile and sends no provider', async () => {
  const recorded = setup([providerFixture()]);
  renderDialog();
  goInline();

  fill('配置名称', 'inline-main');
  fill('API Base URL', 'https://api.example.com/v1');
  fill('API Key', 'sk-inline');
  save();

  await waitFor(() => expect(recorded.created).toHaveLength(1));
  const payload = recorded.created[0]?.[1] as Record<string, unknown>;
  expect(payload.providerId).toBeUndefined();
  expect(payload.apiKey).toBe('sk-inline');
  expect(recorded.providers).toEqual([]);
});

test('editing a provider-backed profile detaches it when switched to inline', async () => {
  const recorded = setup([providerFixture()]);
  renderDialog(
    profileFixture({
      providerId: 'openrouter',
      providerEndpoint: 'main',
      baseUrl: 'https://openrouter.ai/api/v1',
    }),
  );

  expect(screen.getByRole('button', { name: '复用 / 存入供应商库' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  expect(screen.getByRole('combobox', { name: '供应商' })).toHaveTextContent('OpenRouter');
  expect(screen.queryByLabelText('API Key')).toBeNull();

  goInline();
  expect(screen.getByLabelText('API Key')).toBeEnabled();

  fill('配置名称', 'detached-main');
  save();

  await waitFor(() => expect(recorded.updated).toHaveLength(1));
  const [, , payload] = recorded.updated[0] as [string, string, Record<string, unknown>];
  // An explicit empty id is what tells the server to keep the cached key on the profile.
  expect(payload.providerId).toBe('');
  expect(payload.providerEndpoint).toBeUndefined();
  // An empty field must not blank out the stored secret.
  expect(payload.apiKey).toBeUndefined();
});

/* ------------------------------------------------------------------ */
/* Reusing a saved provider                                           */
/* ------------------------------------------------------------------ */

test('the address of a chosen endpoint is shown read-only, and a custom one can replace it', async () => {
  const recorded = setup([providerFixture()]);
  renderDialog();
  pickProvider('OpenRouter');

  const address = screen.getByLabelText('API Base URL');
  expect(address).toHaveValue('https://openrouter.ai/api/v1');
  expect(address).toHaveAttribute('readonly');
  expect(screen.getByText('密钥由供应商库提供')).toBeInTheDocument();

  openSelect('Endpoint');
  fireEvent.click(screen.getByRole('option', { name: /fallback/ }));
  expect(screen.getByLabelText('API Base URL')).toHaveValue('https://fallback.example.com/v1');

  openSelect('Endpoint');
  fireEvent.click(screen.getByRole('option', { name: '自定义 Base URL（不使用 Endpoint）' }));
  fill('API Base URL', 'https://relay.example.com/v1');
  fill('配置名称', 'custom-main');
  save();

  await waitFor(() => expect(recorded.created).toHaveLength(1));
  // No endpoint, so the profile's own address is used with the provider's key.
  const payload = recorded.created[0]?.[1] as Record<string, unknown>;
  expect(payload).toMatchObject({
    providerId: 'openrouter',
    baseUrl: 'https://relay.example.com/v1',
  });
  expect(payload.providerEndpoint).toBeUndefined();
  expect(payload.apiKey).toBeUndefined();
});

test('selecting a provider prefers the endpoint this tool can speak', () => {
  setup([DEEPSEEK]);
  renderDialog();
  // Claude speaks Anthropic Messages, so that is the endpoint of the two it gets.
  pickProvider('DeepSeek');
  expect(screen.getByRole('combobox', { name: 'Endpoint' })).toHaveTextContent('anthropic');
  expect(screen.getByLabelText('API Base URL')).toHaveValue('https://api.deepseek.com/anthropic');
});

test('marks a stale endpoint select as invalid instead of submitting it', async () => {
  const recorded = setup([providerFixture()]);
  renderDialog(
    profileFixture({
      providerId: 'openrouter',
      providerEndpoint: 'removed',
      baseUrl: 'https://old.example.com/v1',
    }),
  );
  save();

  const select = screen.getByRole('combobox', { name: 'Endpoint' });
  expect(await screen.findByText('引用的 Endpoint 已不存在，请重新选择')).toBeInTheDocument();
  expect(select).toHaveAttribute('aria-invalid', 'true');
  expect(recorded.updated).toEqual([]);
});

test('a provider has to be chosen or created before the profile can reference one', async () => {
  const recorded = setup([providerFixture()]);
  renderDialog();
  fill('配置名称', 'nameless-provider');
  save();

  expect(screen.getByText('请选择供应商，或新建一个')).toBeInTheDocument();
  expect(screen.getByRole('combobox', { name: '供应商' })).toHaveAttribute('aria-invalid', 'true');
  expect(recorded.created).toEqual([]);
});

/* ------------------------------------------------------------------ */
/* Creating a provider as part of the profile                         */
/* ------------------------------------------------------------------ */

test('saving a new profile files the typed connection as a provider first', async () => {
  const recorded = setup([]);
  renderDialog();

  // Nothing to pick, so the form opens on the only way forward.
  expect(screen.getByText(/供应商库还是空的/)).toBeInTheDocument();
  expect(screen.getByLabelText('供应商名称')).toBeInTheDocument();

  fill('配置名称', 'relay-main');
  fill('API Base URL', 'https://api.example.com/v1');
  // A name nobody chose yet follows the address.
  expect(screen.getByLabelText('供应商名称')).toHaveValue('example.com');
  fill('API Key', 'sk-relay');
  save();

  await waitFor(() => expect(recorded.created).toHaveLength(1));
  expect(recorded.providers).toEqual([
    [
      {
        name: 'example.com',
        apiKey: 'sk-relay',
        endpoints: [{ key: 'main', label: '', baseUrl: 'https://api.example.com/v1' }],
        notes: undefined,
      },
    ],
  ]);
  expect(recorded.created[0]?.[1]).toMatchObject({
    name: 'relay-main',
    providerId: 'example-com',
    providerEndpoint: 'main',
    baseUrl: 'https://api.example.com/v1',
  });
  // The plaintext key goes to the provider request and nowhere else.
  expect(JSON.stringify(recorded.created)).not.toContain('sk-relay');
});

test('a preset files every endpoint it declares and binds this tool to the one it speaks', async () => {
  const recorded = setup([]);
  renderDialog();

  fireEvent.click(screen.getByRole('button', { name: 'DeepSeek' }));

  expect(screen.getByLabelText('供应商名称')).toHaveValue('DeepSeek');
  expect(screen.getByLabelText('API Base URL')).toHaveValue('https://api.deepseek.com/anthropic');
  // The other protocol is saved too, and the form says so rather than doing it quietly.
  expect(screen.getByText(/另有 1 个入口会一并保存/)).toBeInTheDocument();
  expect(screen.getByText('https://api.deepseek.com/v1')).toBeInTheDocument();
  expect(screen.getByLabelText('回退模型（ANTHROPIC_MODEL）')).toHaveValue('deepseek-flash');
  expect(screen.getByRole('link', { name: /获取 API Key/ })).toHaveAttribute(
    'href',
    'https://api-docs.deepseek.com/',
  );

  fill('API Key', 'sk-deepseek');
  fill('配置名称', 'deepseek-main');
  save();

  await waitFor(() => expect(recorded.created).toHaveLength(1));
  expect(recorded.providers[0]?.[0]).toMatchObject({
    name: 'DeepSeek',
    apiKey: 'sk-deepseek',
    endpoints: [
      { key: 'main', baseUrl: 'https://api.deepseek.com/v1' },
      { key: 'anthropic', baseUrl: 'https://api.deepseek.com/anthropic' },
    ],
  });
  expect(recorded.created[0]?.[1]).toMatchObject({
    providerId: 'deepseek',
    providerEndpoint: 'anthropic',
    model: 'deepseek-flash',
  });
});

test('a failed profile save leaves the provider selected, so a retry does not create a twin', async () => {
  let attempts = 0;
  const recorded = setup([], {
    createProfile: async () => {
      attempts += 1;
      if (attempts === 1) {
        throw new Error('name taken');
      }
    },
  });
  renderDialog();
  fill('配置名称', 'relay-main');
  fill('API Base URL', 'https://api.example.com/v1');
  fill('API Key', 'sk-relay');
  save();

  expect(await screen.findByText('name taken')).toBeInTheDocument();
  // The entry exists now, so the form is back on picking it rather than making another.
  expect(screen.getByRole('combobox', { name: '供应商' })).toHaveTextContent('example.com');
  expect(screen.queryByLabelText('API Key')).toBeNull();

  save();
  await waitFor(() => expect(recorded.created).toHaveLength(2));
  expect(recorded.providers).toHaveLength(1);
  expect(recorded.created[1]?.[1]).toMatchObject({
    providerId: 'example-com',
    providerEndpoint: 'main',
  });
});

test('"New provider connection" opens the form beside the saved entries, and going back keeps them pickable', () => {
  setup([providerFixture()]);
  renderDialog();

  openSelect('供应商');
  fireEvent.click(screen.getByRole('option', { name: '+ 新建供应商连接…' }));
  expect(screen.getByLabelText('供应商名称')).toBeInTheDocument();
  expect(screen.queryByRole('combobox', { name: '供应商' })).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: '改为选择已有供应商' }));
  pickProvider('OpenRouter');
  expect(screen.getByRole('combobox', { name: '供应商' })).toHaveTextContent('OpenRouter');
});

/* ------------------------------------------------------------------ */
/* The model catalog of a saved connection                            */
/* ------------------------------------------------------------------ */

test('choosing a saved provider fetches its model catalog without a click, once', async () => {
  const recorded = setup([providerFixture()]);
  renderDialog();
  pickProvider('OpenRouter');

  expect(await screen.findByRole('combobox', { name: '模型' })).toBeInTheDocument();
  expect(recorded.probes).toHaveLength(1);
  expect(recorded.probes[0]?.[0]).toEqual({
    baseUrl: 'https://openrouter.ai/api/v1',
    providerId: 'openrouter',
  });

  // Another endpoint is another connection, so it is asked; the first is not asked again.
  openSelect('Endpoint');
  fireEvent.click(screen.getByRole('option', { name: /fallback/ }));
  await waitFor(() => expect(recorded.probes).toHaveLength(2));
  expect(recorded.probes[1]?.[0]).toEqual({
    baseUrl: 'https://fallback.example.com/v1',
    providerId: 'openrouter',
  });
  openSelect('Endpoint');
  fireEvent.click(screen.getByRole('option', { name: /主入口|main/ }));
  expect(recorded.probes).toHaveLength(2);
});

test('a catalog that cannot be fetched is silent and leaves the model as an input', async () => {
  const recorded = setup([providerFixture()], { catalog: { ok: false, models: [] } });
  renderDialog();
  pickProvider('OpenRouter');

  await waitFor(() => expect(recorded.probes).toHaveLength(1));
  expect(await screen.findByLabelText('回退模型（ANTHROPIC_MODEL）')).toBeInstanceOf(
    HTMLInputElement,
  );
  expect(screen.queryByRole('alert')).toBeNull();
});

/* ------------------------------------------------------------------ */
/* Moving an older inline key into the vault                          */
/* ------------------------------------------------------------------ */

test('an older inline profile opens inline and offers to move its key into the vault', async () => {
  const recorded = setup([]);
  renderDialog(profileFixture({ name: 'legacy' }));

  expect(screen.getByRole('button', { name: '仅此配置独立填写' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  expect(
    screen.getByText('当前密钥仅保存在此单工具配置中，提取后可供其他工具和模板复用。'),
  ).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: '提取为共享供应商' }));
  // The server does the whole move; the browser only names the profile.
  await waitFor(() => expect(recorded.extracts).toEqual([['claude', 'legacy', {}]]));

  expect(await screen.findByRole('combobox', { name: '供应商' })).toHaveTextContent('legacy');
  expect(screen.getByText('已提取为共享供应商「legacy」并完成关联。')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '提取为共享供应商' })).toBeNull();

  save();
  await waitFor(() => expect(recorded.updated).toHaveLength(1));
  expect(recorded.updated[0]?.[2]).toMatchObject({ providerId: 'legacy' });
  expect(JSON.stringify(recorded.updated[0]?.[2])).not.toContain('sk-');
});

test('typing a new key withdraws the extraction offer, since that key is about to replace the stored one', () => {
  setup([]);
  renderDialog(profileFixture());

  fill('API Key', 'sk-rotated');

  expect(screen.queryByRole('button', { name: '提取为共享供应商' })).toBeNull();
  expect(screen.queryByText(/当前密钥仅保存在此单工具配置中/)).toBeNull();
});

test('a profile already bound to a provider has nothing to extract', () => {
  setup([providerFixture()]);
  renderDialog(profileFixture({ providerId: 'openrouter', providerEndpoint: 'main' }));

  expect(screen.queryByRole('button', { name: '提取为共享供应商' })).toBeNull();
  expect(screen.getByRole('combobox', { name: '供应商' })).toHaveTextContent('OpenRouter');
});
