import { expect, test } from '@playwright/test';
import { add, compress, download, look, photo, row, turned } from './helpers';

test.beforeEach(({ page }) => page.goto('/'));

for (const [type, ending] of [['image/jpeg', 'jpg'], ['image/png', 'png'], ['image/webp', 'webp']]) {
  test(`${ending}: smaller, same type, same size, still the same picture`, async ({ page }) => {
    const original = await photo(page, `photo.${ending}`, type);
    await add(page, original);
    await compress(page);
    const result = await download(page);
    expect(result.name).toBe(`photo-small.${ending}`);
    expect(result.buffer.length).toBeLessThan(original.buffer.length * 0.8);
    const picture = await look(page, result.buffer, [[0.05, 0.05]]);
    expect([picture.width, picture.height]).toEqual([1600, 1200]);
    expect(picture.colours[0][0]).toBeGreaterThan(200);
    expect(picture.colours[0][1]).toBeLessThan(60);
  });
}

test('a sideways phone photo comes out upright, without its camera data', async ({ page }) => {
  await add(page, turned(await photo(page, 'sideways.jpg', 'image/jpeg')));
  await compress(page);
  const { buffer } = await download(page);
  const picture = await look(page, buffer, [[0.95, 0.05]]);
  expect([picture.width, picture.height]).toEqual([1200, 1600]);
  expect(picture.colours[0][0]).toBeGreaterThan(200);
  expect(picture.colours[0][1]).toBeLessThan(60);
  expect(buffer.includes('Exif')).toBe(false);
});

test('a size limit is met when it can be', async ({ page }) => {
  await add(page, await photo(page, 'limit.jpg', 'image/jpeg', 2400, 1800));
  await page.getByText('Other', { exact: true }).click();
  await page.locator('[name=other]').fill('0.3');
  await compress(page);
  expect((await download(page)).buffer.length).toBeLessThanOrEqual(300_000);
  await expect(row(page, 'limit.jpg').locator('.note')).toHaveText('Under 0.3 MB');
});

test('an impossible limit says so, and offers the smallest setting', async ({ page }) => {
  await add(page, await photo(page, 'big.jpg', 'image/jpeg', 2400, 1800));
  await page.getByText('Other', { exact: true }).click();
  await page.locator('[name=other]').fill('0.1');
  await page.getByText('Best quality').click();
  await compress(page);
  const item = row(page, 'big.jpg');
  await expect(item.locator('.verdict')).toHaveText('Still over 0.1 MB');
  await item.getByRole('button', { name: 'Try Smallest file' }).click();
  await expect(page.locator('body.busy')).toHaveCount(0, { timeout: process.env.CI ? 60_000 : 20_000 });
  await expect(page.locator('[value=smallest]')).toBeChecked();
  await expect(item.locator('.note')).toHaveText(/Under 0.1 MB|This is the smallest/);
});

test('see-through PNG saved as JPG gets a white background and says so', async ({ page }) => {
  await add(page, await photo(page, 'logo.png', 'image/png', 800, 600, true));
  await page.getByText('JPG', { exact: true }).last().click();
  await compress(page);
  const result = await download(page);
  expect(result.name).toBe('logo-small.jpg');
  expect(Math.min(...(await look(page, result.buffer, [[0.9, 0.9]])).colours[0])).toBeGreaterThan(245);
  await expect(row(page, 'logo.png').locator('.note')).toHaveText('White background added');
});

test('see-through PNG stays see-through', async ({ page }) => {
  await add(page, await photo(page, 'logo.png', 'image/png', 800, 600, true));
  await compress(page);
  expect((await look(page, (await download(page)).buffer, [[0.9, 0.9]])).colours[0][3]).toBe(0);
});

test('a file that cannot shrink is handed back untouched', async ({ page }) => {
  await add(page, await photo(page, 'first.jpg', 'image/jpeg', 800, 600));
  await page.locator('#smallest-name').click();
  await compress(page);
  const small = await download(page);
  await page.locator('#restart').click();
  await page.getByText('Best quality').click();
  await add(page, { name: 'again.jpg', mimeType: 'image/jpeg', buffer: small.buffer });
  await compress(page);
  await expect(row(page, 'again.jpg').locator('.verdict')).toHaveText('Already small');
  const kept = await download(page);
  expect(kept.name).toBe('again.jpg');
  expect(kept.buffer.equals(small.buffer)).toBe(true);
});
