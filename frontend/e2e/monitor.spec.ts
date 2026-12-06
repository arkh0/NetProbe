import { expect, test, type Page } from '@playwright/test';

type SavedMonitor = {
  config: { normalizedUrl: string };
  results: { id: string; status: string; latency: number | null; timestamp: number }[];
  stats: { count: number };
};

function savedMonitors(page: Page): Promise<SavedMonitor[]> {
  return page.evaluate(() => {
    const stored = localStorage.getItem('netprobe-storage');
    return stored ? Object.values(JSON.parse(stored).state.monitors) : [];
  });
}

async function addMonitor(page: Page, path: string) {
  await page.getByRole('textbox', { name: 'Target hostname or URL' }).fill(new URL(path, page.url()).href);
  await page.getByRole('button', { name: 'Add monitor' }).click();
}

test.beforeEach(async ({ page }) => {
  await page.route('https://fonts.googleapis.com/**', (route) => route.abort());
  await page.goto('/');
});

test('records a failed request as an error and an HTTP response as reachable', async ({ page }) => {
  await page.route('**/__probe/failed**', (route) => route.abort('failed'));
  await page.route('**/__probe/reached', (route) => route.fulfill({ status: 503, body: 'Fixture response' }));
  await addMonitor(page, '/__probe/failed');
  await addMonitor(page, '/__probe/reached');

  await expect.poll(async () => {
    const monitors = await savedMonitors(page);
    return monitors.map((monitor) => monitor.results[0]?.status);
  }).toEqual(['error', 'success']);
});

test('uses one cadence, pauses while hidden and resumes when visible', async ({ page }) => {
  let requests = 0;
  await page.route('**/__probe/cadence', (route) => {
    requests++;
    return route.fulfill({ status: 200, body: 'ok' });
  });
  await addMonitor(page, '/__probe/cadence');
  await expect.poll(() => requests).toBe(1);
  await expect.poll(() => requests).toBeGreaterThanOrEqual(3);
  const previous = requests;
  await page.waitForTimeout(3200);
  expect(requests - previous).toBeGreaterThanOrEqual(2);
  expect(requests - previous).toBeLessThanOrEqual(4);

  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('checkbox', { name: 'Pause when tab hidden' }).check();
  const hide = async (hidden: boolean) => page.evaluate((value) => {
    Object.defineProperty(document, 'hidden', { configurable: true, value });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);

  await hide(true);
  const beforeHidden = requests;
  await page.waitForTimeout(1200);
  expect(requests).toBe(beforeHidden);
  await hide(false);
  await expect.poll(() => requests).toBeGreaterThan(beforeHidden);
});

test('keeps probing when worker creation is unavailable', async ({ page }) => {
  await page.addInitScript(() => { Object.defineProperty(window, 'Worker', { value: undefined }); });
  await page.reload();
  let requests = 0;
  await page.route('**/__probe/fallback', (route) => {
    requests++;
    return route.fulfill({ status: 200, body: 'ok' });
  });
  await addMonitor(page, '/__probe/fallback');
  await expect.poll(() => requests).toBeGreaterThanOrEqual(2);
});

test('reset discards an in-flight result', async ({ page }) => {
  let finishResponse!: () => void;
  const held = new Promise<void>((resolve) => { finishResponse = resolve; });
  const started = page.waitForRequest('**/__probe/slow');
  await page.route('**/__probe/slow', async (route) => {
    await held;
    await route.fulfill({ status: 200, body: 'late result' }).catch(() => {});
  });
  await addMonitor(page, '/__probe/slow');
  await started;
  await page.getByRole('button', { name: 'Reset all monitors' }).click();
  finishResponse();
  await expect(page.getByRole('button', { name: 'Start all monitors' })).toBeEnabled();
  await expect.poll(async () => (await savedMonitors(page))[0]?.results).toEqual([]);
});

test('reload recomputes statistics from the retained history', async ({ page }) => {
  await page.route('**/__probe/history', (route) => route.fulfill({ status: 200, body: 'ok' }));
  await addMonitor(page, '/__probe/history');
  await expect.poll(async () => (await savedMonitors(page))[0]?.results.length).toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Pause all monitors' }).click();

  await page.evaluate(() => {
    const stored = JSON.parse(localStorage.getItem('netprobe-storage')!);
    const monitor = Object.values(stored.state.monitors)[0] as SavedMonitor;
    monitor.stats.count = 900;
    monitor.results.push({
      id: 'old-cancellation', status: 'aborted', latency: null, timestamp: Date.now(),
    });
    localStorage.setItem('netprobe-storage', JSON.stringify(stored));
  });
  await page.reload();
  const snapshot = await page.evaluate(async () => {
    const storeModule = '/src/store/useAppStore.ts';
    const { useAppStore } = await import(storeModule);
    const monitor = Object.values(useAppStore.getState().monitors)[0] as SavedMonitor;
    return { samples: monitor.results.map((result) => result.status), count: monitor.stats.count };
  });
  expect(snapshot.samples.length).toBeGreaterThan(0);
  expect(snapshot.samples).not.toContain('aborted');
  expect(snapshot.count).toBe(snapshot.samples.length);
});
