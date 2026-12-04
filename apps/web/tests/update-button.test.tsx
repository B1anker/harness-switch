import { afterEach, expect, rs, test } from '@rstest/core';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { UpdateButton } from '@/components/update-button';
import { stubFetch } from './support';

const realReload = window.location.reload;

afterEach(() => {
  window.location.reload = realReload;
});

test('offers an update button when a newer version is available', async () => {
  stubFetch(() => ({ current: '0.9.0', latest: '99.0.0', updateAvailable: true }));

  render(<UpdateButton />);
  expect(await screen.findByRole('button', { name: '更新到 v99.0.0' })).toBeInTheDocument();
});

test('stays hidden when running the latest version', async () => {
  stubFetch(() => ({ current: '0.9.0', latest: '0.9.0', updateAvailable: false }));

  render(<UpdateButton />);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(screen.queryByRole('button', { name: /更新到/ })).toBeNull();
});

test('posts the update and reloads once the new version answers', async () => {
  let reloaded = false;
  window.location.reload = () => {
    reloaded = true;
  };

  stubFetch((url, init) => {
    if (url === '/api/update/check') {
      return { current: '0.9.0', latest: '99.0.0', updateAvailable: true };
    }
    if (url === '/api/update' && init.method === 'POST') {
      return { status: 'updating' };
    }
    if (url === '/api/version') {
      return { name: 'harness-switch', version: '99.0.0' };
    }
    return {};
  });

  render(<UpdateButton />);
  const button = await screen.findByRole('button', { name: '更新到 v99.0.0' });
  // The new version is polled for seconds apart; fake those waits instead of living them.
  rs.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    await act(async () => {
      fireEvent.click(button);
    });
    expect(screen.getByText('更新中…')).toBeInTheDocument();
    await act(async () => {
      await rs.advanceTimersByTimeAsync(10_000);
    });
    expect(reloaded).toBe(true);
  } finally {
    rs.useRealTimers();
  }
});
