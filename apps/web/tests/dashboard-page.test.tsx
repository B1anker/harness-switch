import { expect, test } from '@rstest/core';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { DashboardPage } from '@/pages/dashboard-page';
import {
  favoriteFixture,
  harnessFixture,
  profileFixture,
  setStoreState,
  stubStoreActions,
} from './support';

test('unified history view exposes checkpoints, WAL operations, and security audit from the top rail', () => {
  setDashboardState();
  const actions = stubStoreActions(['loadFavoriteBackups', 'loadOperations', 'loadAudit']);
  render(<DashboardPage />);
  fireEvent.click(screen.getByRole('tab', { name: '恢复时间线' }));
  expect(screen.getByRole('heading', { name: '恢复时间线' })).toBeInTheDocument();
  expect(actions.loadFavoriteBackups).toHaveLength(1);

  fireEvent.click(screen.getByRole('tab', { name: '单步撤销记录' }));
  expect(actions.loadOperations).toContainEqual([]);

  fireEvent.click(screen.getByRole('tab', { name: '安全审计' }));
  expect(actions.loadAudit).toHaveLength(1);
});

function setDashboardState() {
  const claudeProfile = profileFixture({ name: 'claude-main' });
  const codexProfile = profileFixture({
    harness: 'codex',
    name: 'codex-main',
    model: 'gpt-5.4',
  });
  setStoreState({
    harnesses: [
      harnessFixture({
        active: { name: 'claude-main', baseUrl: claudeProfile.baseUrl, model: claudeProfile.model },
        profiles: [claudeProfile],
      }),
      harnessFixture({
        id: 'codex',
        label: 'Codex',
        active: { name: 'codex-main', baseUrl: codexProfile.baseUrl, model: codexProfile.model },
        profiles: [codexProfile],
      }),
    ],
    currentUser: 'root',
    users: [
      { username: 'root', uid: 0, gid: 0, homeDir: '/root', current: true, manageable: true },
      {
        username: 'alice',
        uid: 1000,
        gid: 1000,
        homeDir: '/home/alice',
        current: false,
        manageable: true,
      },
    ],
    usersLoading: false,
    notice: null,
    favorites: [],
    loadFavorites: async () => {},
    loadFavoriteBackups: async () => {},
    providers: [],
    drift: [],
    doctor: [],
    doctorUpdatedAvailable: false,
    scan: [],
    scanLoading: false,
    scanError: null,
    loadProviders: async () => {},
    loadDrift: async () => {},
    loadDoctor: async () => {},
    loadOperations: async () => {},
    loadAudit: async () => {},
    loadScan: async () => {},
  });
}

test('switches the visible harness directly on the first screen without an extra hop', () => {
  setDashboardState();

  render(<DashboardPage />);

  fireEvent.click(screen.getByRole('button', { name: '配置迁移' }));
  expect(screen.getByRole('heading', { name: '配置迁移' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '关闭对话框' }));

  const claudeTab = screen.getByRole('tab', { name: /Claude Code/ });
  expect(claudeTab).toHaveAttribute('aria-selected', 'true');

  // Hide Codex into the collapsible section, then restore it.
  fireEvent.click(screen.getByRole('button', { name: '收起 Codex' }));
  expect(screen.getByRole('button', { name: '已收起工具（1）' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '已收起工具（1）' }));
  fireEvent.click(screen.getByRole('button', { name: '移回主列表' }));
  expect(screen.queryByRole('button', { name: /已收起工具/ })).toBeNull();
  window.localStorage.removeItem('hsw:sidebar-tools:v1');
  expect(
    within(screen.getByRole('tabpanel', { name: /Claude Code/ })).getAllByText('claude-main'),
  ).not.toHaveLength(0);

  const codexTab = screen.getByRole('tab', { name: /Codex/ });
  fireEvent.click(codexTab);

  expect(codexTab).toHaveAttribute('aria-selected', 'true');
  expect(
    within(screen.getByRole('tabpanel', { name: /Codex/ })).getAllByText('codex-main'),
  ).not.toHaveLength(0);
  expect(
    within(screen.getByRole('tabpanel', { name: /Codex/ })).queryAllByText('claude-main'),
  ).toHaveLength(0);
});

test('the header opens the vault dialog and command palette', async () => {
  const spare = profileFixture({ name: 'claude-spare', model: 'claude-opus-4-6' });
  setDashboardState();
  setStoreState({
    harnesses: [
      harnessFixture({
        active: { name: 'claude-main', baseUrl: 'https://api.example.com/v1', model: 'sonnet' },
        profiles: [profileFixture({ name: 'claude-main' }), spare],
      }),
    ],
  });
  const actions = stubStoreActions(['activateProfile']);
  // Opening the vault loads what references each entry.
  stubStoreActions(['loadFavorites']);

  render(<DashboardPage />);

  fireEvent.click(screen.getByRole('button', { name: '供应商与密钥' }));
  expect(screen.getByRole('heading', { name: '供应商与密钥' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '关闭对话框' }));

  // Command palette opens via Ctrl+K / Meta+K and quick-switches a profile in one step.
  fireEvent.keyDown(window, { key: 'k', metaKey: true });
  const palette = screen.getByRole('dialog');
  expect(
    within(palette).getByPlaceholderText('搜索工具、配置档案、模板或操作…'),
  ).toBeInTheDocument();
  fireEvent.click(within(palette).getByText('claude-spare'));
  await waitFor(() =>
    expect(actions.activateProfile).toEqual([['claude', 'claude-spare', undefined]]),
  );

  const userMenuButton = screen.getByRole('button', { name: '当前本地用户' });
  expect(userMenuButton).toHaveTextContent('root');
  fireEvent.click(userMenuButton);
  expect(screen.getByRole('menuitemradio', { name: 'alice' })).toBeInTheDocument();
  expect(screen.getByRole('menuitem', { name: '退出' })).toBeInTheDocument();
  fireEvent.pointerDown(document.body);
  expect(screen.queryByRole('menu')).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: '配置迁移' }));
  fireEvent.click(screen.getByRole('tab', { name: '其他本地用户' }));
  expect(screen.getByText(/复制到 root/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '关闭对话框' }));
});

test('an unmanageable user cannot be selected and says why', () => {
  setDashboardState();
  let selected = '';
  setStoreState({
    users: [
      { username: 'root', uid: 0, gid: 0, homeDir: '/root', current: true, manageable: true },
      {
        username: 'alice',
        uid: 1000,
        gid: 1000,
        homeDir: '/home/alice',
        current: false,
        manageable: false,
        blockCode: 'user.block.homeUnsearchable',
        blockData: { username: 'alice', home: '/home/alice' },
      },
    ],
    switchUser: async (username: string) => {
      selected = username;
    },
  });

  render(<DashboardPage />);
  fireEvent.click(screen.getByRole('button', { name: '当前本地用户' }));

  const entry = screen.getByRole('menuitemradio', { name: /alice/ });
  expect(entry).toBeDisabled();
  expect(entry).toHaveTextContent('没有权限访问');
  expect(entry.textContent ?? '').not.toContain('/home/alice');
  expect(entry).toHaveAttribute('title', '没有权限访问 — /home/alice');
  expect(entry.className).not.toContain('hover:bg-accent');
  expect(entry.className).toContain('cursor-default');

  fireEvent.click(entry);
  expect(selected).toBe('');
});

test('a selectable user keeps a pointer and hover state', () => {
  setDashboardState();

  render(<DashboardPage />);
  fireEvent.click(screen.getByRole('button', { name: '当前本地用户' }));

  const entry = screen.getByRole('menuitemradio', { name: 'alice' });
  expect((entry as HTMLButtonElement).disabled).toBe(false);
  expect(entry.className).toContain('cursor-pointer');
  expect(entry.className).toContain('hover:bg-accent');
  const current = screen.getByRole('menuitemradio', { name: 'root' });
  expect(current).toBeDisabled();
  expect(current.className).not.toContain('hover:bg-accent');
});

test('a user whose block code this build does not know still reads as a sentence', () => {
  setDashboardState();
  setStoreState({
    users: [
      { username: 'root', uid: 0, gid: 0, homeDir: '/root', current: true, manageable: true },
      {
        username: 'alice',
        uid: 1000,
        gid: 1000,
        homeDir: '/home/alice',
        current: false,
        manageable: false,
        blockCode: 'user.block.inventedLater',
      },
    ],
  });

  render(<DashboardPage />);
  fireEvent.click(screen.getByRole('button', { name: '当前本地用户' }));

  const entry = screen.getByRole('menuitemradio', { name: /alice/ });
  expect(entry).toBeDisabled();
  expect(entry).toHaveTextContent('未知错误');
});

test('the top rail exposes workspace, templates, and recovery timeline as primary destinations', () => {
  setDashboardState();

  render(<DashboardPage />);

  const rail = screen.getByRole('tablist', { name: '主导航' });
  expect(
    within(rail)
      .getAllByRole('tab')
      .map((tab) => tab.textContent),
  ).toEqual(['工作台', '模板', '用量与会话', '恢复时间线']);

  fireEvent.click(within(rail).getByRole('tab', { name: '模板' }));
  expect(screen.getByRole('heading', { name: '模板库' })).toBeInTheDocument();
  expect(screen.queryByRole('navigation', { name: '路径导航' })).toBeNull();
});

test('the first screen opens directly on the configuration list and folds secondary details', () => {
  setDashboardState();
  setStoreState({ operations: [], operationsLoading: false, operationsError: null });

  render(<DashboardPage />);

  expect(screen.queryByRole('button', { name: '查看详情' })).toBeNull();
  expect(screen.queryByRole('heading', { name: '写入目标' })).toBeNull();
  expect(screen.queryByRole('heading', { name: '诊断' })).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: /详情/ }));
  expect(screen.getByRole('heading', { name: '写入目标' })).toBeVisible();
  expect(screen.getByRole('heading', { name: '环境变量文件兼容性' })).toBeVisible();
  expect(screen.getByRole('heading', { name: '诊断' })).toBeVisible();
  expect(screen.getByRole('button', { name: '查看详情' })).toBeVisible();
  expect(screen.queryByText('操作记录')).toBeNull();
});

test('a doctor warning surfaces as a banner above the configuration list on the first screen', () => {
  setDashboardState();
  setStoreState({
    doctor: [
      {
        harness: 'claude',
        checks: [
          {
            id: 'claude.install',
            status: 'warn',
            code: 'doctor.check.installMissing',
            data: { bin: 'claude' },
          },
        ],
      },
    ],
  });

  render(<DashboardPage />);

  const banner = screen.getByRole('button', { name: '查看详情' }).closest('section')!;
  expect(banner).toBeVisible();
  expect(within(banner).getByText('1 项警告')).toBeInTheDocument();
});

test('templates opened from a tool offer a contextual breadcrumb back to that tool', () => {
  setDashboardState();
  setStoreState({
    favorites: [favoriteFixture('daily', 'model')],
    operations: [],
  });

  render(<DashboardPage />);

  fireEvent.click(screen.getByRole('button', { name: '管理模板' }));
  expect(screen.getByRole('heading', { name: '模板库' })).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: '模板' })).toHaveAttribute('aria-selected', 'true');

  fireEvent.click(screen.getByRole('button', { name: '返回 Claude Code' }));
  expect(screen.getByRole('heading', { name: 'Claude Code 配置与切换' })).toBeInTheDocument();
});

test('reopens on a stored non-first agent after a reload', () => {
  setDashboardState();
  localStorage.setItem('hs-harness', 'codex');

  render(<DashboardPage />);

  expect(screen.getByRole('tab', { name: /Codex/ })).toHaveAttribute('aria-selected', 'true');
  expect(screen.getByRole('tab', { name: /Claude Code/ })).toHaveAttribute(
    'aria-selected',
    'false',
  );
});

test('a stored choice survives an async harness list without being reset to the first item', () => {
  setStoreState({ harnesses: [] });
  localStorage.setItem('hs-harness', 'codex');
  render(<DashboardPage />);
  expect(screen.queryByRole('tab', { name: /Codex/ })).toBeNull();

  act(() => {
    setDashboardState();
  });
  expect(screen.getByRole('tab', { name: /Codex/ })).toHaveAttribute('aria-selected', 'true');
});

test('choosing an agent persists it by harness id', () => {
  setDashboardState();

  render(<DashboardPage />);
  fireEvent.click(screen.getByRole('tab', { name: /Codex/ }));

  expect(localStorage.getItem('hs-harness')).toBe('codex');
  expect(screen.getByRole('tab', { name: /Codex/ })).toHaveAttribute('aria-selected', 'true');
});

test('falls back to the first agent when the stored agent no longer exists', () => {
  setDashboardState();
  localStorage.setItem('hs-harness', 'dsh');

  render(<DashboardPage />);

  expect(screen.getByRole('tab', { name: /Claude Code/ })).toHaveAttribute('aria-selected', 'true');
});

test('defaults to the first agent when nothing was saved or the value is unknown', () => {
  setDashboardState();
  render(<DashboardPage />);
  expect(screen.getByRole('tab', { name: /Claude Code/ })).toHaveAttribute('aria-selected', 'true');

  cleanup();
  localStorage.setItem('hs-harness', 'not-a-harness');
  render(<DashboardPage />);
  expect(screen.getByRole('tab', { name: /Claude Code/ })).toHaveAttribute('aria-selected', 'true');
});
