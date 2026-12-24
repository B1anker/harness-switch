import { beforeEach, expect, test } from '@rstest/core';
import { ERROR_CODES } from '@seaveyon/harness-switch-shared';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { GistPane } from '@/components/transfer/gist-pane';
import { useAppStore } from '@/stores/app-store';
import { recordRequests, routes, setStoreState, status, stubFetch } from '../support';

beforeEach(() => {
  setStoreState({ loadHarnesses: async () => {} });
});

test('shows a loading state until the connection status returns', async () => {
  let resolveStatus: ((value: { connected: boolean }) => void) | undefined;
  stubFetch(async (url) => {
    if (String(url).endsWith('/api/github/status')) {
      return await new Promise<{ connected: boolean }>((resolve) => {
        resolveStatus = resolve;
      });
    }
    throw new Error(`unexpected ${url}`);
  });

  render(<GistPane onDone={() => {}} />);

  expect(screen.getByText('正在读取 GitHub 连接状态…')).toBeInTheDocument();
  expect(screen.queryByText(/获取设备授权码/)).toBeNull();

  resolveStatus?.({ connected: false });
  expect(await screen.findByText(/获取设备授权码/)).toBeInTheDocument();
});

test('reuses a cached status instead of fetching again on remount', async () => {
  const { handler, requests } = recordRequests(
    routes({
      '/api/github/status': {
        connected: true,
        username: 'octocat',
        lastSyncedAt: '2026-08-28T10:00:00Z',
      },
    }),
  );
  stubFetch(handler);

  const first = render(<GistPane onDone={() => {}} />);
  expect(await screen.findByText('octocat')).toBeInTheDocument();
  expect(requests.filter((r) => r.path === '/api/github/status')).toHaveLength(1);
  first.unmount();

  render(<GistPane onDone={() => {}} />);
  expect(screen.getByText('octocat')).toBeInTheDocument();
  expect(screen.queryByText('正在读取 GitHub 连接状态…')).toBeNull();
  expect(requests.filter((r) => r.path === '/api/github/status')).toHaveLength(1);
});

test('shows device code tab and token login tab when disconnected', async () => {
  stubFetch(routes({ '/api/github/status': { connected: false } }));

  render(<GistPane onDone={() => {}} />);

  await waitFor(() => {
    expect(screen.getByText(/获取设备授权码/)).toBeInTheDocument();
  });

  // Switch to Token tab
  fireEvent.click(screen.getByText('Token 登录'));
  expect(screen.getByPlaceholderText(/输入具有 gist 权限的 GitHub Token/)).toBeInTheDocument();
  // The label used to be hardcoded Chinese; it is a catalog key now.
  expect(screen.getByLabelText('Personal Access Token')).toBeInTheDocument();
});

test('shows connected account and pushes config to cloud', async () => {
  const { handler, requests } = recordRequests(
    routes({
      '/api/github/status': {
        connected: true,
        username: 'octocat',
        avatarUrl: 'https://github.com/images/octocat.png',
        lastSyncedAt: '2026-08-28T10:00:00Z',
      },
      '/api/github/push': {
        ok: true,
        gistId: 'gist_123',
        gistUpdatedAt: '2026-08-28T12:00:00Z',
        lastSyncedAt: '2026-08-28T12:00:00Z',
        exportedProfilesCount: 5,
        exportedVaultCount: 2,
      },
    }),
  );
  stubFetch(handler);

  render(<GistPane onDone={() => {}} />);

  await waitFor(() => {
    expect(screen.getByText('octocat')).toBeInTheDocument();
  });

  // Enter push passphrase
  const passphraseInput = screen.getByPlaceholderText('用于端到端加密与解密的密码');
  fireEvent.change(passphraseInput, { target: { value: 'my-sync-secret' } });

  const pushButtons = screen.getAllByRole('button', { name: '上传到云端' });
  const pushSubmitBtn = pushButtons[pushButtons.length - 1]!;
  fireEvent.click(pushSubmitBtn);

  await waitFor(() => {
    expect(requests.some((r) => r.path === '/api/github/push')).toBe(true);
  });

  const pushReq = requests.find((r) => r.path === '/api/github/push');
  expect(JSON.parse(pushReq?.body ?? '{}')).toEqual({
    passphrase: 'my-sync-secret',
    includeCodexLoginCache: true,
  });
});

test('handles manual check device code flow', async () => {
  const { handler, requests } = recordRequests(
    routes({
      '/api/github/status': { connected: false },
      '/api/github/device/code': {
        deviceCode: 'mock-device-code',
        userCode: '1234-ABCD',
        verificationUri: 'https://github.com/login/device',
        expiresIn: 900,
        interval: 5,
      },
      '/api/github/device/poll': { status: 'authorized', username: 'octocat' },
    }),
  );
  stubFetch(handler);

  render(<GistPane onDone={() => {}} />);

  const getCodeBtn = await screen.findByText('获取设备授权码');
  fireEvent.click(getCodeBtn);

  const checkBtn = await screen.findByText('立即检查');
  fireEvent.click(checkBtn);

  await waitFor(() => {
    expect(requests.some((r) => r.path === '/api/github/device/poll')).toBe(true);
  });
  expect(await screen.findByText(/GitHub 授权成功，欢迎 octocat/)).toBeInTheDocument();
});

test('pulling reviews the cloud backup with the shared import step', async () => {
  const { handler, requests } = recordRequests(
    routes({
      '/api/github/status': { connected: true, username: 'octocat', gistId: 'gist_1234567890' },
      '/api/github/pull/preview': (_url: string, init: RequestInit) => {
        const request = JSON.parse(String(init.body ?? '{}')) as {
          conflictPolicy?: 'skip' | 'overwrite';
          restoreActive?: boolean;
        };
        return {
          gistUpdatedAt: '2026-08-28T12:00:00Z',
          preview: {
            exportedAt: '2026-08-28T11:59:00Z',
            profileCount: 3,
            providerCount: 1,
            harnesses: [{ harness: 'claude', profiles: 3 }],
            conflicts: [{ harness: 'claude', name: 'main' }],
            activeCount: 0,
            conflictPolicy: request.conflictPolicy ?? 'skip',
            restoreActive: request.restoreActive === true,
            codexActivationAuthEffect: 'none',
            codexLoginCache: { available: false, targetExists: false, migrationNeeded: false },
          },
        };
      },
      '/api/github/pull': {
        ok: true,
        imported: 3,
        overwritten: 1,
        skipped: 0,
        providersCopied: 1,
        activeRestored: 0,
        codexLoginCacheMigrated: false,
        warnings: [],
      },
    }),
  );
  stubFetch(handler);

  let done = 0;
  render(<GistPane onDone={() => (done += 1)} />);
  fireEvent.click(await screen.findByText('从云端拉取'));

  fireEvent.change(screen.getByPlaceholderText('上传时设置的同步主密码'), {
    target: { value: 'my-sync-secret' },
  });
  fireEvent.click(screen.getByRole('button', { name: /检查云端备份/ }));

  expect(await screen.findByText('云端备份检查结果')).toBeInTheDocument();
  expect(screen.getByText('3 个配置')).toBeInTheDocument();
  expect(screen.getByText(/同名项：Claude Code \/ main/)).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: '确认导入' }));
  fireEvent.click(await screen.findByRole('button', { name: '安全导入' }));

  await waitFor(() => expect(requests.some((r) => r.path === '/api/github/pull')).toBe(true));
  const pullReq = requests.find((r) => r.path === '/api/github/pull');
  expect(JSON.parse(pullReq?.body ?? '{}')).toEqual({
    passphrase: 'my-sync-secret',
    conflictPolicy: 'skip',
    restoreActive: true,
    migrateCodexLoginCache: true,
  });
  await waitFor(() => expect(done).toBe(1));
  // Both sources report through the same builder, so the counts read the same way.
  const notice = useAppStore.getState().notice ?? [];
  expect(notice[0]?.key).toBe('transfer.importedSummary');
  expect(String(notice[0]?.params?.parts)).toContain('新增 3 项');
  expect(String(notice[0]?.params?.parts)).toContain('覆盖 1 项');
});

test('shows why inspecting the cloud backup failed', async () => {
  stubFetch(
    routes({
      '/api/github/status': { connected: true, username: 'octocat', gistId: 'gist_1234567890' },
      '/api/github/pull/preview': status(400, { code: ERROR_CODES.transferDecryptFailed }),
    }),
  );

  render(<GistPane onDone={() => {}} />);
  fireEvent.click(await screen.findByText('从云端拉取'));
  fireEvent.change(screen.getByPlaceholderText('上传时设置的同步主密码'), {
    target: { value: 'wrong-password' },
  });
  fireEvent.click(screen.getByRole('button', { name: /检查云端备份/ }));

  expect(await screen.findByText('迁移密码错误或导出文件已损坏')).toBeInTheDocument();
  expect(screen.queryByText('云端备份检查结果')).toBeNull();
});

test('shows specific favorite validation details and can retry the check', async () => {
  let attempts = 0;
  stubFetch(
    routes({
      '/api/github/status': { connected: true, username: 'octocat', gistId: 'gist_1234567890' },
      '/api/github/pull/preview': () => {
        attempts += 1;
        return attempts === 1
          ? status(400, {
              code: ERROR_CODES.transferFavoriteVersionConflict,
              data: { count: 2, sample: 'daily-template' },
            })
          : status(400, {
              code: ERROR_CODES.transferFavoriteMissing,
              data: { profile: 'pi/daily', favorite: 'favorite-id-123' },
            });
      },
    }),
  );

  render(<GistPane onDone={() => {}} />);
  fireEvent.click(await screen.findByText('从云端拉取'));
  fireEvent.change(screen.getByPlaceholderText('上传时设置的同步主密码'), {
    target: { value: 'wrong-password' },
  });
  fireEvent.click(screen.getByRole('button', { name: /检查云端备份/ }));

  expect(await screen.findByText(/2 项模板收藏.*daily-template/)).toBeInTheDocument();
  expect(screen.queryByText('云端备份检查结果')).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: /检查云端备份/ }));
  expect(
    await screen.findByText(/配置 pi\/daily 关联的模板收藏 favorite-id-123 不在备份中/),
  ).toBeInTheDocument();
  expect(screen.queryByText(/2 项模板收藏/)).toBeNull();
  expect(attempts).toBe(2);
});

test('offers dropping broken references when favorite links and active states are broken', async () => {
  let previews = 0;
  let pullBody: Record<string, unknown> | undefined;
  const { handler, requests } = recordRequests(
    routes({
      '/api/github/status': { connected: true, username: 'octocat', gistId: 'gist_1234567890' },
      '/api/github/pull/preview': (_url: string, init: RequestInit) => {
        previews += 1;
        const request = JSON.parse(String(init.body ?? '{}')) as {
          conflictPolicy?: 'skip' | 'overwrite';
          restoreActive?: boolean;
          dropBrokenReferences?: boolean;
        };
        if (!request.dropBrokenReferences) {
          return status(400, {
            code: ERROR_CODES.transferFavoriteConnectionMissing,
            data: {
              profile: 'dsh/cpa-agent-router',
              favorite: 'cpa',
              connection: 'd971ac94-33ac-48f7-9aef-8160f4369c39',
            },
          });
        }
        return {
          gistUpdatedAt: '2026-08-28T12:00:00Z',
          preview: {
            exportedAt: '2026-08-28T11:59:00Z',
            profileCount: 1,
            providerCount: 1,
            harnesses: [{ harness: 'dsh', profiles: 1 }],
            conflicts: [],
            activeCount: 0,
            conflictPolicy: request.conflictPolicy ?? 'skip',
            restoreActive: request.restoreActive === true,
            dropBrokenReferences: true,
            brokenFavoriteLinks: [
              {
                harness: 'dsh',
                profile: 'cpa-agent-router',
                code: ERROR_CODES.transferFavoriteConnectionMissing,
                data: {
                  profile: 'dsh/cpa-agent-router',
                  favorite: 'cpa',
                  connection: 'd971ac94-33ac-48f7-9aef-8160f4369c39',
                },
              },
            ],
            brokenActiveStates: [{ harness: 'dsh', profile: 'missing-router' }],
            codexActivationAuthEffect: 'none',
            codexLoginCache: { available: false, targetExists: false, migrationNeeded: false },
          },
        };
      },
      '/api/github/pull': (_url: string, init: RequestInit) => {
        pullBody = JSON.parse(String(init.body ?? '{}'));
        return {
          ok: true,
          imported: 1,
          overwritten: 0,
          skipped: 0,
          providersCopied: 1,
          activeRestored: 0,
          codexLoginCacheMigrated: false,
          warnings: [],
        };
      },
    }),
  );
  stubFetch(handler);

  render(<GistPane onDone={() => {}} />);
  fireEvent.click(await screen.findByText('从云端拉取'));
  fireEvent.change(screen.getByPlaceholderText('上传时设置的同步主密码'), {
    target: { value: 'my-sync-secret' },
  });
  fireEvent.click(screen.getByRole('button', { name: /检查云端备份/ }));

  expect(
    await screen.findByText(
      /配置 dsh\/cpa-agent-router 关联的模板《cpa》缺少连接 d971ac94-33ac-48f7-9aef-8160f4369c39/,
    ),
  ).toBeInTheDocument();
  expect(screen.queryByText('云端备份检查结果')).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: '丢弃损坏引用并继续导入' }));

  expect(await screen.findByText('云端备份检查结果')).toBeInTheDocument();
  expect(previews).toBe(2);
  expect(
    screen.getByText('将丢弃 1 个损坏的模板关联，以下配置会作为独立配置导入：'),
  ).toBeInTheDocument();
  expect(
    screen.getByText('将忽略 1 个无效的激活状态（引用的配置不在备份中）：'),
  ).toBeInTheDocument();
  expect(
    screen.getByText('导出文件中的激活状态引用了不存在的配置 dsh / missing-router'),
  ).toBeInTheDocument();
  const previewRequests = requests.filter((r) => r.path === '/api/github/pull/preview');
  expect(JSON.parse(String(previewRequests[1]?.body ?? '{}'))).toMatchObject({
    dropBrokenReferences: true,
  });

  fireEvent.click(screen.getByRole('button', { name: '确认导入' }));
  fireEvent.click(await screen.findByRole('button', { name: '安全导入' }));

  await waitFor(() => expect(requests.some((r) => r.path === '/api/github/pull')).toBe(true));
  expect(pullBody).toMatchObject({
    passphrase: 'my-sync-secret',
    conflictPolicy: 'skip',
    restoreActive: true,
    migrateCodexLoginCache: true,
    dropBrokenReferences: true,
  });
});

test('offers repair when the backup only fails on a missing active profile', async () => {
  let previews = 0;
  stubFetch(
    routes({
      '/api/github/status': { connected: true, username: 'octocat', gistId: 'gist_1234567890' },
      '/api/github/pull/preview': (_url: string, init: RequestInit) => {
        previews += 1;
        const request = JSON.parse(String(init.body ?? '{}')) as {
          dropBrokenReferences?: boolean;
        };
        if (!request.dropBrokenReferences) {
          return status(400, {
            code: ERROR_CODES.transferActiveProfileMissing,
            data: { harness: 'dsh', profile: 'cpa-agent-router' },
          });
        }
        return {
          gistUpdatedAt: '2026-08-28T12:00:00Z',
          preview: {
            exportedAt: '2026-08-28T11:59:00Z',
            profileCount: 1,
            providerCount: 1,
            harnesses: [{ harness: 'dsh', profiles: 1 }],
            conflicts: [],
            activeCount: 0,
            conflictPolicy: 'skip',
            restoreActive: true,
            dropBrokenReferences: true,
            brokenActiveStates: [{ harness: 'dsh', profile: 'cpa-agent-router' }],
            codexActivationAuthEffect: 'none',
            codexLoginCache: { available: false, targetExists: false, migrationNeeded: false },
          },
        };
      },
    }),
  );

  render(<GistPane onDone={() => {}} />);
  fireEvent.click(await screen.findByText('从云端拉取'));
  fireEvent.change(screen.getByPlaceholderText('上传时设置的同步主密码'), {
    target: { value: 'my-sync-secret' },
  });
  fireEvent.click(screen.getByRole('button', { name: /检查云端备份/ }));

  expect(
    await screen.findByText(/导出文件中的激活状态引用了不存在的配置 dsh \/ cpa-agent-router/),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '丢弃损坏引用并继续导入' }));
  expect(await screen.findByText('云端备份检查结果')).toBeInTheDocument();
  expect(previews).toBe(2);
});

test('changing the conflict policy keeps the preview and asks for a re-check', async () => {
  stubFetch(
    routes({
      '/api/github/status': { connected: true, username: 'octocat' },
      '/api/github/pull/preview': (_url: string, init: RequestInit) => {
        const request = JSON.parse(String(init.body ?? '{}')) as {
          conflictPolicy?: 'skip' | 'overwrite';
          restoreActive?: boolean;
        };
        return {
          gistUpdatedAt: '2026-08-28T12:00:00Z',
          preview: {
            exportedAt: '2026-08-28T11:59:00Z',
            profileCount: 1,
            providerCount: 0,
            harnesses: [],
            conflicts: [{ harness: 'claude', name: 'main' }],
            activeCount: 0,
            conflictPolicy: request.conflictPolicy ?? 'skip',
            restoreActive: request.restoreActive === true,
            codexActivationAuthEffect: 'none',
            codexLoginCache: { available: false, targetExists: false, migrationNeeded: false },
          },
        };
      },
    }),
  );

  render(<GistPane onDone={() => {}} />);
  fireEvent.click(await screen.findByText('从云端拉取'));
  fireEvent.change(screen.getByPlaceholderText('上传时设置的同步主密码'), {
    target: { value: 'my-sync-secret' },
  });
  fireEvent.click(screen.getByRole('button', { name: /检查云端备份/ }));
  await screen.findByText('云端备份检查结果');

  // This used to drop the preview entirely, sending the user back to the passphrase field.
  fireEvent.click(screen.getByLabelText('恢复导出时的激活状态'));
  expect(screen.getByText('已修改导入选项，请重新检查内容后再确认导入。')).toBeInTheDocument();
  expect(screen.getByText('云端备份检查结果')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '请重新检查导入内容' })).toBeDisabled();
});
