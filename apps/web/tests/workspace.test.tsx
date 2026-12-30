import { expect, test } from '@rstest/core';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { ConfigurationFlow, flowEdge, flowNode } from '@/components/configuration-flow';
import { RecoveryTimeline } from '@/components/recovery-timeline';
import { Workspace } from '@/components/workspace';
import { ConfigurationSwitcher } from '@/components/workspace/configuration-switcher';
import { SwitchFlow } from '@/components/workspace/switch-flow';
import { configuredModel } from '@/lib/configured-model';
import { i18n } from '@/lib/i18n';
import { useAppStore } from '@/stores/app-store';
import {
  favoriteFixture,
  favoritePlanFixture,
  favoriteTargetFixture,
  harnessFixture,
  profileFixture,
  renderWithI18n,
  setStoreState,
  stubFetch,
  stubStoreActions,
} from './support';

test('identical routes render all edges immediately on every mount without measuring handles', () => {
  for (let attempt = 0; attempt < 3; attempt++) {
    const view = renderWithI18n(
      <SwitchFlow
        current={{ provider: 'same', model: 'same-model' }}
        candidate={{ provider: 'same', model: 'same-model' }}
        harness={harnessFixture({ id: 'pi', label: 'Pi' })}
      />,
    );
    const edges = view.container.querySelectorAll('.flow-edge-path');
    expect(edges).toHaveLength(4);
    for (const edge of edges) {
      expect(edge.getAttribute('d')).toMatch(/^M/);
      expect(edge.getAttribute('d')).not.toContain('NaN');
    }
    view.unmount();
  }
});

test('workspace shows the PowerShell env.ps1 command on Windows and keeps the env.sh hint', () => {
  setStoreState({
    envFile: 'C:\\Users\\Ada\\.harness-switch\\env.sh',
    envPsFile: 'C:\\Users\\Ada\\.harness-switch\\env.ps1',
    favorites: [],
    providers: [],
    drift: [],
    doctor: [],
    operations: [],
    harnesses: [harnessFixture({ id: 'claude', label: 'Claude Code' })],
  });
  stubStoreActions(['loadDoctor', 'loadDrift', 'loadOperations']);
  renderWithI18n(
    <Workspace
      selectedHarnessId="claude"
      onSelectHarness={() => {}}
      onNewProfile={() => {}}
      onEditProfile={() => {}}
      onCopyProfile={() => {}}
      onOpenTemplate={() => {}}
      onManageTemplates={() => {}}
      onCreateTemplate={() => {}}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: /写入文件与历史记录/ }));
  expect(screen.getByText('. "C:\\Users\\Ada\\.harness-switch\\env.ps1"')).toBeInTheDocument();
  expect(screen.getByText('Git Bash / WSL 仍可使用 env.sh。')).toBeInTheDocument();
});

test('workspace keeps the POSIX source command when no PowerShell env file exists', () => {
  setStoreState({
    envFile: '/home/ada/.harness-switch/env.sh',
    envPsFile: '',
    favorites: [],
    providers: [],
    drift: [],
    doctor: [],
    operations: [],
    harnesses: [harnessFixture({ id: 'claude', label: 'Claude Code' })],
  });
  stubStoreActions(['loadDoctor', 'loadDrift', 'loadOperations']);
  renderWithI18n(
    <Workspace
      selectedHarnessId="claude"
      onSelectHarness={() => {}}
      onNewProfile={() => {}}
      onEditProfile={() => {}}
      onCopyProfile={() => {}}
      onOpenTemplate={() => {}}
      onManageTemplates={() => {}}
      onCreateTemplate={() => {}}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: /写入文件与历史记录/ }));
  expect(screen.getByText('source /home/ada/.harness-switch/env.sh')).toBeInTheDocument();
  expect(screen.queryByText('Git Bash / WSL 仍可使用 env.sh。')).toBeNull();
});

test('workspace displays both the live route strip and the configuration switcher directly', () => {
  const profile = profileFixture({ harness: 'pi', name: 'current-profile' });
  setStoreState({
    favorites: [],
    providers: [],
    drift: [],
    doctor: [],
    operations: [],
    harnesses: [
      harnessFixture({
        id: 'pi',
        label: 'Pi',
        profiles: [profile],
        active: { name: profile.name, model: profile.model, baseUrl: profile.baseUrl },
      }),
    ],
  });
  stubStoreActions(['loadFavorites', 'loadProviders', 'loadDoctor', 'loadDrift', 'loadOperations']);
  let added = '';
  const view = renderWithI18n(
    <Workspace
      selectedHarnessId="pi"
      onSelectHarness={() => {}}
      onNewProfile={(id) => {
        added = id;
      }}
      onEditProfile={() => {}}
      onCopyProfile={() => {}}
      onOpenTemplate={() => {}}
      onManageTemplates={() => {}}
      onCreateTemplate={() => {}}
    />,
  );
  expect(screen.getByText('当前链路')).toBeInTheDocument();
  expect(view.container.querySelectorAll('.flow-edge-path')).toHaveLength(2);
  expect(screen.getAllByText('current-profile').length).toBeGreaterThan(0);
  expect(screen.getAllByText(profile.model).length).toBeGreaterThan(0);
  fireEvent.click(screen.getByRole('button', { name: '新建配置' }));
  expect(added).toBe('pi');
});

test('inactive empty workspace omits the empty route diagram and avoids duplicate create buttons', () => {
  setStoreState({
    favorites: [],
    providers: [],
    drift: [],
    doctor: [],
    operations: [],
    harnesses: [harnessFixture({ id: 'claude', label: 'Claude Code', active: null, profiles: [] })],
  });
  stubStoreActions(['loadFavorites', 'loadProviders', 'loadDoctor', 'loadDrift', 'loadOperations']);
  renderWithI18n(
    <Workspace
      selectedHarnessId="claude"
      onSelectHarness={() => {}}
      onNewProfile={() => {}}
      onEditProfile={() => {}}
      onCopyProfile={() => {}}
      onOpenTemplate={() => {}}
      onManageTemplates={() => {}}
      onCreateTemplate={() => {}}
    />,
  );
  expect(screen.queryByText('当前链路')).toBeNull();
  expect(screen.getByText('未启用自定义配置')).toBeInTheDocument();
  expect(screen.getAllByRole('button', { name: '新建配置' })).toHaveLength(1);
});

test('unified configuration workspace previews a selected favorite as an uncommitted branch', async () => {
  const favorite = favoriteFixture('daily', 'exact/request-id');
  const plan = favoritePlanFixture(favorite);
  setStoreState({
    favorites: [favorite],
    providers: [],
    harnesses: [
      harnessFixture({
        id: 'pi',
        label: 'Pi',
        active: { name: 'pi-current', model: 'gpt-5.6-terra', baseUrl: 'https://example.test' },
      }),
    ],
    favoriteTargets: { [favorite.id]: [favoriteTargetFixture(favorite)] },
    planFavorite: async () => {
      setStoreState({
        favoritePlan: { ...plan, items: plan.items.map((item) => ({ ...item, mode: 'activate' })) },
      });
    },
  });
  const actions = stubStoreActions([
    'loadFavorites',
    'loadProviders',
    'loadFavoriteBackups',
    'loadFavoriteTargets',
    'applyFavorite',
  ]);
  renderWithI18n(
    <ConfigurationSwitcher
      harness={useAppStore.getState().harnesses[0]!}
      onNewProfile={() => {}}
      onOpenTemplate={() => {}}
      onManageTemplates={() => {}}
      onCreateTemplate={() => {}}
      onEditProfile={() => {}}
      onCopyProfile={() => {}}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: '从模板创建配置' }));
  expect(screen.queryByRole('button', { name: '预览切换' })).toBeNull();
  fireEvent.click(await screen.findByRole('option', { name: 'daily' }));
  await screen.findByRole('dialog');
  expect(screen.getByRole('tab', { name: '当前与新链路' })).toBeInTheDocument();
  expect(screen.getByText('新链路')).toBeInTheDocument();
  expect(
    screen.getByText('这是 Pi 的预览目标，尚未写入；其他工具保持各自当前配置。'),
  ).toBeInTheDocument();
  expect(screen.getByText('gpt-5.6-terra')).toBeInTheDocument();
  await waitFor(() =>
    expect(screen.getByRole('button', { name: '确认保存并切换 1 个工具' })).toBeEnabled(),
  );
  expect(screen.queryByRole('checkbox', { name: 'Pi' })).toBeNull();
  expect(actions.applyFavorite).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: '确认保存并切换 1 个工具' }));
  await waitFor(() => expect(actions.applyFavorite).toHaveLength(1));
});

test('ambiguous channels require an explicit choice instead of silently switching credentials', async () => {
  const favorite = favoriteFixture('daily', 'model');
  favorite.connections.push({
    ...favorite.connections[0]!,
    id: '00000000-0000-4000-8000-000000000005',
    label: 'alternate',
  });
  const target = favoriteTargetFixture(favorite);
  target.connections.push({ ...target.connections[0]!, id: favorite.connections[1]!.id });
  setStoreState({
    favorites: [favorite],
    providers: [],
    harnesses: [harnessFixture({ id: 'pi', label: 'Pi' })],
    favoriteTargets: { [favorite.id]: [target] },
  });
  const actions = stubStoreActions([
    'loadFavorites',
    'loadProviders',
    'loadFavoriteBackups',
    'loadFavoriteTargets',
    'planFavorite',
  ]);
  renderWithI18n(
    <ConfigurationSwitcher
      harness={useAppStore.getState().harnesses[0]!}
      onNewProfile={() => {}}
      onOpenTemplate={() => {}}
      onManageTemplates={() => {}}
      onCreateTemplate={() => {}}
      onEditProfile={() => {}}
      onCopyProfile={() => {}}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: '从模板创建配置' }));
  fireEvent.click(await screen.findByRole('option', { name: 'daily' }));
  await waitFor(() =>
    expect(screen.getByRole('combobox', { name: '选择渠道' })).toBeInTheDocument(),
  );
  expect(screen.queryByRole('button', { name: /确认保存并切换/ })).toBeNull();
  fireEvent.click(screen.getByRole('combobox', { name: '选择渠道' }));
  fireEvent.click(screen.getByRole('option', { name: 'alternate · model' }));
  await waitFor(() => expect(actions.planFavorite).toHaveLength(1));
  expect(actions.planFavorite[0]![0]).toMatchObject({
    items: [{ harness: 'pi', connectionId: favorite.connections[1]!.id, mode: 'activate' }],
  });
});

function renderSwitcher(callbacks: { onManageTemplates?(): void; onCreateTemplate?(): void } = {}) {
  stubStoreActions(['loadFavorites', 'loadProviders', 'loadFavoriteBackups']);
  renderWithI18n(
    <ConfigurationSwitcher
      harness={useAppStore.getState().harnesses[0]!}
      onNewProfile={() => {}}
      onOpenTemplate={() => {}}
      onManageTemplates={callbacks.onManageTemplates ?? (() => {})}
      onCreateTemplate={callbacks.onCreateTemplate ?? (() => {})}
      onEditProfile={() => {}}
      onCopyProfile={() => {}}
    />,
  );
}

test('templates stay out of the tool page until the user has one', () => {
  setStoreState({
    favorites: [],
    providers: [],
    harnesses: [harnessFixture({ profiles: [profileFixture({ name: 'only' })] })],
  });
  renderSwitcher();
  expect(screen.getByRole('button', { name: '新建配置' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '从模板创建配置' })).toBeNull();
  expect(screen.queryByRole('button', { name: '管理模板' })).toBeNull();
  expect(screen.queryByText(/共用同一供应商/)).toBeNull();
});

test('two configurations on one provider earn the suggestion to make a template', () => {
  const opened: string[] = [];
  setStoreState({
    favorites: [],
    providers: [],
    harnesses: [
      harnessFixture({
        profiles: [
          profileFixture({ name: 'work', providerId: 'acme' }),
          profileFixture({ name: 'home', providerId: 'acme' }),
          profileFixture({ name: 'other', providerId: 'zeta' }),
        ],
      }),
    ],
  });
  renderSwitcher({ onCreateTemplate: () => opened.push('create') });
  expect(screen.getByText(/有 2 个配置共用同一供应商/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '新建模板' }));
  expect(opened).toEqual(['create']);
});

test('once a template exists the page offers it and a way to manage templates', () => {
  const opened: string[] = [];
  setStoreState({
    favorites: [favoriteFixture('daily', 'model')],
    providers: [],
    harnesses: [
      harnessFixture({
        profiles: [
          profileFixture({ name: 'work', providerId: 'acme' }),
          profileFixture({ name: 'home', providerId: 'acme' }),
        ],
      }),
    ],
  });
  renderSwitcher({ onManageTemplates: () => opened.push('manage') });
  expect(screen.getByRole('button', { name: '从模板创建配置' })).toBeInTheDocument();
  expect(screen.queryByText(/共用同一供应商/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '管理模板' }));
  expect(opened).toEqual(['manage']);
});

test('templates already linked on this tool stay visible but marked as already configured', () => {
  const favorite = favoriteFixture('daily', 'model');
  const other = {
    ...favoriteFixture('spare', 'other'),
    id: '00000000-0000-4000-8000-000000000099',
  };
  const harness = harnessFixture({
    id: 'pi',
    label: 'Pi',
    profiles: [
      profileFixture({
        harness: 'pi',
        name: 'main',
        modelFavorite: {
          favoriteId: favorite.id,
          connectionId: favorite.connections[0]!.id,
          appliedRevision: 1,
          projectionVersion: 1,
          baseline: {
            harness: 'pi',
            model: 'model',
            providerId: '',
            providerEndpoint: '',
            extras: {},
          },
        },
      }),
    ],
  });
  setStoreState({
    favorites: [favorite, other],
    providers: [],
    harnesses: [harness],
  });
  stubStoreActions(['loadFavorites', 'loadProviders', 'loadFavoriteBackups']);
  renderWithI18n(
    <ConfigurationSwitcher
      harness={harness}
      onNewProfile={() => {}}
      onOpenTemplate={() => {}}
      onManageTemplates={() => {}}
      onCreateTemplate={() => {}}
      onEditProfile={() => {}}
      onCopyProfile={() => {}}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: '从模板创建配置' }));
  expect(document.body.textContent?.includes('daily')).toBe(true);
  expect(document.body.textContent?.includes('spare')).toBe(true);
  expect(document.body.textContent?.includes('已有配置')).toBe(true);
});

test('rapid timeline selection keeps the latest preview and restores that exact fingerprint', async () => {
  const pending = new Map<string, (value: unknown) => void>();
  stubFetch(
    (url) =>
      new Promise((resolve) => {
        pending.set(url, resolve);
      }),
  );
  setStoreState({
    harnesses: [],
    favoriteBackups: [
      {
        id: 'first',
        createdAt: '2026-09-05T01:00:00Z',
        reason: 'change',
        context: { action: 'update', name: 'first' },
      },
      {
        id: 'second',
        createdAt: '2026-09-05T00:00:00Z',
        reason: 'change',
        context: { action: 'update', name: 'second' },
      },
    ],
  });
  const actions = stubStoreActions(['loadFavoriteBackups', 'restoreFavoriteBackup']);
  renderWithI18n(<RecoveryTimeline />);
  fireEvent.click(screen.getByRole('button', { name: /first/ }));
  fireEvent.click(screen.getByRole('button', { name: /second/ }));
  await act(async () => {
    pending.get('/api/model-favorites/backups/second/preview')!(response('second'));
  });
  await waitFor(() => expect(screen.getByText('/second.json')).toBeInTheDocument());
  await act(async () => {
    pending.get('/api/model-favorites/backups/first/preview')!(response('first'));
  });
  expect(screen.queryByText('/first.json')).toBeNull();
  expect(useAppStore.getState().favoriteBackupPreview?.id).toBe('second');
  expect(actions.restoreFavoriteBackup).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: '全局恢复到此时' }));
  await waitFor(() =>
    expect(actions.restoreFavoriteBackup).toEqual([['second', 'second-fingerprint']]),
  );
});

test('a cleared or superseded switch preview cannot reappear after navigation', async () => {
  const favorite = favoriteFixture('daily', 'model');
  let respond!: (value: unknown) => void;
  stubFetch(
    () =>
      new Promise((resolve) => {
        respond = resolve;
      }),
  );
  const work = useAppStore
    .getState()
    .planFavorite({ favoriteId: favorite.id, expectedRevision: 1, items: [] });
  useAppStore.getState().clearFavoritePlan();
  respond({ data: favoritePlanFixture(favorite) });
  await work;
  expect(useAppStore.getState().favoritePlan).toBeNull();
});

const response = (id: string) => ({
  data: {
    id,
    fingerprint: id + '-fingerprint',
    files: [{ key: 'store/favorites', path: '/' + id + '.json', action: 'replace' }],
  },
});

test('model labels distinguish explicit defaults, role mappings and tool-selected defaults', () => {
  const profile = profileFixture({
    harness: 'claude',
    model: '',
    extras: { sonnetModel: 'glm-flash', opusModel: 'glm-flash' },
  });
  expect(configuredModel(profile, i18n.t.bind(i18n))).toBe('按角色映射');
  expect(configuredModel(profile, i18n.t.bind(i18n), 'explicit-model')).toBe('explicit-model');
  expect(configuredModel({ ...profile, extras: {} }, i18n.t.bind(i18n))).toBe('由工具选择默认模型');
});

test('shared graph keeps tool actions clickable and blocks unavailable tools', () => {
  let calls = 0;
  const view = renderWithI18n(
    <ConfigurationFlow
      nodes={[
        flowNode('source', 24, 40, { kind: 'source', label: 'source', value: 'source' }),
        flowNode('tool', 606, 40, {
          kind: 'tool',
          label: 'tool',
          value: 'available',
          action: () => {
            calls++;
          },
        }),
        flowNode('blocked', 606, 120, {
          kind: 'tool',
          label: 'tool',
          value: 'blocked',
          disabled: true,
          action: () => {
            calls++;
          },
        }),
      ]}
      edges={[flowEdge('source', 'tool')]}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'available' }));
  expect(calls).toBe(1);
  fireEvent.click(view.container.querySelector('[data-id="tool"]')!);
  expect(calls).toBe(2);
  fireEvent.click(view.container.querySelector('[data-id="blocked"]')!);
  expect(calls).toBe(2);
  expect(screen.getByRole('button', { name: 'blocked' })).toBeDisabled();
});
