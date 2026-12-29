import { expect, test, type Page } from '@playwright/test';
import { unzipSync } from 'fflate';
import * as mupdf from 'mupdf';
import { download, pdf, photo, type Upload } from './helpers';

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await page.locator('.modes label', { hasText: 'Edit' }).click();
});

/** A PDF with a line of text on each page, bookmarks to pages 1, 3 and 5, and links from page 1 to pages 2 and 6. */
function book(name: string, tag: string, pages = 6, change: (doc: mupdf.PDFDocument) => void = () => {}): Upload {
  const doc = new mupdf.PDFDocument();
  const font = doc.addSimpleFont(new mupdf.Font('Helvetica'));
  for (let i = 1; i <= pages; i++) doc.insertPage(-1, doc.addPage([0, 0, 595, 842], 0, { Font: { F: font } }, `BT /F 40 Tf 60 700 Td (${tag} ${i}) Tj ET`));
  if (pages >= 6) {
    const outline = doc.outlineIterator();
    for (const n of [1, 3, 5]) outline.insert({ title: `Chapter ${n}`, uri: `#page=${n}`, open: false });
    doc.loadPage(0).createLink([60, 600, 200, 620], '#page=2');
    doc.loadPage(0).createLink([60, 500, 200, 520], '#page=6');
  }
  change(doc);
  return { name, mimeType: 'application/pdf', buffer: Buffer.from(doc.saveToBuffer('compress').asUint8Array()) };
}

function inspect(bytes: Uint8Array) {
  const doc = mupdf.Document.openDocument(bytes, 'application/pdf');
  const pages = Array.from({ length: doc.countPages() }, (_, i) => doc.loadPage(i));
  return {
    text: pages.map((page) => page.toStructuredText('').asText().trim()),
    sizes: pages.map((page) => page.getBounds().slice(2).map(Math.round).join('x')),
    bookmarks: (doc.loadOutline() ?? []).map(({ title, page }) => `${title}:${page! + 1}`),
    links: pages[0].getLinks().map((link) => link.getURI()),
    colour(page: number, x: number, y: number) {
      const pixmap = pages[page].toPixmap(mupdf.Matrix.identity, mupdf.ColorSpace.DeviceRGB, false, true);
      const at = y * pixmap.getStride() + x * 3;
      return [...pixmap.getPixels().slice(at, at + 3)];
    },
  };
}

async function open(page: Page, file: Upload, pages: number) {
  await page.locator('#picker').setInputFiles(file);
  await expect(page.locator('.page')).toHaveCount(pages);
}
async function insert(page: Page, button: string, kind: string, ...files: Upload[]) {
  await page.getByRole('button', { name: button, exact: true }).click();
  await page.locator(kind).click();
  if (files.length) await page.locator('#insert-picker').setInputFiles(files);
}

test('splitting gives each part its pages, and keeps bookmarks and links that still work', async ({ page }) => {
  await open(page, book('Contract.pdf', 'Page'), 6);
  await expect(page.locator('#edit-save')).toBeDisabled();
  await page.getByRole('button', { name: 'Split after page 3' }).click();
  await expect(page.locator('#result-title')).toHaveText('You will get 2 files');
  await expect(page.locator('#result-list li').nth(1)).toHaveText('Contract-part-2.pdfPages 4 to 6');
  await expect(page.locator('#edit-note')).toContainText('another part are left out');

  const { name, buffer } = await download(page, '#edit-save');
  expect(name).toBe('Contract-parts.zip');
  const files = unzipSync(buffer);
  expect(Object.keys(files)).toEqual(['Contract-part-1.pdf', 'Contract-part-2.pdf']);
  const [one, two] = Object.values(files).map(inspect);
  expect(one.text).toEqual(['Page 1', 'Page 2', 'Page 3']);
  expect(one.bookmarks).toEqual(['Chapter 1:1', 'Chapter 3:3']);
  expect(one.links).toEqual(['#page=2']);
  expect(two.text).toEqual(['Page 4', 'Page 5', 'Page 6']);
  expect(two.bookmarks).toEqual(['Chapter 5:2']);
});

test('pages, photos and blanks go exactly where they were added', async ({ page }) => {
  await open(page, book('Contract.pdf', 'Page'), 6);
  const comment = book('other.pdf', 'Other', 2, (doc) => {
    const note = doc.loadPage(0).createAnnotation('Square');
    note.setRect([100, 300, 300, 500]);
    note.setInteriorColor([1, 0, 0]);
    note.update();
  });
  await insert(page, 'Add after page 2', '#add-pdf', comment);
  await expect(page.locator('.page')).toHaveCount(8);
  await insert(page, 'Add after page 8', '#add-photo', await photo(page, 'wide.png', 'image/png', 800, 400));
  await expect(page.locator('.page')).toHaveCount(9);
  await insert(page, 'Add at the start', '#add-blank');
  await expect(page.locator('.page')).toHaveCount(10);
  await expect(page.locator('#edit-name')).toHaveText('Contract.pdf, 10 pages, 4 added');
  await page.getByRole('button', { name: 'Remove page 6' }).click();
  await expect(page.locator('.page')).toHaveCount(9);

  const { name, buffer } = await download(page, '#edit-save');
  expect(name).toBe('Contract-edited.pdf');
  const result = inspect(buffer);
  expect(result.text).toEqual(['', 'Page 1', 'Page 2', 'Other 1', 'Other 2', 'Page 4', 'Page 5', 'Page 6', '']);
  expect(new Set(result.sizes)).toEqual(new Set(['595x842']));
  expect(result.bookmarks).toEqual(['Chapter 1:2', 'Chapter 5:7']);
  // The comment drawn on the added page is still there.
  expect(result.colour(3, 200, 400)).toEqual([255, 0, 0]);
  // The wide photo is fitted: its red corner starts at the left edge, with white above it.
  const [red, green] = result.colour(8, 20, 300);
  expect(red).toBeGreaterThan(200);
  expect(green).toBeLessThan(60);
  expect(result.colour(8, 20, 100)).toEqual([255, 255, 255]);
});

test('undo brings everything back, step by step', async ({ page }) => {
  await open(page, book('a.pdf', 'Page'), 6);
  await page.locator('#cut-each').click();
  await expect(page.locator('#result-title')).toHaveText('You will get 6 files');
  await page.getByRole('button', { name: 'Remove page 1' }).click();
  await expect(page.locator('.page')).toHaveCount(5);
  await page.locator('#edit-undo').click();
  await expect(page.locator('.page')).toHaveCount(6);
  await expect(page.locator('#result-title')).toHaveText('You will get 6 files');
  await page.locator('#edit-undo').click();
  await expect(page.locator('#result-title')).toHaveText('You will get 1 file');
  await expect(page.locator('#edit-undo')).toBeDisabled();
  await expect(page.locator('#edit-save')).toHaveText('Nothing changed yet');
});

test('locked and signed PDFs say clearly what to do', async ({ page }) => {
  const picture = (await photo(page, 'x', 'image/jpeg', 300, 200)).buffer;
  const locked = pdf('secret.pdf', picture, 1, 'encrypt=aes-256,user-password=a,owner-password=b');
  await page.locator('#picker').setInputFiles(locked);
  await expect(page.getByRole('alert')).toContainText('"secret.pdf" is locked with a password');
  await expect(page.getByRole('alert')).toContainText('choose Print, then Save as PDF');
  await expect(page.locator('#editor')).toBeHidden();

  const signed = book('signed.pdf', 'Page', 2, (doc) => doc.getTrailer().get('Root').put('AcroForm', { Fields: [], SigFlags: 3 }));
  await open(page, signed, 2);
  await expect(page.locator('#signed')).toContainText('will not count as signed');
  await insert(page, 'Add after page 1', '#add-pdf', locked);
  await expect(page.getByRole('alert')).toContainText('"secret.pdf" is locked');
  await expect(page.locator('.page')).toHaveCount(2);
});

test('a long PDF opens quickly and draws pages as you scroll, and tabs keep their work', async ({ page }) => {
  await open(page, book('long.pdf', 'Page', 200), 200);
  await expect(page.locator('.page').first().locator('canvas')).toBeVisible();
  expect(await page.locator('.page canvas').count()).toBeLessThan(80);
  await page.locator('.page').last().scrollIntoViewIfNeeded();
  await expect(page.locator('.page').last().locator('canvas')).toBeVisible();
  await page.locator('.modes label', { hasText: 'smaller' }).click();
  await expect(page.locator('#editor')).toBeHidden();
  await expect(page.locator('#drop-title')).toContainText('images');
  await page.locator('.modes label', { hasText: 'Edit' }).click();
  await expect(page.locator('.page')).toHaveCount(200);
});

test('the editor works on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, book('a.pdf', 'Page'), 6);
  await page.getByRole('button', { name: 'Split after page 2' }).click();
  await insert(page, 'Add after page 1', '#add-blank');
  await expect(page.locator('#result-list li').first()).toContainText('Pages 1 to 3');
  await expect(page.locator('#edit-note')).toContainText('another part are left out');
  await expect(page.locator('#edit-note')).toContainText('never cropped');
  await expect(page.locator('#edit-save')).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});
