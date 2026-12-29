import { expect, test } from '@playwright/test';
import * as mupdf from 'mupdf';
import { add, compress, download, pdf, photo, row } from './helpers';

test.beforeEach(({ page }) => page.goto('/'));

function open(buffer: Buffer) {
  const doc = mupdf.Document.openDocument(buffer, 'application/pdf');
  const page = doc.loadPage(0);
  const pixmap = page.toPixmap(mupdf.Matrix.identity, mupdf.ColorSpace.DeviceRGB);
  // The picture's red corner sits near the top left of the page: 17 across, 842 - 720 = 122 down.
  const at = 140 * pixmap.getStride() + 40 * pixmap.getNumberOfComponents();
  return { pages: doc.countPages(), text: page.toStructuredText('').asText(), corner: [...pixmap.getPixels().slice(at, at + 3)] };
}

test('a scanned PDF shrinks and keeps its pages, text and picture', async ({ page }) => {
  const original = pdf('scan.pdf', (await photo(page, 'x', 'image/jpeg', 2400, 1800)).buffer, 3);
  await add(page, original);
  await compress(page);
  const { name, buffer } = await download(page);
  expect(name).toBe('scan-small.pdf');
  expect(buffer.length).toBeLessThan(original.buffer.length * 0.4);
  const result = open(buffer);
  expect(result.pages).toBe(3);
  expect(result.text).toContain('Contract page 1');
  expect(result.corner[0]).toBeGreaterThan(200);
  expect(result.corner[1]).toBeLessThan(60);
  await expect(row(page, 'scan.pdf').locator('.meta')).toHaveText('PDF, 3 pages');
});

test('files show a preview of themselves, and a locked one keeps its icon', async ({ page }) => {
  const picture = await photo(page, 'photo.jpg', 'image/jpeg', 800, 600);
  await add(page, picture, pdf('scan.pdf', picture.buffer, 3), pdf('locked.pdf', picture.buffer, 1, 'encrypt=aes-256,user-password=a,owner-password=b'), pdf('last.pdf', picture.buffer, 1));
  for (const name of ['photo.jpg', 'scan.pdf', 'last.pdf']) await expect(row(page, name).locator('canvas')).toBeVisible();
  await expect(row(page, 'scan.pdf').locator('.meta')).toHaveText('PDF, 3 pages');
  await expect(row(page, 'locked.pdf').locator('.tile svg')).toBeVisible();
  // The preview shows the real first page: the picture's red corner, below a white margin.
  const [margin, corner] = await row(page, 'scan.pdf').locator('canvas').evaluate((canvas: HTMLCanvasElement) => {
    const copy = new OffscreenCanvas(canvas.width, canvas.height).getContext('2d')!;
    copy.drawImage(canvas, 0, 0);
    return [[canvas.width / 2, 4], [6, 18]].map(([x, y]) => [...copy.getImageData(x, y, 1, 1).data]);
  });
  expect(Math.min(...margin)).toBeGreaterThan(240);
  expect(corner[0]).toBeGreaterThan(200);
  expect(corner[1]).toBeLessThan(80);
});

test('a PDF meets a size limit', async ({ page }) => {
  await add(page, pdf('scan.pdf', (await photo(page, 'x', 'image/jpeg', 2400, 1800)).buffer));
  await page.getByText('Other', { exact: true }).click();
  await page.locator('[name=other]').fill('0.1');
  await compress(page);
  const { buffer } = await download(page);
  expect(buffer.length).toBeLessThanOrEqual(100_000);
  expect(open(buffer).text).toContain('Contract page 1');
});

test('locked, damaged and good files: each gets its own answer and the rest continue', async ({ page }) => {
  const picture = (await photo(page, 'x', 'image/jpeg')).buffer;
  await add(
    page,
    pdf('locked.pdf', picture, 1, 'encrypt=aes-256,user-password=a,owner-password=b'),
    { name: 'damaged.pdf', mimeType: 'application/pdf', buffer: Buffer.from('this is not a pdf') },
    { name: 'damaged.jpg', mimeType: 'image/jpeg', buffer: Buffer.from([0xff, 0xd8, 0xff, 1, 2, 3]) },
    pdf('good.pdf', picture, 1),
  );
  await compress(page);
  await expect(row(page, 'locked.pdf').locator('.now')).toHaveText('Locked. Remove its password, then add it again');
  await expect(row(page, 'damaged.pdf').locator('.now')).toHaveText("Can't be opened. It may be damaged");
  await expect(row(page, 'damaged.jpg').locator('.now')).toHaveText("Can't be opened. It may be damaged");
  await expect(row(page, 'good.pdf').locator('.verdict')).toHaveText(/% smaller/);

  // "Replace file" swaps the locked one in place.
  const chooser = page.waitForEvent('filechooser');
  await row(page, 'locked.pdf').getByRole('button', { name: /Replace file/ }).click();
  await (await chooser).setFiles(pdf('unlocked.pdf', picture, 1));
  await expect(page.locator('.row .name').first()).toHaveText('unlocked.pdf');
  await expect(page.locator('#go')).toHaveText('Compress 1 new file');
});
