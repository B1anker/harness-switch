import { beforeEach, expect, test } from '@rstest/core';
import type { ScanImportSelection } from '@seaveyon/harness-switch-shared';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ScanPane } from '@/components/transfer/scan-pane';
import { scanCandidateFixture, scanHarnessResultFixture, setStoreState } from '../support';

beforeEach(() => {
  setStoreState({
    scan: [],
    scanLoading: false,
    scanError: null,
    providers: [],
    loadScan: async () => {},
    loadProviders: async () => {},
    importScan: async () => ({
      ok: true,
      imported: 0,
      skipped: 0,
      providersCreated: 0,
      warnings: [],
    }),
    pruneScan: async () => ({ ok: true, removed: 0, skipped: 0, warnings: [] }),
  });
});

test('surfaces harnesses with pending entries first in the tab bar and preserves choices across tabs', () => {
  setStoreState({
    scan: [
      scanHarnessResultFixture({
        harness: 'claude',
        label: 'Claude Code',
        candidates: [],
        noteCode: 'scan.note.allManaged',
      }),
      scanHarnessResultFixture({
        harness: 'kimi',
        label: 'Kimi Code',
        candidates: [
          scanCandidateFixture({ id: 'kimi:relay', harness: 'kimi', sourceKey: 'relay' }),
        ],
        noteCode: undefined,
      }),
      scanHarnessResultFixture({
        harness: 'pi',
        label: 'Pi',
        candidates: [scanCandidateFixture({ id: 'pi:custom', harness: 'pi', sourceKey: 'custom' })],
        noteCode: undefined,
      }),
    ],
  });

  render(<ScanPane />);

  const tablist = screen.getByRole('tablist', { name: '按客户端切换扫描结果' });
  const tabs = within(tablist).getAllByRole('tab');
  expect(tabs.map((tab) => tab.textContent)).toEqual(['Kimi Code1', 'Pi1', 'Claude Code']);
  expect(tabs[0]).toHaveAttribute('aria-selected', 'true');

  // Only Kimi's candidate is rendered in the active panel rather than stacking all tools.
  expect(screen.getByText('relay')).toBeInTheDocument();
  expect(screen.queryByText('custom')).toBeNull();

  fireEvent.click(screen.getByRole('checkbox', { name: '选择 relay' }));
  expect(screen.getByRole('button', { name: '纳入配置库管理 (1)' })).toBeEnabled();

  fireEvent.click(within(tablist).getByRole('tab', { name: /Pi/ }));
  expect(screen.queryByText('relay')).toBeNull();
  fireEvent.click(screen.getByRole('checkbox', { name: '选择 custom' }));

  expect(screen.getByText('已选择 2 项（涉及 2 个工具）')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '纳入配置库管理 (2)' })).toBeEnabled();
});

test('filters mixed external and leftover entries and executes adopt or prune with semantic actions', async () => {
  let adopted: ScanImportSelection[] = [];
  let pruned: string[] = [];

  setStoreState({
    scan: [
      scanHarnessResultFixture({
        harness: 'kimi',
        label: 'Kimi Code',
        noteCode: undefined,
        candidates: [
          scanCandidateFixture({
            id: 'kimi:handwritten',
            harness: 'kimi',
            sourceKey: 'handwritten',
            suggestedName: 'handwritten',
          }),
          scanCandidateFixture({
            id: 'kimi:hsw-mf-stale',
            harness: 'kimi',
            sourceKey: 'hsw-mf-stale',
            suggestedName: 'hsw-mf-stale',
            orphan: true,
          }),
        ],
      }),
    ],
    importScan: async (selections) => {
      adopted = selections;
      return {
        ok: true,
        imported: selections.length,
        skipped: 0,
        providersCreated: 0,
        warnings: [],
      };
    },
    pruneScan: async (ids) => {
      pruned = ids;
      return { ok: true, removed: ids.length, skipped: 0, warnings: [] };
    },
  });

  render(<ScanPane />);

  // Mixed kinds render the segmented filter.
  fireEvent.click(screen.getByRole('button', { name: '残留项 (1)' }));
  expect(screen.getByText('hsw-mf-stale')).toBeInTheDocument();
  expect(screen.queryByText('handwritten')).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: '全部 (2)' }));
  fireEvent.click(screen.getByRole('button', { name: '仅选残留项 (1)' }));

  // Orphan-only selection enables native removal without offering library adoption.
  expect(screen.getByRole('button', { name: '纳入配置库管理' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: '从原生配置移除 (1)' }));
  fireEvent.click(screen.getByRole('button', { name: '确认移除' }));
  await waitFor(() => expect(pruned).toEqual(['kimi:hsw-mf-stale']));

  // Adopting a hand-written entry sends it to importScan.
  fireEvent.click(screen.getByRole('checkbox', { name: '选择 handwritten' }));
  fireEvent.click(screen.getByRole('button', { name: '纳入配置库管理 (1)' }));
  await waitFor(() =>
    expect(adopted).toEqual([
      {
        id: 'kimi:handwritten',
        name: 'handwritten',
        target: 'profile',
      },
    ]),
  );
});

test('omits any clean banner when every tool has zero unmanaged entries and provides a header tooltip trigger', () => {
  setStoreState({
    scan: [
      scanHarnessResultFixture({
        harness: 'claude',
        label: 'Claude Code',
        candidates: [],
        noteCode: 'scan.note.allManaged',
      }),
    ],
  });

  render(<ScanPane />);

  expect(screen.getByRole('button', { name: '查看未纳管配置说明' })).toBeInTheDocument();
  expect(screen.queryByText(/本机各客户端配置均已对齐/)).toBeNull();
  expect(screen.getByText('原生文件中的配置均已纳入 harness-switch 管理')).toBeInTheDocument();
});
