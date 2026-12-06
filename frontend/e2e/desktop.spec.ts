import { expect, test } from '@playwright/test';

test('shows native adapter metrics and pairs HTTP and ICMP in both charts', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, '__TAURI__', {
      value: {
        core: {
          invoke: async (command: string, args: { host: string }) => {
            if (command === 'icmp_probe') {
              const target = window as Window & { icmpHosts?: string[] };
              (target.icmpHosts ??= []).push(args.host);
              return { status: 'success', latency: 12, address: '127.0.0.1', ttl: 128 };
            }
            return {
              online: true,
              interfaceType: 'Wi-Fi',
              adapter: 'Fixture adapter',
              rxMbps: 2.45,
              txMbps: 0.072,
              rxLinkMbps: 1200,
              wifi: { standard: '802.11ax', generation: 'Wi-Fi 6E', channel: 5, band: '6 GHz', signal: 79,
                multiLink: false, links: [{ frequencyMhz: 5975, bandwidthMhz: 80, rssiDbm: -59 }] },
            };
          },
        },
      },
    });
  });
  await page.route('https://fonts.googleapis.com/**', (route) => route.abort());
  let httpRequests = 0;
  await page.route('**/__probe/dual', (route) => {
    httpRequests++;
    return route.fulfill({ status: 200, body: 'ok' });
  });
  await page.goto('/');

  await expect(page.getByText('Wi-Fi 6E', { exact: true })).toBeVisible();
  await expect(page.getByText('5 · 6 GHz', { exact: true })).toBeVisible();
  await expect(page.getByText('2.45 Mb/s', { exact: true })).toBeVisible();
  await expect(page.getByText('0.072 Mb/s', { exact: true })).toBeVisible();
  await expect(page.getByText('Effective type', { exact: true })).toHaveCount(0);
  await page.getByText('Wi-Fi details', { exact: true }).click();
  await expect(page.getByText('5975 MHz · 80 MHz wide · -59 dBm')).toBeVisible();

  await page.getByRole('textbox', { name: 'Target hostname or URL' }).fill(new URL('/__probe/dual', page.url()).href);
  await page.getByRole('button', { name: 'Add monitor' }).click();
  const chart = page.getByRole('img', { name: 'HTTP and ICMP latency on a shared time axis' });
  const green = '.recharts-area-curve[stroke="#16a34a"]';
  const blue = '.recharts-area-curve[stroke="#3b82f6"]';
  await expect(chart.locator(blue)).toHaveCount(1);
  await page.getByRole('button', { name: /__probe.dual/ }).click();
  await expect(page.getByText('HTTP statistics', { exact: true })).toBeVisible();
  await expect(page.getByText('ICMP statistics', { exact: true })).toBeVisible();
  await expect(page.getByText('Echo reply · 127.0.0.1 · TTL 128')).toBeVisible();
  await expect(chart.locator(green)).toHaveCount(2);
  await expect(chart.locator(blue)).toHaveCount(2);

  await page.getByRole('button', { name: 'Pause all monitors', exact: true }).click();
  const hosts = await page.evaluate(() => (window as Window & { icmpHosts?: string[] }).icmpHosts);
  expect(hosts).toEqual(Array(httpRequests).fill('127.0.0.1'));
  for (const plot of await chart.all()) {
    const http = await plot.locator(green).getAttribute('d');
    const icmp = await plot.locator(blue).getAttribute('d');
    // Both series start at the same x coordinate in each plot.
    const firstHttpX = http?.match(/^M([\d.]+),/)?.[1];
    expect(firstHttpX).toBeDefined();
    expect(firstHttpX).toBe(icmp?.match(/^M([\d.]+),/)?.[1]);
  }
});

test('keeps the HTTP reading live and drops ICMP that finishes after reset', async ({ page }) => {
  await page.addInitScript(() => {
    const target = window as Window & { finishIcmp?: () => void };
    Object.defineProperty(window, '__TAURI__', {
      value: { core: {
        invoke: async (command: string) => {
          if (command === 'connection_snapshot') return { online: true };
          return new Promise((resolve) => {
            target.finishIcmp = () => resolve({ status: 'success', latency: 8 });
          });
        },
      } },
    });
  });
  await page.route('https://fonts.googleapis.com/**', (route) => route.abort());
  await page.route('**/__probe/independent', (route) => route.fulfill({ status: 200, body: 'ok' }));
  await page.goto('/');
  await page.getByRole('textbox', { name: 'Target hostname or URL' }).fill(new URL('/__probe/independent', page.url()).href);
  await page.getByRole('button', { name: 'Add monitor' }).click();
  const samples = () => page.evaluate(() => {
    const stored = JSON.parse(localStorage.getItem('netprobe-storage')!);
    return (Object.values(stored.state.monitors)[0] as { results: unknown[] }).results;
  });
  await expect.poll(samples).toMatchObject([{ status: 'success' }]);
  await page.getByRole('button', { name: 'Reset all monitors' }).click();
  await page.evaluate(() => (window as Window & { finishIcmp?: () => void }).finishIcmp?.());
  await expect.poll(samples).toEqual([]);
});
