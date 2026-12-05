import { expect, test } from '@rstest/core';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { NoticeToast } from '@/components/notice-toast';
import { i18n } from '@/lib/i18n';
import { useAppStore } from '@/stores/app-store';
import { renderWithI18n, setStoreState, stubStoreActions } from './support';

test('fires a toast per notice line, supports one-click undo, and clears the queue', async () => {
  await i18n.changeLanguage('zh-CN');
  const actions = stubStoreActions(['undoOperation']);
  setStoreState({ notice: [{ key: 'notice.switchDone', undoOperationId: 'op-123' }] });
  renderWithI18n(<NoticeToast />);

  expect(await screen.findByText('切换完成')).toBeInTheDocument();
  await waitFor(() => expect(useAppStore.getState().notice).toBeNull());
  const undoButton = await screen.findByRole('button', { name: '撤销' });
  fireEvent.click(undoButton);
  expect(actions.undoOperation).toEqual([['op-123']]);
  expect(screen.queryByRole('dialog')).toBeNull();
});
