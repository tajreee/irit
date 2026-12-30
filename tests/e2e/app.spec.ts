import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { unzipSync } from 'fflate';
import { add, compress, download, pdf, photo, row } from './helpers';

test('nothing leaves the device and nothing is stored', async ({ page, context }) => {
  const problems: string[] = [];
  const requests: string[] = [];
  const sent: string[] = [];
  page.on('console', (message) => message.type() === 'error' && problems.push(message.text()));
  page.on('pageerror', (error) => problems.push(error.message));
  context.on('request', (request) => {
    if (/^(blob|edge|chrome):/.test(request.url())) return; // The page's own memory, and the browser's download panel.
    requests.push(request.url());
    const harmless = request.url().startsWith('http://localhost:4173/') && request.method() === 'GET' && !request.postData();
    if (!harmless) sent.push(`${request.method()} ${request.url()}`);
  });
  await page.goto('/');
  const picture = await photo(page, 'one.jpg', 'image/jpeg');
  await add(page, picture, await photo(page, 'two.png', 'image/png', 600, 400), await photo(page, 'three.webp', 'image/webp'), pdf('four.pdf', picture.buffer));
  await compress(page);
  const { name, buffer } = await download(page);
  expect(name).toBe('Smaller files.zip');
  expect(Object.keys(unzipSync(buffer)).sort()).toEqual(['four-small.pdf', 'one-small.jpg', 'three-small.webp', 'two-small.png']);

  await page.getByText('Convert files').click();
  await add(page, { name: 'five.heic', mimeType: 'image/heic', buffer: readFileSync('tests/fixtures/photo.heic') }, picture);
  await compress(page);
  expect((await download(page)).name).toBe('Images.pdf');
  await page.getByText('Opens anywhere, best for photos').click();
  await compress(page);
  expect((await download(page)).name).toBe('five.jpg');

  const stored = await page.evaluate(async () => [localStorage.length, sessionStorage.length, (await indexedDB.databases()).length, (await caches.keys()).length, document.cookie]);
  expect(stored).toEqual([0, 0, 0, 0, '']);
  expect(requests.some((url) => url.endsWith('.wasm'))).toBe(true);
  expect(sent).toEqual([]);
  expect(problems).toEqual([]);
});

test('Stop keeps finished files and lets you carry on', async ({ page }) => {
  await page.goto('/');
  const big = await photo(page, 'x', 'image/jpeg', 2400, 1800);
  await add(page, await photo(page, 'quick.jpg', 'image/jpeg', 400, 300), { ...big, name: 'slow.jpg' }, { ...big, name: 'later.jpg' });
  await page.locator('#go').click();
  await expect(row(page, 'quick.jpg')).toHaveAttribute('data-state', 'done');
  await expect(row(page, 'slow.jpg')).toHaveAttribute('data-state', 'working');
  await page.locator('#stop').click();
  await expect(page.locator('body.busy')).toHaveCount(0);
  await expect(row(page, 'quick.jpg')).toHaveAttribute('data-state', 'done');
  await expect(row(page, 'slow.jpg')).toHaveAttribute('data-state', 'ready');
  await expect(page.locator('#go')).toHaveText('Compress 2 new files');
  await row(page, 'slow.jpg').getByRole('button', { name: /Remove/ }).click();
  await row(page, 'later.jpg').getByRole('button', { name: /Remove/ }).click();
  await expect(page.locator('.row')).toHaveCount(1);
  await add(page, await photo(page, 'next.jpg', 'image/jpeg', 400, 300));
  await compress(page);
  await expect(row(page, 'next.jpg')).toHaveAttribute('data-state', 'done');
});

test('several files go at once, large ones alone, and one that ran out of room gets a second chance', async ({ page }, info) => {
  // Every engine reports when it starts and ends a file. "tight.jpg" fails the first time, as if memory ran out.
  await page.addInitScript(() => {
    const log: string[] = ((window as any).log = []);
    let failed = false;
    window.Worker = class extends Worker {
      file = '';
      constructor(url: URL, options: WorkerOptions) {
        super(url, options);
        // Attached before the app's own listener, which may start the next file straight away.
        this.addEventListener('message', ({ data }) => /done|failed/.test(data.type) && this.file && log.push(`end ${this.file}`));
      }
      postMessage(message: any) {
        this.file = message.type === 'compress' ? message.file.name : '';
        if (this.file) log.push(`start ${this.file}`);
        if (this.file !== 'tight.jpg' || failed) return super.postMessage(message);
        failed = true;
        setTimeout(() => this.dispatchEvent(new MessageEvent('message', { data: { type: 'failed', code: 'too-large' } })), 300);
      }
    } as typeof Worker;
  });
  await page.goto('/');
  const picture = await photo(page, 'x', 'image/jpeg', 1600, 1200);
  mkdirSync(info.outputDir, { recursive: true });
  writeFileSync(info.outputPath('heavy.jpg'), Buffer.concat([picture.buffer, Buffer.alloc(31 * 1024 ** 2)]));
  await page.locator('#picker').setInputFiles(info.outputPath('heavy.jpg'));
  await expect(page.locator('.row')).toHaveCount(1);
  await add(page, { ...picture, name: 'tight.jpg' }, { ...picture, name: 'a.jpg' }, { ...picture, name: 'b.jpg' });
  await compress(page);
  await expect(page.locator('.row[data-state=done]')).toHaveCount(4);

  const log: string[] = await page.evaluate(() => (window as any).log);
  let [now, most] = [0, 0];
  for (const line of log) most = Math.max(most, (now += line.startsWith('start') ? 1 : 0)), line.startsWith('end') && now--;
  const cores = await page.evaluate(() => navigator.hardwareConcurrency);
  expect(most, log.join(', ')).toBe(Math.min(3, cores - 1));
  expect(log.filter((line) => line === 'start tight.jpg')).toHaveLength(2);
  expect(log[log.indexOf('start heavy.jpg') + 1]).toBe('end heavy.jpg');
  expect(log.slice(-2)).toEqual(['start tight.jpg', 'end tight.jpg']);
});

test('other file types are refused with a way forward', async ({ page }) => {
  await page.goto('/');
  await page.locator('#picker').setInputFiles({ name: 'letter.docx', mimeType: 'application/msword', buffer: Buffer.from('x') });
  await expect(page.getByRole('alert')).toContainText('Use "Bundle into a ZIP"');
  await expect(page.locator('.row')).toHaveCount(0);
});

test('dropping files anywhere on the page adds them', async ({ page }) => {
  await page.goto('/');
  const { buffer } = await photo(page, 'x', 'image/jpeg', 300, 200);
  const data = await page.evaluateHandle((bytes) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([new Uint8Array(bytes)], 'dropped.jpg', { type: 'image/jpeg' }));
    return transfer;
  }, [...buffer]);
  await page.dispatchEvent('footer', 'dragenter', { dataTransfer: data });
  await expect(page.locator('body.dragging')).toHaveCount(1);
  await page.dispatchEvent('footer', 'drop', { dataTransfer: data });
  await expect(row(page, 'dropped.jpg')).toBeVisible();
  await expect(page.locator('body.dragging')).toHaveCount(0);
});

test('works by keyboard, on a phone, and without motion', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await add(page, await photo(page, 'a rather long file name from a phone camera 2026.jpg', 'image/jpeg', 800, 600));
  await page.locator('[name=strength][value=balanced]').focus();
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('[value=smallest]')).toBeChecked();
  await page.locator('#go').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#total')).toHaveText(/You saved/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});
