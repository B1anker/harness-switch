import { expect, test } from '@rstest/core';
import type { ToolModelsRequest } from '@seaveyon/harness-switch-shared';
import { useAppStore } from '@/stores/app-store';
import { stubFetch } from './support';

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
