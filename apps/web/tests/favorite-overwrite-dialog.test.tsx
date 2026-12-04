import { expect, test } from '@rstest/core';
import type { FavoritePlanRequest } from '@seaveyon/harness-switch-shared';
import { ERROR_CODES, type FavoritePlan } from '@seaveyon/harness-switch-shared';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { FavoriteEditor } from '@/components/model-favorites/editor';
import { OverwriteDialog } from '@/components/model-favorites/overwrite-dialog';
import {
  favoriteApplyPath,
  favoriteOverwritePreviewPath,
  favoritePath,
  favoritePlansPath,
} from '@/lib/api';
import {
  favoriteFixture,
  overwritePreviewFixture,
  recordRequests,
  renderWithI18n,
  setStoreState,
  status,
  stubFetch,
  stubStoreActions,
} from './support';

const keepId = '00000000-0000-4000-8000-000000000002';
const removeId = '00000000-0000-4000-8000-000000000003';
const targetId = '00000000-0000-4000-8000-000000000004';

/** The conflicted template: one connection the draft keeps, one it removes. */
function conflictedFavorite() {
  const favorite = favoriteFixture('daily', 'model-keep');
  return {
    ...favorite,
    connections: [
      ...favorite.connections,
      {
        ...favorite.connections[0]!,
        id: removeId,
        label: 'old',
        protocol: 'anthropic-messages' as const,
        protocols: ['anthropic-messages' as const],
        requestModelId: 'model-old',
      },
    ],
  };
}

function conflictedDraft(favorite: ReturnType<typeof conflictedFavorite>) {
  return {
    name: favorite.name,
    notes: '',
    defaults: favorite.defaults,
    preferences: favorite.preferences,
    defaultConnectionId: keepId,
    connections: favorite.connections.filter((connection) => connection.id === keepId),
  };
}

const remap = {
  harness: 'pi' as const,
  profile: 'daily',
  fromConnectionId: removeId,
  resolution: 'chosen' as const,
  connectionId: targetId,
  overwriteDiverged: false,
  ignorePreference: false,
};

test('the overwrite preview carries the draft and echoes the resolved rows on the next pass', async () => {
  const favorite = conflictedFavorite();
  const capture = recordRequests(() => ({
    data: overwritePreviewFixture(favorite, {
      affected: [{ harness: 'pi', profile: 'daily' }],
    }),
  }));
  stubFetch(capture.handler);
  setStoreState({ overwritePreview: null });
  stubStoreActions(['loadFavorites']);
  const draft = conflictedDraft(favorite);
  renderWithI18n(
    <OverwriteDialog
      favorite={favorite}
      mode={{ kind: 'conflict', draft }}
      onClose={() => undefined}
      onDone={() => undefined}
    />,
  );
  await waitFor(() => expect(capture.requests.length).toBeGreaterThan(0));
  const first = JSON.parse(capture.requests[0]!.body);
  expect(capture.requests[0]!.path).toBe(favoriteOverwritePreviewPath(favorite.id));
  expect(first.expectedRevision).toBe(favorite.revision);
  expect(first.draft.connections).toHaveLength(1);
  expect(first.remaps).toEqual([]);
  // No write endpoint is touched while previewing.
  expect(capture.requests.every((request) => request.method === 'POST')).toBe(true);
});

test('a row without candidates blocks the confirm and names the configuration', async () => {
  const favorite = conflictedFavorite();
  stubFetch(() => ({
    data: overwritePreviewFixture(favorite, {
      affected: [{ harness: 'claude', profile: 'daily' }],
    }),
  }));
  setStoreState({ overwritePreview: null });
  renderWithI18n(
    <OverwriteDialog
      favorite={favorite}
      mode={{ kind: 'conflict', draft: conflictedDraft(favorite) }}
      onClose={() => undefined}
      onDone={() => undefined}
    />,
  );
  await waitFor(() => expect(screen.getByText(/无兼容渠道/)).toBeInTheDocument());
  const confirm = screen.getByRole('button', { name: /确认覆盖/ });
  expect(confirm).toBeDisabled();
});

test('confirm sends the previewed decisions and then plan+apply per configuration', async () => {
  const favorite = conflictedFavorite();
  const draft = conflictedDraft(favorite);
  const preview = overwritePreviewFixture(favorite, {
    affected: [
      {
        harness: 'pi',
        profile: 'daily',
        resolution: 'chosen',
        connectionId: targetId,
        from: {
          connectionId: removeId,
          providerId: 'vault',
          endpointKey: 'api',
          requestModelId: 'model-old',
        },
      },
    ],
    items: [
      {
        ...favoritePlanItem(favorite),
        mode: 'save' as const,
        connectionId: targetId,
      },
    ],
  });
  const capture = recordRequests((url, init) => {
    if (url === favoriteOverwritePreviewPath(favorite.id)) {
      return { data: preview };
    }
    if (url === favoritePath(favorite.id)) {
      expect(JSON.parse(String(init.body)).connectionRemaps).toEqual([remap]);
      expect(JSON.parse(String(init.body)).overwriteApprovalId).toBe(preview.id);
      return { data: { ...favorite, revision: 2 } };
    }
    if (url === favoritePlansPath()) {
      const body = JSON.parse(String(init.body)) as FavoritePlanRequest;
      expect(body.expectedRevision).toBe(2);
      expect(body.items[0]).toMatchObject({ profile: 'daily', connectionId: targetId });
      expect(actions.loadFavorites).toHaveLength(1);
      expect(actions.loadHarnesses).toHaveLength(1);
      return { data: { ...planFixture({ ...favorite, revision: 2 }), items: preview.items } };
    }
    return {
      data: {
        requestId: JSON.parse(String(init.body)).requestId,
        items: [{ harness: 'pi', profile: 'daily', status: 'applied' }],
      },
    };
  });
  stubFetch(capture.handler);
  setStoreState({ overwritePreview: null });
  const actions = stubStoreActions(['loadFavorites', 'loadHarnesses']);
  const done = { called: 0 };
  renderWithI18n(
    <OverwriteDialog
      favorite={favorite}
      mode={{ kind: 'conflict', draft }}
      onClose={() => undefined}
      onDone={() => {
        done.called++;
      }}
    />,
  );
  const confirm = await screen.findByRole('button', { name: /确认覆盖/ });
  await waitFor(() => expect(confirm).toBeEnabled());
  fireEvent.click(confirm);
  await waitFor(() => expect(screen.getByText(/已切换|已在使用/)).toBeInTheDocument());
  const patch = capture.requests.find((request) => request.method === 'PATCH');
  expect(patch).toBeDefined();
  expect(capture.requests.filter((request) => request.path === favoritePlansPath()).length).toBe(1);
  expect(
    capture.requests.filter((request) => request.path.startsWith(favoritePlansPath() + '/')).length,
  ).toBe(1);
  expect(done.called).toBe(1);
  expect(actions.loadFavorites).toHaveLength(2);
  expect(actions.loadHarnesses).toHaveLength(2);
});

test('one expanded template deduplicates references and shows each model diff', async () => {
  const favorite = conflictedFavorite();
  const rows = ['first', 'second'].map((profile) => ({
    harness: 'pi' as const,
    profile,
    resolution: 'chosen' as const,
    connectionId: targetId,
  }));
  const items = rows.map(({ profile }) => {
    const item = favoritePlanItem(favorite);
    return {
      ...item,
      profile,
      mode: 'save' as const,
      connectionId: targetId,
      projection: {
        ...item.projection,
        projection: { ...item.projection.projection, model: `model-${profile}` },
      },
      diff: [{ field: 'model', before: `${profile}-old`, after: `${profile}-new` }],
    };
  });
  stubFetch(() => ({
    data: overwritePreviewFixture(favorite, {
      affected: [...rows, ...rows],
      items: [...items, ...items],
    }),
  }));
  setStoreState({ overwritePreview: null });
  renderWithI18n(
    <OverwriteDialog
      favorite={favorite}
      mode={{ kind: 'conflict', draft: conflictedDraft(favorite) }}
      onClose={() => undefined}
      onDone={() => undefined}
    />,
  );

  const disclosure = await screen.findByRole('button', { name: /daily.*2 个受影响的引用/ });
  expect(screen.getByText('daily')).toBeInTheDocument();
  expect(screen.getByRole('rowgroup', { name: 'Pi · first' })).toBeInTheDocument();
  expect(screen.getByRole('rowgroup', { name: 'Pi · second' })).toBeInTheDocument();
  expect(screen.getAllByRole('rowgroup')).toHaveLength(2);
  expect(screen.getAllByRole('row')).toHaveLength(2);
  expect(screen.getByText('model-first')).toBeInTheDocument();
  expect(screen.getByText('model-second')).toBeInTheDocument();
  fireEvent.click(disclosure);
  expect(screen.queryAllByRole('row')).toHaveLength(0);
  fireEvent.click(disclosure);
  expect(screen.getAllByRole('row')).toHaveLength(2);
  for (const saved of screen.getAllByRole('button', { name: '查看保存档案的变更' })) {
    fireEvent.click(saved);
  }
  expect(screen.getByText('first-old')).toBeVisible();
  expect(screen.getByText('second-old')).toBeVisible();
});

test('preview errors are grouped by cause with duplicate references removed', async () => {
  const favorite = conflictedFavorite();
  stubFetch(() => ({
    data: overwritePreviewFixture(favorite, {
      affected: [
        { harness: 'pi', profile: 'first' },
        { harness: 'pi', profile: 'second' },
      ],
      blockers: [
        {
          code: ERROR_CODES.favoriteConnectionInUse,
          harness: 'pi',
          profile: 'first',
          model: 'model-old',
        },
        {
          code: ERROR_CODES.favoriteConnectionInUse,
          harness: 'pi',
          profile: 'second',
          model: 'model-old',
        },
        {
          code: ERROR_CODES.favoriteConnectionInUse,
          harness: 'pi',
          profile: 'second',
          model: 'model-old',
        },
        {
          code: ERROR_CODES.toolModelsConflict,
          harness: 'kimi',
          model: 'model-old',
          otherModel: 'model-new',
        },
      ],
    }),
  }));
  setStoreState({ overwritePreview: null });
  renderWithI18n(
    <OverwriteDialog
      favorite={favorite}
      mode={{ kind: 'conflict', draft: conflictedDraft(favorite) }}
      onClose={() => undefined}
      onDone={() => undefined}
    />,
  );

  expect(await screen.findByText('请为以下引用选择兼容的替代渠道。')).toBeInTheDocument();
  expect(screen.getAllByText('请为以下引用选择兼容的替代渠道。')).toHaveLength(1);
  expect(screen.getByText('Pi · first / second')).toBeInTheDocument();
  expect(
    screen.getByText('以下工具模型的替换目标重复，请选择不同渠道或模型。'),
  ).toBeInTheDocument();
  expect(screen.getByText('Kimi Code · model-old · model-new')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '确认覆盖' })).toBeDisabled();
});

test.each([['after save'], ['on retry']] as const)(
  'a changed plan %s requires a new preview before applying',
  async (stage) => {
    const favorite = conflictedFavorite();
    const draft = conflictedDraft(favorite);
    const saved = { ...favorite, ...draft, revision: favorite.revision + 1 };
    const items = [
      { ...favoritePlanItem(favorite), profile: 'daily' },
      { ...favoritePlanItem(favorite, 'kimi'), profile: 'second' },
    ];
    const preview = overwritePreviewFixture(favorite, {
      affected: items.map(({ harness, profile }) => ({
        harness,
        profile,
        connectionId: keepId,
        resolution: 'chosen',
      })),
      items,
    });
    const planned: string[] = [];
    const applied: string[] = [];
    const itemsByApplyPath = new Map<string, (typeof items)[number]>();
    const capture = recordRequests((url, init) => {
      if (url === favoriteOverwritePreviewPath(favorite.id)) {
        return { data: preview };
      }
      if (url === favoritePath(favorite.id) && init.method === 'PATCH') {
        return { data: saved };
      }
      if (url === favoritePlansPath()) {
        const request = JSON.parse(String(init.body)) as FavoritePlanRequest;
        expect(request.expectedRevision).toBe(saved.revision);
        const item = items.find(({ profile }) => profile === request.items[0]!.profile)!;
        planned.push(item.profile);
        const plan: FavoritePlan = {
          ...planFixture(saved),
          id: crypto.randomUUID(),
          items: [item],
        };
        if (item.profile === 'daily') {
          if (stage === 'after save') {
            plan.items = [
              { ...item, diff: [{ ...item.diff[0]!, before: 'model-changed-after-save' }] },
            ];
          } else if (applied.includes(item.profile)) {
            plan.items = [
              {
                ...item,
                nativeFiles: [{ key: 'settings', changed: true, before: '{}', after: '{"new":1}' }],
              },
            ];
          }
        }
        itemsByApplyPath.set(favoriteApplyPath(plan.id), item);
        return { data: plan };
      }
      const item = itemsByApplyPath.get(url);
      if (!item) {
        throw new Error(`unexpected ${url}`);
      }
      applied.push(item.profile);
      const failed = stage === 'on retry' && applied.length === 1;
      return {
        data: {
          requestId: JSON.parse(String(init.body)).requestId,
          items: [
            {
              harness: item.harness,
              profile: item.profile,
              status: failed ? 'failed' : 'applied',
              code: failed ? ERROR_CODES.requestFailed : undefined,
            },
          ],
        },
      };
    });
    stubFetch(capture.handler);
    stubStoreActions(['loadFavorites', 'loadHarnesses']);
    renderWithI18n(
      <OverwriteDialog
        favorite={favorite}
        mode={{ kind: 'conflict', draft }}
        onClose={() => undefined}
        onDone={() => undefined}
      />,
    );

    const confirm = await screen.findByRole('button', { name: '确认覆盖' });
    await waitFor(() => expect(confirm).toBeEnabled());
    fireEvent.click(confirm);
    if (stage === 'on retry') {
      const retry = await screen.findByRole('button', { name: '重试该项' });
      await waitFor(() => expect(retry).toBeEnabled());
      fireEvent.click(retry);
      await waitFor(() => expect(planned).toEqual(['daily', 'second', 'daily']));
      expect(applied).toEqual(['daily', 'second']);
    } else {
      await screen.findByLabelText('查看结果');
      expect(applied).toEqual([]);
      expect(planned).toEqual(['daily']);
      expect(screen.getByText('未执行')).toBeInTheDocument();
    }
    expect(await screen.findByRole('button', { name: '刷新预览' })).toBeEnabled();
    expect(capture.requests.filter((request) => request.method === 'PATCH')).toHaveLength(1);
  },
);

test('a refused save shows the stale banner and keeps the dialog on the preview', async () => {
  const favorite = conflictedFavorite();
  const draft = conflictedDraft(favorite);
  const preview = overwritePreviewFixture(favorite, {
    affected: [
      {
        harness: 'pi',
        profile: 'daily',
        resolution: 'chosen',
        connectionId: targetId,
        from: {
          connectionId: removeId,
          providerId: 'vault',
          endpointKey: 'api',
          requestModelId: 'model-old',
        },
      },
    ],
  });
  stubFetch((url) => {
    if (url === favoriteOverwritePreviewPath(favorite.id)) {
      return { data: preview };
    }
    if (url === favoritePath(favorite.id)) {
      return status(409, { code: ERROR_CODES.favoritePlanStale });
    }
    throw new Error('unexpected ' + url);
  });
  setStoreState({ overwritePreview: null });
  renderWithI18n(
    <OverwriteDialog
      favorite={favorite}
      mode={{ kind: 'conflict', draft }}
      onClose={() => undefined}
      onDone={() => undefined}
    />,
  );
  const confirm = await screen.findByRole('button', { name: /确认覆盖/ });
  await waitFor(() => expect(confirm).toBeEnabled());
  fireEvent.click(confirm);
  await waitFor(() => expect(screen.getByText(/预览已过期/)).toBeInTheDocument());
  // The dialog returned to the preview phase: confirm is offered again.
  expect(screen.getByRole('button', { name: /确认覆盖/ })).toBeInTheDocument();
});

test('refresh after a stale apply previews and confirms only the unfinished configurations', async () => {
  const favorite = conflictedFavorite();
  const draft = conflictedDraft(favorite);
  const saved = { ...favorite, ...draft, revision: favorite.revision + 1 };
  const items: FavoritePlan['items'] = [
    { ...favoritePlanItem(favorite), profile: 'finished', connectionId: keepId, mode: 'save' },
    { ...favoritePlanItem(favorite), profile: 'stale', connectionId: keepId },
    { ...favoritePlanItem(favorite, 'kimi'), profile: 'skipped', connectionId: keepId },
  ];
  const preview = overwritePreviewFixture(favorite, {
    items,
    affected: items.map(({ harness, profile }) => ({
      harness,
      profile,
      connectionId: keepId,
      resolution: 'chosen',
    })),
  });
  const plans: FavoritePlanRequest[] = [];
  const applies: string[] = [];
  const itemsByApplyPath = new Map<string, FavoritePlan['items'][number]>();
  let changed = false;
  const capture = recordRequests((url, init) => {
    if (url === favoriteOverwritePreviewPath(favorite.id)) {
      return { data: preview };
    }
    if (url === favoritePath(favorite.id)) {
      return { data: saved };
    }
    if (url === favoritePlansPath()) {
      const request = JSON.parse(String(init.body)) as FavoritePlanRequest;
      plans.push(request);
      const item = items.find(({ profile }) => profile === request.items[0]!.profile)!;
      const plan = {
        ...planFixture(saved),
        id: crypto.randomUUID(),
        items: [
          {
            ...item,
            diff: changed
              ? [{ field: 'model', before: `${item.profile}-updated-before`, after: 'model-new' }]
              : item.diff,
          },
        ],
      };
      itemsByApplyPath.set(favoriteApplyPath(plan.id), item);
      return { data: plan };
    }
    const item = itemsByApplyPath.get(url);
    if (!item) {
      throw new Error(`unexpected ${url}`);
    }
    applies.push(item.profile);
    if (item.profile === 'stale' && plans.length === 2) {
      changed = true;
      return status(409, { code: ERROR_CODES.favoritePlanStale });
    }
    return {
      data: {
        requestId: JSON.parse(String(init.body)).requestId,
        items: [{ harness: item.harness, profile: item.profile, status: 'applied' }],
      },
    };
  });
  stubFetch(capture.handler);
  stubStoreActions(['loadFavorites', 'loadHarnesses']);
  let done = 0;
  renderWithI18n(
    <OverwriteDialog
      favorite={favorite}
      mode={{ kind: 'conflict', draft }}
      onClose={() => undefined}
      onDone={() => done++}
    />,
  );

  const confirm = await screen.findByRole('button', { name: /确认覆盖/ });
  await waitFor(() => expect(confirm).toBeEnabled());
  fireEvent.click(confirm);
  const refresh = await screen.findByRole('button', { name: '刷新预览' });
  await waitFor(() => expect(refresh).toBeEnabled());
  expect(done).toBe(0);
  const appliesBeforeRefresh = [...applies];
  expect(appliesBeforeRefresh).toEqual(['finished', 'stale', 'stale']);
  fireEvent.click(refresh);

  const resume = await screen.findByRole('button', { name: '继续更新（2）' });
  await waitFor(() => expect(resume).toBeEnabled());
  expect(screen.queryByText('finished')).toBeNull();
  for (const diff of screen.getAllByRole('button', { name: '查看保存档案的变更' })) {
    fireEvent.click(diff);
  }
  expect(screen.getByText('stale-updated-before')).toBeVisible();
  expect(screen.getByText('skipped-updated-before')).toBeVisible();
  expect(screen.queryByText('model-old')).toBeNull();
  expect(applies).toEqual(appliesBeforeRefresh);
  expect(plans.map((request) => request.items[0]!.profile)).toEqual([
    'finished',
    'stale',
    'stale',
    'skipped',
  ]);

  fireEvent.click(resume);
  await waitFor(() => expect(done).toBe(1));
  expect(applies.slice(appliesBeforeRefresh.length)).toEqual(['stale', 'skipped']);
  expect(plans.every((request) => request.expectedRevision === saved.revision)).toBe(true);
  expect(capture.requests.filter((request) => request.method === 'PATCH')).toHaveLength(1);
  expect(
    capture.requests.filter(
      (request) => request.path === favoriteOverwritePreviewPath(favorite.id),
    ),
  ).toHaveLength(1);
});

test('preview blockers disable the confirm and surface the collection guidance', async () => {
  const favorite = conflictedFavorite();
  stubFetch(() => ({
    data: overwritePreviewFixture(favorite, {
      affected: [
        {
          harness: 'kimi',
          profile: 'col',
          collectionManaged: true,
          inUse: true,
          resolution: 'chosen',
          connectionId: targetId,
          from: {
            connectionId: removeId,
            providerId: 'vault',
            endpointKey: 'api',
            requestModelId: 'model-old',
          },
        },
      ],
      blockers: [{ code: ERROR_CODES.toolModelsConflict }],
    }),
  }));
  setStoreState({ overwritePreview: null });
  renderWithI18n(
    <OverwriteDialog
      favorite={favorite}
      mode={{ kind: 'conflict', draft: conflictedDraft(favorite) }}
      onClose={() => undefined}
      onDone={() => undefined}
    />,
  );
  await waitFor(() => expect(screen.getByText(/不会写入任何内容/)).toBeInTheDocument());
  expect(screen.getByText(/工具模型/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: /确认覆盖/ })).toBeDisabled();
});

test('resume previews each pending configuration, then applies them in order', async () => {
  const favorite = conflictedFavorite();
  const pending = [
    { harness: 'pi' as const, profile: 'daily', connectionId: keepId, inUse: true },
    { harness: 'kimi' as const, profile: 'second', connectionId: keepId, inUse: false },
  ];
  let applies = 0;
  const capture = recordRequests((url, init) => {
    if (url === favoritePlansPath()) {
      const body = JSON.parse(String(init.body)) as FavoritePlanRequest;
      return {
        data: planFixture(
          favorite,
          body.items[0]!.profile,
          body.items[0]!.harness as 'pi' | 'kimi',
        ),
      };
    }
    applies++;
    return {
      data: {
        requestId: JSON.parse(String(init.body)).requestId,
        items: [
          applies === 1
            ? { harness: 'pi', profile: 'daily', status: 'applied' }
            : { harness: 'kimi', profile: 'second', status: 'applied' },
        ],
      },
    };
  });
  stubFetch(capture.handler);
  setStoreState({ favoritePlan: null });
  renderWithI18n(
    <OverwriteDialog
      favorite={favorite}
      mode={{ kind: 'resume' }}
      pending={pending}
      onClose={() => undefined}
      onDone={() => undefined}
    />,
  );
  // One preview plan per pending profile, no PATCH in between.
  await waitFor(() => {
    expect(capture.requests.filter((request) => request.path === favoritePlansPath()).length).toBe(
      2,
    );
  });
  expect(capture.requests.every((request) => request.method !== 'PATCH')).toBe(true);
  const confirm = await screen.findByRole('button', { name: /继续更新/ });
  await waitFor(() => expect(confirm).toBeEnabled());
  fireEvent.click(confirm);
  await waitFor(() => expect(screen.getAllByText(/已切换|已在使用/).length).toBe(2));
  // Confirm re-plans each profile before applying it: four plan calls in total.
  expect(capture.requests.filter((request) => request.path === favoritePlansPath()).length).toBe(4);
  expect(
    capture.requests.filter((request) => request.path.startsWith(favoritePlansPath() + '/')).length,
  ).toBe(2);
});

test('a failed apply stays listed for retry while the rest of the run continues', async () => {
  const favorite = conflictedFavorite();
  const pending = [
    { harness: 'pi' as const, profile: 'daily', connectionId: keepId, inUse: false },
    { harness: 'kimi' as const, profile: 'second', connectionId: keepId, inUse: false },
  ];
  let applies = 0;
  let planned: { harness: string; profile: string } = { harness: 'pi', profile: 'daily' };
  const capture = recordRequests((url, init) => {
    if (url === favoritePlansPath()) {
      const body = JSON.parse(String(init.body)) as FavoritePlanRequest;
      planned = { harness: body.items[0]!.harness, profile: body.items[0]!.profile! };
      return {
        data: planFixture(favorite, planned.profile, planned.harness as 'pi' | 'kimi'),
      };
    }
    applies++;
    return {
      data: {
        requestId: JSON.parse(String(init.body)).requestId,
        items: [
          applies === 1
            ? {
                harness: planned.harness,
                profile: planned.profile,
                status: 'failed',
                code: ERROR_CODES.requestFailed,
              }
            : { harness: planned.harness, profile: planned.profile, status: 'applied' },
        ],
      },
    };
  });
  stubFetch(capture.handler);
  setStoreState({ favoritePlan: null });
  renderWithI18n(
    <OverwriteDialog
      favorite={favorite}
      mode={{ kind: 'resume' }}
      pending={pending}
      onClose={() => undefined}
      onDone={() => undefined}
    />,
  );
  const confirm = await screen.findByRole('button', { name: /继续更新/ });
  await waitFor(() => expect(confirm).toBeEnabled());
  fireEvent.click(confirm);
  await waitFor(() => expect(screen.getByText(/未完成/)).toBeInTheDocument());
  // A plain failure does not interrupt the run: the second configuration still applied.
  expect(screen.getByText(/已切换|已在使用/)).toBeInTheDocument();
  const planCalls = capture.requests.filter(
    (request) => request.path === favoritePlansPath(),
  ).length;
  const retry = screen.getByRole('button', { name: /重试该项/ });
  fireEvent.click(retry);
  await waitFor(() => expect(screen.getAllByText(/已切换|已在使用/).length).toBe(2));
  // The retry replans just the failed configuration.
  expect(capture.requests.filter((request) => request.path === favoritePlansPath()).length).toBe(
    planCalls + 1,
  );
});

test('a save conflict opens the overwrite dialog and cancelling keeps the draft', async () => {
  const favorite = conflictedFavorite();
  stubFetch((url) => {
    if (url === favoriteOverwritePreviewPath(favorite.id)) {
      return {
        data: overwritePreviewFixture(favorite, {
          affected: [{ harness: 'pi', profile: 'daily' }],
        }),
      };
    }
    if (url === favoritePath(favorite.id)) {
      return status(409, { code: ERROR_CODES.favoriteConnectionInUse });
    }
    throw new Error('unexpected ' + url);
  });
  setStoreState({ overwritePreview: null });
  let closed = 0;
  renderWithI18n(<FavoriteEditor favorite={favorite} onClose={() => closed++} />);
  const save = screen.getByRole('button', { name: /保存模板/ });
  fireEvent.click(save);
  await waitFor(() => expect(screen.getByText(/覆盖引用的配置/)).toBeInTheDocument());
  // Nothing was written by the refused save or by opening the preview.
  const cancel = screen.getAllByRole('button', { name: /取消/ }).at(-1)!;
  // The footer stays disabled until the preview request settles.
  await waitFor(() => expect(cancel).toBeEnabled());
  fireEvent.click(cancel);
  await waitFor(() => expect(screen.queryByText(/覆盖引用的配置/)).toBeNull());
  // The editor is still up with the draft intact, and the store holds no preview.
  expect(closed).toBe(0);
  expect(screen.getByRole('button', { name: /保存模板/ })).toBeInTheDocument();
});

function favoritePlanItem(
  favorite: ReturnType<typeof conflictedFavorite>,
  harness: 'pi' | 'kimi' = 'pi',
) {
  return {
    harness,
    connectionId: favorite.connections[0]!.id,
    profile: favorite.name,
    existing: true,
    mode: 'activate' as const,
    ignorePreference: false,
    overwriteDiverged: false,
    preservedFields: [],
    liveState: 'inactive',
    authMode: 'apiKey',
    projection: {
      projectionVersion: 1,
      projection: {
        harness,
        model: 'model-new',
        providerId: 'vault',
        providerEndpoint: 'api',
        extras: {},
      },
      ownedFields: ['model'],
      set: { model: 'model-new' },
      remove: [],
      notRepresented: [],
      rendererDefaults: {},
      warnings: [],
      blockers: [],
    },
    resolved: { facts: {}, preferences: {}, sources: {} },
    diff: [{ field: 'model', before: 'model-old', after: 'model-new' }],
    nativeFiles: [],
  };
}

function planFixture(
  favorite: ReturnType<typeof conflictedFavorite>,
  profile = 'daily',
  harness: 'pi' | 'kimi' = 'pi',
): FavoritePlan {
  return {
    id: '00000000-0000-4000-8000-000000000030',
    expiresAt: '2026-09-05T00:10:00Z',
    favoriteRevision: favorite.revision,
    items: [{ ...favoritePlanItem(favorite, harness), profile }],
  };
}
