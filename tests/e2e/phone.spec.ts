import { devices, expect, test, type Page } from '@playwright/test';
import { add, pdf, photo } from './helpers';

const { defaultBrowserType: _, ...phone } = devices['Pixel 7'];
test.use(phone);

/** A real finger movement, which can also trigger the browser's own gestures. */
async function swipe(page: Page, fromX: number, toX: number, y: number) {
  const touch = await page.context().newCDPSession(page);
  const at = (x: number) => ({ touchPoints: [{ x, y }] });
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', ...at(fromX) });
  for (let i = 1; i <= 8; i++) {
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', ...at(fromX + ((toX - fromX) * i) / 8) });
    await page.waitForTimeout(16);
  }
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForTimeout(400);
}

test('swiping turns pages and never leaves the app', async ({ page }) => {
  await page.goto('/');
  const { buffer } = await photo(page, 'x', 'image/jpeg', 600, 400);
  await page.locator('.modes label', { hasText: 'Edit' }).tap();
  await page.locator('#picker').setInputFiles(pdf('a.pdf', buffer, 6));
  await expect(page.locator('.page')).toHaveCount(6, { timeout: 30_000 });
  await swipe(page, 60, 340, 560);
  await expect(page.locator('.page')).toHaveCount(6);

  await page.getByRole('button', { name: 'See page 2 large' }).tap();
  const title = page.locator('#preview-title');
  await expect(title).toHaveText('Pages 2 and 3 of 6');
  await swipe(page, 330, 80, 300);
  await expect(title).toHaveText('Pages 3 and 4 of 6');
  await swipe(page, 80, 330, 300);
  await expect(title).toHaveText('Pages 2 and 3 of 6');

  // Zoomed in, a swipe moves around the page, also past its edge.
  await page.locator('#preview-left .zoom').tap();
  for (let i = 0; i < 3; i++) await swipe(page, 80, 370, 250);
  await expect(title).toHaveText('Pages 2 and 3 of 6');
});

test('a phone works on one file at a time', async ({ page }) => {
  await page.goto('/');
  const { buffer } = await photo(page, 'x', 'image/jpeg', 1200, 900);
  await add(page, ...['a.jpg', 'b.jpg', 'c.jpg'].map((name) => ({ name, mimeType: 'image/jpeg', buffer })));
  await page.evaluate(() => {
    const state = ((window as any).seen = { most: 0 });
    new MutationObserver(() => (state.most = Math.max(state.most, document.querySelectorAll('.row[data-state=working]').length))).observe(document.querySelector('#rows')!, { subtree: true, attributeFilter: ['data-state'] });
  });
  await page.locator('#go').tap();
  await expect(page.locator('.row[data-state=done]')).toHaveCount(3, { timeout: 60_000 });
  expect(await page.evaluate(() => (window as any).seen.most)).toBe(1);
});

test('progress and results come into view after pressing Compress at the bottom', async ({ page }) => {
  await page.goto('/');
  await add(page, await photo(page, 'x.jpg', 'image/jpeg', 1200, 900));
  await page.locator('#go').tap();
  await expect(page.locator('#total')).toHaveText(/You saved/, { timeout: 60_000 });
  await expect(page.locator('#download-all')).toBeInViewport({ ratio: 1 });
});

for (const [name, width, height] of [['phone', 390, 844], ['small phone', 360, 640], ['phone held sideways', 844, 390], ['tablet', 820, 1180]] as const) {
  test(`${name}: both pages can be read to the end, with the buttons in reach`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto('/');
    const { buffer } = await photo(page, 'x', 'image/jpeg', 600, 400);
    await page.locator('.modes label', { hasText: 'Edit' }).tap();
    await page.locator('#picker').setInputFiles(pdf('a.pdf', buffer, 4));
    await page.getByRole('button', { name: 'See page 2 large' }).tap({ timeout: 30_000 });
    const area = page.locator('.spread');
    // How far the page reaches below the visible area.
    const below = () => page.evaluate(() => document.querySelector('#preview-right .zoom')!.getBoundingClientRect().bottom - document.querySelector('.spread')!.getBoundingClientRect().bottom);
    await expect.poll(below).toBeGreaterThan(0);
    // Drawn for the size it ends up at, so it is sharp.
    const sharpness = () => page.locator('#preview-right canvas').evaluate((canvas: HTMLCanvasElement) => canvas.height / (canvas.getBoundingClientRect().height * devicePixelRatio));
    await expect.poll(sharpness).toBeGreaterThan(0.98);
    await area.evaluate((element) => element.scrollTo(0, element.scrollHeight));
    expect(await below()).toBeLessThanOrEqual(0);
    for (const button of ['#preview-add', '#preview-split', '#preview-next', '#preview-close']) await page.locator(button).tap({ trial: true });
    await page.locator('#preview-next').tap();
    expect(await area.evaluate((element) => element.scrollTop)).toBe(0);
  });
}
