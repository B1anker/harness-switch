import { beforeEach, expect, test } from '@rstest/core';
import type { ProfilePublic } from '@seaveyon/harness-switch-shared';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { HarnessCard } from '@/components/harness-card';
import {
  favoriteFixture,
  favoritePlanFixture,
  favoriteTargetFixture,
  harnessFixture,
  profileFixture,
  renderWithI18n,
  setStoreState,
  status,
  stubFetch,
  stubStoreActions,
} from './support';

beforeEach(() => {
  // The activation dialog fetches a preview on open; keep it offline in unit tests.
  stubFetch(() => status(500, { error: 'offline' }));
});

test('shows the active profile and marks the one taken over by hand', () => {
  stubStoreActions(['activateProfile', 'deleteProfile']);
  render(
    <HarnessCard
      harness={harnessFixture({
        active: { name: 'openrouter-main', baseUrl: 'https://api.example.com/v1', model: '' },
        profiles: [
          profileFixture(),
          profileFixture({
            name: 'spare',
            baseUrl: 'https://spare.example.com/v1',
            overriddenTargets: ['settings'],
          }),
        ],
      })}
      onAdd={() => {}}
      onEdit={() => {}}
    />,
  );

  expect(screen.getByText('当前激活 · openrouter-main')).toBeInTheDocument();
  expect(screen.queryByText('当前：openrouter-main')).toBeNull();
  expect(screen.getByText('已激活', { selector: '[data-slot="badge"]' })).toBeInTheDocument();
  expect(screen.getByText('手动接管')).toBeInTheDocument();
  expect(screen.getByText('https://api.example.com/v1')).toBeInTheDocument();
});

test('says so when there is nothing configured yet', () => {
  render(<HarnessCard harness={harnessFixture()} onAdd={() => {}} onEdit={() => {}} />);
  expect(screen.getByText('还没有自定义配置')).toBeInTheDocument();
});

test('previewing switch changes from the overflow menu opens the diff confirmation dialog', () => {
  render(
    <HarnessCard
      harness={harnessFixture({ profiles: [profileFixture()] })}
      onAdd={() => {}}
      onEdit={() => {}}
    />,
  );

  fireEvent.click(screen.getByRole('button', { name: '更多操作 openrouter-main' }));
  fireEvent.click(screen.getByRole('button', { name: '预览写入变更…' }));
  expect(screen.getByRole('heading', { name: '激活配置？' })).toBeInTheDocument();
  expect(screen.getByText(/将把 Claude Code 切换到「openrouter-main」/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '确认激活' })).toBeInTheDocument();
});

test('primary activate button switches directly when safe and falls back to diff confirmation when Codex overwrites auth.json', async () => {
  const actions = stubStoreActions(['activateProfile']);
  const safeProfile = profileFixture({
    harness: 'codex',
    name: 'bearer-profile',
    extras: { authMode: 'bearer_token' },
  });
  const authProfile = profileFixture({
    harness: 'codex',
    name: 'auth-profile',
    extras: { authMode: 'openai_auth' },
  });
  render(
    <HarnessCard
      harness={harnessFixture({
        id: 'codex',
        label: 'Codex',
        profiles: [safeProfile, authProfile],
      })}
      onAdd={() => {}}
      onEdit={() => {}}
    />,
  );

  const buttons = screen.getAllByRole('button', { name: '激活' });
  fireEvent.click(buttons[0]!);
  await waitFor(() =>
    expect(actions.activateProfile).toEqual([['codex', 'bearer-profile', undefined]]),
  );
  expect(screen.queryByRole('heading', { name: '激活配置？' })).toBeNull();

  fireEvent.click(buttons[1]!);
  expect(screen.getByRole('heading', { name: '激活配置？' })).toBeInTheDocument();
});

test('offers a built-in official login with preview and confirmation', () => {
  render(<HarnessCard harness={harnessFixture()} onAdd={() => {}} onEdit={() => {}} />);

  fireEvent.click(screen.getByRole('button', { name: '使用官方登录' }));

  expect(screen.getByRole('heading', { name: '切回官方登录？' })).toBeInTheDocument();
  expect(screen.getByText(/Claude Code 自身的 Anthropic 账号登录/)).toBeInTheDocument();
});

test('only shows the DSH official API switch after detecting its native credential', () => {
  render(
    <HarnessCard
      harness={harnessFixture({
        id: 'dsh',
        label: 'DeepSeek Harness',
        official: undefined,
      })}
      onAdd={() => {}}
      onEdit={() => {}}
    />,
  );

  expect(screen.queryByText('DeepSeek 官方')).toBeNull();
});

test('merges a saved DSH official API profile with the detected native entry', () => {
  render(
    <HarnessCard
      harness={harnessFixture({
        id: 'dsh',
        label: 'DeepSeek Harness',
        official: {
          kind: 'native-api',
          available: true,
          active: false,
          titleCode: 'harness.deepseekOfficial',
          hintCode: 'harness.officialHintDsh',
          linkedProfileName: 'deepseek-official',
        },
        // A legacy named activation is not the native official state; the pinned
        // action must remain available so it can restore that state.
        active: {
          name: 'deepseek-official',
          baseUrl: 'https://api.deepseek.com',
          model: 'deepseek-v4-flash',
        },
        profiles: [
          profileFixture({
            harness: 'dsh',
            name: 'deepseek-official',
            extras: { providerType: 'official' },
          }),
        ],
      })}
      onAdd={() => {}}
      onEdit={() => {}}
    />,
  );

  expect(screen.getAllByText('DeepSeek 官方')).toHaveLength(1);
  expect(screen.getByRole('button', { name: '切回官方' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '编辑 deepseek-official' })).toBeInTheDocument();
  expect(screen.queryByText('https://api.example.com/v1')).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: '切回官方' }));
  expect(screen.getByRole('heading', { name: '切回官方登录？' })).toBeInTheDocument();
});

test('editing hands the whole profile back, so the form can prefill', () => {
  stubStoreActions(['activateProfile']);
  const edited: ProfilePublic[] = [];
  render(
    <HarnessCard
      harness={harnessFixture({ profiles: [profileFixture()] })}
      onAdd={() => {}}
      onEdit={(profile) => edited.push(profile)}
    />,
  );

  fireEvent.click(screen.getByRole('button', { name: '编辑 openrouter-main' }));
  expect(edited[0]?.name).toBe('openrouter-main');
  expect(edited[0]?.model).toBe('claude-sonnet-4-5');
});

test('copying hands the profile to the editable copy flow', () => {
  const copied: ProfilePublic[] = [];
  render(
    <HarnessCard
      harness={harnessFixture({ profiles: [profileFixture()] })}
      onAdd={() => {}}
      onEdit={() => {}}
      onCopy={(profile) => copied.push(profile)}
    />,
  );

  fireEvent.click(screen.getByRole('button', { name: '更多操作 openrouter-main' }));
  fireEvent.click(screen.getByRole('button', { name: '复制 openrouter-main' }));
  expect(copied[0]?.name).toBe('openrouter-main');
});

test('the active profile cannot be deleted, and says why', () => {
  stubStoreActions(['activateProfile', 'deleteProfile']);
  render(
    <HarnessCard
      harness={harnessFixture({
        active: { name: 'openrouter-main', baseUrl: '', model: '' },
        profiles: [profileFixture()],
      })}
      onAdd={() => {}}
      onEdit={() => {}}
    />,
  );

  fireEvent.click(screen.getByRole('button', { name: '更多操作 openrouter-main' }));
  const remove = screen.getByRole('button', { name: '删除 openrouter-main' });
  // Deleting it would leave an orphan provider in the harness's own config file.
  expect(remove).toBeDisabled();
  expect(remove).toHaveAttribute('title', '先激活另一个配置，才能删除当前配置');
});

test('deleting asks for confirmation before calling the store', () => {
  const calls = stubStoreActions(['activateProfile', 'deleteProfile']);
  render(
    <HarnessCard
      harness={harnessFixture({ profiles: [profileFixture()] })}
      onAdd={() => {}}
      onEdit={() => {}}
    />,
  );

  fireEvent.click(screen.getByRole('button', { name: '更多操作 openrouter-main' }));
  fireEvent.click(screen.getByRole('button', { name: '删除 openrouter-main' }));
  expect(calls.deleteProfile).toEqual([]);

  fireEvent.click(screen.getByRole('button', { name: '删除' }));
  expect(calls.deleteProfile).toEqual([['claude', 'openrouter-main']]);
});

test('kimi uses default/provider wording like dsh, not activate/profile', () => {
  stubStoreActions(['activateProfile', 'deleteProfile']);
  render(
    <HarnessCard
      harness={harnessFixture({
        id: 'kimi',
        label: 'Kimi Code',
        mode: 'additive',
        profiles: [profileFixture({ harness: 'kimi' })],
      })}
      onAdd={() => {}}
      onEdit={() => {}}
    />,
  );

  expect(screen.getByText('提供方')).toBeInTheDocument();
  expect(screen.getByText('默认模型')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '设为默认' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '激活' })).toBeNull();
});

test('warns that an additive harness also loses its provider entry', () => {
  stubStoreActions(['activateProfile', 'deleteProfile']);
  render(
    <HarnessCard
      harness={harnessFixture({
        id: 'kimi',
        label: 'Kimi Code',
        mode: 'additive',
        profiles: [profileFixture({ harness: 'kimi' })],
      })}
      onAdd={() => {}}
      onEdit={() => {}}
    />,
  );

  fireEvent.click(screen.getByRole('button', { name: '更多操作 openrouter-main' }));
  fireEvent.click(screen.getByRole('button', { name: '删除 openrouter-main' }));
  expect(screen.getByText(/provider 条目也会被一并摘掉/)).toBeInTheDocument();
});

test('allows deleting a non-default duplicate DSH official record', () => {
  const calls = stubStoreActions(['activateProfile', 'deleteProfile']);
  render(
    <HarnessCard
      harness={harnessFixture({
        id: 'dsh',
        label: 'DeepSeek Harness',
        mode: 'additive',
        official: undefined,
        active: {
          name: 'official',
          baseUrl: 'https://api.deepseek.com',
          model: 'deepseek-v4-flash',
        },
        profiles: [
          profileFixture({
            harness: 'dsh',
            name: 'official',
            extras: { providerType: 'official' },
          }),
          profileFixture({
            harness: 'dsh',
            name: 'deepseek-official',
            extras: { providerType: 'official' },
          }),
        ],
      })}
      onAdd={() => {}}
      onEdit={() => {}}
    />,
  );

  fireEvent.click(screen.getByRole('button', { name: '更多操作 deepseek-official' }));
  const duplicateDelete = screen.getByRole('button', { name: '删除 deepseek-official' });
  expect((duplicateDelete as HTMLButtonElement).disabled).toBe(false);
  fireEvent.click(duplicateDelete);
  fireEvent.click(screen.getByRole('button', { name: '删除' }));
  expect(calls.deleteProfile).toEqual([['dsh', 'deepseek-official']]);
});

test('explains that deleting the last unmanaged DSH official profile clears its native route', () => {
  render(
    <HarnessCard
      harness={harnessFixture({
        id: 'dsh',
        label: 'DeepSeek Harness',
        mode: 'additive',
        official: undefined,
        profiles: [
          profileFixture({
            harness: 'dsh',
            name: 'official',
            extras: { providerType: 'official' },
          }),
        ],
      })}
      onAdd={() => {}}
      onEdit={() => {}}
    />,
  );

  fireEvent.click(screen.getByRole('button', { name: '更多操作 official' }));
  fireEvent.click(screen.getByRole('button', { name: '删除 official' }));
  expect(screen.getByText(/DeepSeek 原生路由和凭据引用也会被一并移除/)).toBeInTheDocument();
});

test('keeps legacy duplicate DSH official records manageable after pinning the primary one', () => {
  const calls = stubStoreActions(['activateProfile', 'deleteProfile']);
  render(
    <HarnessCard
      harness={harnessFixture({
        id: 'dsh',
        label: 'DeepSeek Harness',
        mode: 'additive',
        official: {
          kind: 'native-api',
          available: true,
          active: false,
          titleCode: 'harness.deepseekOfficial',
          hintCode: 'harness.officialHintDsh',
          linkedProfileName: 'official',
        },
        profiles: [
          profileFixture({
            harness: 'dsh',
            name: 'official',
            extras: { providerType: 'official' },
          }),
          profileFixture({
            harness: 'dsh',
            name: 'legacy-official',
            extras: { providerType: 'official' },
          }),
        ],
      })}
      onAdd={() => {}}
      onEdit={() => {}}
    />,
  );

  fireEvent.click(screen.getByRole('button', { name: '更多操作 legacy-official' }));
  expect(
    (screen.getByRole('button', { name: '删除 legacy-official' }) as HTMLButtonElement).disabled,
  ).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: '删除 legacy-official' }));
  fireEvent.click(screen.getByRole('button', { name: '删除' }));
  expect(calls.deleteProfile).toEqual([['dsh', 'legacy-official']]);
});

test('a template-linked profile opens the template instead of the profile editor', () => {
  const favoriteId = '00000000-0000-4000-8000-000000000001';
  const opened: string[] = [];
  const edited: ProfilePublic[] = [];
  render(
    <HarnessCard
      harness={harnessFixture({
        profiles: [
          profileFixture({
            modelFavorite: {
              favoriteId,
              connectionId: '00000000-0000-4000-8000-000000000002',
              appliedRevision: 1,
              projectionVersion: 1,
              baseline: {
                harness: 'claude',
                model: 'claude-sonnet-4-5',
                providerId: '',
                providerEndpoint: '',
                extras: {},
              },
            },
          }),
        ],
      })}
      onAdd={() => {}}
      onEdit={(profile) => edited.push(profile)}
      onOpenTemplate={(id) => opened.push(id)}
    />,
  );

  expect(screen.queryByRole('button', { name: '编辑 openrouter-main' })).toBeNull();
  expect(screen.queryByRole('button', { name: '编辑模板' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '模板' }));
  expect(opened).toEqual([favoriteId]);
  expect(edited).toEqual([]);
});

test('lists all write targets with full paths and previews redacted file contents', async () => {
  stubFetch((url) => {
    if (url.endsWith('/targets')) {
      return {
        targets: [
          {
            key: 'settings',
            label: 'settings.json',
            path: '/Users/tester/very/long/path/to/.claude/settings.json',
            format: 'json',
            status: 'present',
            content: '{\n  "env": {\n    "ANTHROPIC_AUTH_TOKEN": "[redacted]"\n  }\n}\n',
          },
          {
            key: 'gateway',
            label: 'hsw-gateway/config.json',
            path: '/Users/tester/very/long/path/to/hsw-gateway/config.json',
            format: 'json',
            status: 'missing',
            content: null,
          },
        ],
      };
    }
    return status(500, { error: 'offline' });
  });

  render(
    <HarnessCard
      harness={harnessFixture({
        targets: [
          {
            key: 'settings',
            label: 'settings.json',
            path: '/Users/tester/very/long/path/to/.claude/settings.json',
            format: 'json',
          },
          {
            key: 'gateway',
            label: 'hsw-gateway/config.json',
            path: '/Users/tester/very/long/path/to/hsw-gateway/config.json',
            format: 'json',
          },
        ],
      })}
      onAdd={() => {}}
      onEdit={() => {}}
    />,
  );

  const settingsPill = screen.getByRole('button', { name: 'settings.json' });
  const gatewayPill = screen.getByRole('button', { name: 'hsw-gateway/config.json' });
  expect(settingsPill).toHaveAttribute(
    'title',
    '/Users/tester/very/long/path/to/.claude/settings.json',
  );
  expect(gatewayPill).toHaveAttribute(
    'title',
    '/Users/tester/very/long/path/to/hsw-gateway/config.json',
  );

  fireEvent.click(gatewayPill);
  expect(await screen.findByText(/尚未生成该文件/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('tab', { name: /settings\.json/ }));
  expect(
    await screen.findByText('/Users/tester/very/long/path/to/.claude/settings.json'),
  ).toBeInTheDocument();
  expect(await screen.findByText(/ANTHROPIC_AUTH_TOKEN/)).toBeInTheDocument();
});

test('template-linked rows omit redundant linked text, inspect updates inline, and quick-switch models', async () => {
  const baseFavorite = favoriteFixture('cpa', 'agent-router/deepseek-v4.1-flash');
  const firstConnection = {
    ...baseFavorite.connections[0]!,
    protocol: 'anthropic-messages' as const,
    protocols: ['anthropic-messages' as const],
  };
  const secondConnection = {
    ...firstConnection,
    id: '00000000-0000-4000-8000-000000000099',
    requestModelId: 'kimi/k3.1-pro',
  };
  const favorite = {
    ...baseFavorite,
    connections: [firstConnection, secondConnection],
    references: [
      {
        harness: 'claude-desktop' as const,
        name: 'cpa',
        needsUpdate: true,
        diverged: false,
        sourceMissing: false,
        connectionMissing: false,
      },
    ],
  };
  const plan = favoritePlanFixture(favorite);
  const switchCalls: unknown[][] = [];
  setStoreState({
    favorites: [favorite],
    favoriteTargets: {
      [favorite.id]: [
        {
          ...favoriteTargetFixture(favorite),
          harness: 'claude-desktop',
          connections: [
            favoriteTargetFixture(favorite).connections[0]!,
            {
              ...favoriteTargetFixture(favorite).connections[0]!,
              id: secondConnection.id,
            },
          ],
        },
      ],
    },
    quickSwitchFavoriteModel: async (...args: unknown[]) => {
      switchCalls.push(args);
      return 'switched';
    },
    planFavorite: async (request) => {
      setStoreState({
        favoritePlan: {
          ...plan,
          items: [
            {
              ...plan.items[0]!,
              harness: 'claude-desktop',
              profile: 'cpa',
              connectionId: request.items[0]!.connectionId,
              mode: 'activate',
              diff: [{ field: 'extras.effortLevel', before: 'medium', after: 'high' }],
            },
          ],
        },
      });
    },
  });
  stubStoreActions(['loadFavoriteTargets', 'loadFavorites']);

  const linkedProfile = profileFixture({
    harness: 'claude-desktop',
    name: 'cpa',
    model: 'agent-router/deepseek-v4.1-flash',
    modelFavorite: {
      favoriteId: favorite.id,
      connectionId: favorite.connections[0]!.id,
      appliedRevision: 1,
      projectionVersion: 1,
      baseline: {
        harness: 'claude-desktop',
        model: 'agent-router/deepseek-v4.1-flash',
        providerId: '',
        providerEndpoint: '',
        extras: {},
      },
    },
  });

  renderWithI18n(
    <HarnessCard
      harness={harnessFixture({
        id: 'claude-desktop',
        label: 'Claude Desktop',
        active: {
          name: 'cpa',
          baseUrl: linkedProfile.baseUrl,
          model: linkedProfile.model,
        },
        profiles: [linkedProfile],
      })}
      onAdd={() => {}}
      onEdit={() => {}}
      onOpenTemplate={() => {}}
      switching
    />,
  );

  expect(screen.queryByText(/关联模板/)).toBeNull();
  const updateButton = screen.getByRole('button', { name: '有更新' });
  expect(updateButton).toBeInTheDocument();

  // Clicking "有更新" opens the diff tab with the saved parameter diff expanded.
  fireEvent.click(updateButton);
  expect(await screen.findByText('extras.effortLevel')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '关闭对话框' }));

  // Picking another model from the inline dropdown on an active template switches immediately.
  expect(screen.queryByRole('button', { name: '生效中' })).toBeNull();
  expect(screen.queryByRole('button', { name: '使用此配置' })).toBeNull();
  fireEvent.click(screen.getByRole('combobox', { name: '启动默认模型' }));
  fireEvent.click(screen.getByRole('option', { name: 'kimi/k3.1-pro' }));
  await waitFor(() =>
    expect(switchCalls).toEqual([[favorite, 'claude-desktop', 'cpa', secondConnection.id]]),
  );
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('switching between an active configuration and another template opens the confirmation dialog', () => {
  const favorite = favoriteFixture('cpa', 'agent-router/deepseek-v4.1-flash');
  favorite.connections[0]!.protocol = 'anthropic-messages';
  favorite.connections[0]!.protocols = ['anthropic-messages'];
  setStoreState({ favorites: [favorite] });
  stubStoreActions(['loadFavorites']);

  const linkedProfile = profileFixture({
    harness: 'claude-desktop',
    name: 'cpa',
    model: 'agent-router/deepseek-v4.1-flash',
    modelFavorite: {
      favoriteId: favorite.id,
      connectionId: favorite.connections[0]!.id,
      appliedRevision: 1,
      projectionVersion: 1,
      baseline: {
        harness: 'claude-desktop',
        model: 'agent-router/deepseek-v4.1-flash',
        providerId: '',
        providerEndpoint: '',
        extras: {},
      },
    },
  });

  renderWithI18n(
    <HarnessCard
      harness={harnessFixture({
        id: 'claude-desktop',
        label: 'Claude Desktop',
        active: { official: true, name: 'official', baseUrl: '', model: '' },
        profiles: [linkedProfile],
      })}
      onAdd={() => {}}
      onEdit={() => {}}
      onOpenTemplate={() => {}}
      switching
    />,
  );

  fireEvent.click(screen.getByRole('button', { name: '使用此配置' }));
  expect(screen.getByRole('heading', { name: '激活配置？' })).toBeInTheDocument();
});

test('inline ping and standalone multi-model switcher work directly from the profile row', async () => {
  const updates: unknown[][] = [];
  setStoreState({
    probeProfile: async () => ({
      ok: true,
      status: 200,
      latencyMs: 86,
      models: ['deepseek-chat', 'glm-5'],
    }),
    updateProfile: async (...args: unknown[]) => {
      updates.push(args);
    },
  });
  renderWithI18n(
    <HarnessCard
      harness={harnessFixture({
        active: {
          name: 'multi-claude',
          baseUrl: 'https://api.example.com',
          model: 'deepseek-chat',
        },
        profiles: [
          profileFixture({
            name: 'multi-claude',
            model: 'deepseek-chat',
            extras: { modelMode: 'list', models: 'glm-5=GLM-5\nkimi-k2.5' },
          }),
        ],
      })}
      onAdd={() => {}}
      onEdit={() => {}}
    />,
  );

  fireEvent.click(screen.getByRole('button', { name: '测速 multi-claude' }));
  expect(await screen.findByText('86ms')).toBeInTheDocument();

  fireEvent.click(screen.getByRole('combobox', { name: '启动默认模型' }));
  fireEvent.click(screen.getByRole('option', { name: 'GLM-5 (glm-5)' }));
  await waitFor(() => expect(updates).toHaveLength(1));
  expect(updates[0]).toEqual([
    'claude',
    'multi-claude',
    {
      model: 'glm-5',
      extras: {
        modelMode: 'list',
        models: 'deepseek-chat\nglm-5=GLM-5\nkimi-k2.5',
      },
    },
  ]);
});
