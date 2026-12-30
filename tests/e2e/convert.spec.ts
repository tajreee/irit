import { crc32 } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { unzipSync } from 'fflate';
import * as mupdf from 'mupdf';
import { add, compress as convert, download, look, pdf, photo, row, type Upload } from './helpers';

const heic = (name: string): Upload => ({ name, mimeType: 'image/heic', buffer: readFileSync(`tests/fixtures/${name}`) });
const choose = (page: Page, name: string, value: string) => page.locator(`label:has([name=${name}][value="${value}"])`).click();
const start = async (page: Page) => {
  await page.goto('/');
  await choose(page, 'mode', 'convert');
};
const near = (colour: number[], [r, g, b]: number[], by = 12) => [r, g, b].forEach((value, i) => expect(Math.abs(colour[i] - value), `${colour} should be near ${[r, g, b]}`).toBeLessThan(by));
const RED = [255, 0, 0];
const START = { jpg: [0xff, 0xd8], png: [0x89, 0x50], webp: [0x52, 0x49] };

/** Page sizes, and which corner of each page the picture's red corner is in. */
function pages(buffer: Buffer) {
  const doc = mupdf.Document.openDocument(buffer, 'application/pdf');
  return Array.from({ length: doc.countPages() }, (_, i) => {
    const page = doc.loadPage(i);
    const [, , width, height] = page.getBounds();
    const pixmap = page.toPixmap(mupdf.Matrix.identity, mupdf.ColorSpace.DeviceRGB, false);
    const colour = (x: number, y: number) => [...pixmap.getPixels().slice(Math.floor(y) * pixmap.getStride() + Math.floor(x) * 3).slice(0, 3)];
    return { width: Math.round(width), height: Math.round(height), colour };
  });
}

for (const to of ['jpg', 'png', 'webp'] as const) {
  test(`every image type becomes ${to}, same size and colours`, async ({ page }) => {
    await start(page);
    await add(page, await photo(page, 'one.jpg', 'image/jpeg', 640, 480), await photo(page, 'two.png', 'image/png', 640, 480), await photo(page, 'three.webp', 'image/webp', 640, 480), heic('photo.heic'));
    await choose(page, 'to', to);
    const already = { jpg: 'one', png: 'two', webp: 'three' }[to];
    await expect(page.locator('.left-out .now')).toHaveText('Stays as it is');
    await expect(page.locator('.left-out .name')).toContainText(already);
    await expect(page.locator('#go')).toHaveText('Convert 3 files');
    await convert(page);
    await expect(page.locator('#total')).toHaveText('3 images are ready');
    const { name, buffer } = await download(page);
    expect(name).toBe('Converted files.zip');
    const files = unzipSync(buffer);
    expect(Object.keys(files).sort()).toEqual(['one', 'photo', 'three', 'two'].filter((base) => base !== already).map((base) => `${base}.${to}`));
    for (const file of Object.values(files)) {
      expect([...file.subarray(0, 2)]).toEqual(START[to]);
      const seen = await look(page, Buffer.from(file), [[0.05, 0.05]]);
      expect([seen.width, seen.height]).toEqual([640, 480]);
      near(seen.colours[0], RED, 20);
    }
  });
}

test('iPhone photos come out upright, in their true colours, with a preview', async ({ page }) => {
  await start(page);
  await add(page, heic('turned.heic'), heic('wide-colours.heic'));
  await expect(page.locator('.tile.preview')).toHaveCount(2, { timeout: 30_000 });
  await choose(page, 'to', 'png');
  await convert(page);
  const turned = await download(page, '.row:nth-child(1) .act');
  expect(turned.name).toBe('turned.png');
  const upright = await look(page, turned.buffer, [[0.05, 0.05], [0.95, 0.95]]);
  expect([upright.width, upright.height]).toEqual([480, 640]);
  near(upright.colours[0], RED, 20);
  // Worked out separately with another colour library.
  const wide = await look(page, (await download(page, '.row:nth-child(2) .act')).buffer, [[0.5, 0.5]]);
  near(wide.colours[0], [216, 69, 50], 6);
});

test('images become one PDF in the order you choose, on A4 or in their own shape', async ({ page }) => {
  await start(page);
  await add(page, heic('photo.heic'), await photo(page, 'tall.png', 'image/png', 300, 600), heic('turned.heic'), pdf('old.pdf', (await photo(page, 'x', 'image/jpeg', 300, 200)).buffer, 1));
  await expect(row(page, 'photo.heic').locator('.note')).toHaveText('Sideways A4, because this image is wide', { timeout: 30_000 });
  await expect(row(page, 'old.pdf').locator('.now')).toHaveText('Left out');
  await expect(page.locator('#outcome')).toHaveText('You get Images.pdf with 3 pages.');
  await expect(page.getByRole('button', { name: 'Move photo.heic up' })).toBeDisabled();
  await page.getByRole('button', { name: 'Move photo.heic down' }).click();
  await expect(page.getByRole('button', { name: 'Move photo.heic down' })).toBeFocused();
  await expect(page.locator('.row .name')).toHaveText(['tall.png', 'photo.heic', 'turned.heic', 'old.pdf']);
  await expect(row(page, 'photo.heic').locator('.now')).toHaveText('Page 2');
  await convert(page);
  await expect(page.locator('#total')).toHaveText('Images.pdf is ready');
  const { name, buffer } = await download(page);
  expect(name).toBe('Images.pdf');
  const a4 = pages(buffer);
  expect(a4.map(({ width, height }) => [width, height])).toEqual([[595, 842], [842, 595], [595, 842]]);
  // The wide one is 794 x 595 in the middle of its page, with white beside it.
  near(a4[1].colour(40, 20), RED, 20);
  near(a4[1].colour(10, 300), [255, 255, 255]);

  // A new order needs a new PDF.
  await page.getByRole('button', { name: 'Move turned.heic up' }).click();
  await expect(page.locator('#go')).toHaveText('Make one PDF');
  await choose(page, 'paper', 'image');
  await convert(page);
  const own = pages((await download(page)).buffer);
  expect(own.map(({ width, height }) => [width, height])).toEqual([[421, 842], [631, 842], [842, 631]]);

  await choose(page, 'pdfs', 'each');
  await convert(page);
  await expect(page.locator('#total')).toHaveText('3 PDFs are ready');
  expect(Object.keys(unzipSync((await download(page)).buffer)).sort()).toEqual(['photo.pdf', 'tall.pdf', 'turned.pdf']);
});

test('PDF pages become images, sharper for printing, and one flat ZIP holds everything', async ({ page }) => {
  await start(page);
  const picture = (await photo(page, 'x', 'image/jpeg', 600, 450)).buffer;
  await add(page, pdf('report.pdf', picture, 3), pdf('letter.pdf', picture, 1));
  // With only PDFs, turning them into PDF makes no sense.
  await expect(page.locator('[name=to][value=jpg]')).toBeChecked();
  await expect(row(page, 'report.pdf').locator('.now')).toHaveText('3 JPG images', { timeout: 30_000 });
  await convert(page);
  await expect(page.locator('#total')).toHaveText('4 images are ready');
  await expect(row(page, 'report.pdf').locator('.note')).toHaveText(/downloads as a ZIP/);
  const all = unzipSync((await download(page)).buffer);
  expect(Object.keys(all).sort()).toEqual(['letter.jpg', 'report/report-1.jpg', 'report/report-2.jpg', 'report/report-3.jpg']);
  const screen = await look(page, Buffer.from(all['report/report-2.jpg']), [[0.06, 0.17], [0.5, 0.95]]);
  expect([screen.width, screen.height]).toEqual([1240, 1755]);
  near(screen.colours[0], RED, 20);
  near(screen.colours[1], [255, 255, 255]);

  await choose(page, 'to', 'png');
  await choose(page, 'dpi', '300');
  await convert(page);
  const report = await download(page, '.row:nth-child(1) .act');
  expect(report.name).toBe('report.zip');
  const print = await look(page, Buffer.from(unzipSync(report.buffer)['report-3.png']));
  expect([print.width, print.height]).toEqual([2480, 3509]);

  // Going back to an earlier choice brings its result back.
  await choose(page, 'dpi', '150');
  await expect(page.locator('#go')).toHaveText('Convert 2 files');
  await choose(page, 'dpi', '300');
  await expect(page.locator('#total')).toHaveText('4 images are ready');
});

test('every limit gets its own clear message, and the rest continue', async ({ page }) => {
  await start(page);
  const picture = await photo(page, 'x', 'image/jpeg', 300, 200);
  const clear = await photo(page, 'clear.png', 'image/png', 400, 300, true);
  await add(
    page,
    clear,
    { ...animated(await photo(page, 'x', 'image/png', 200, 100)), name: 'moving.png' },
    pdf('locked.pdf', picture.buffer, 1, 'encrypt=aes-256,user-password=a,owner-password=b'),
    { name: 'damaged.heic', mimeType: 'image/heic', buffer: heic('photo.heic').buffer.subarray(0, 700) },
    { name: 'fake.webp', mimeType: 'image/webp', buffer: Buffer.from('not an image') },
    { ...picture, name: 'done.jpg' },
  );
  await choose(page, 'to', 'jpg');
  await convert(page);
  await expect(row(page, 'clear.png').locator('.note')).toContainText('see-through parts are now white');
  await expect(row(page, 'moving.png').locator('.note')).toContainText('only the first picture of the animation is kept');
  await expect(row(page, 'locked.pdf').locator('.note')).toHaveText('Locked. Remove its password, then add it again');
  await expect(row(page, 'damaged.heic').locator('.note')).toHaveText("Can't be opened. It may be damaged");
  await expect(row(page, 'fake.webp').locator('.note')).toHaveText("Can't be opened. It may be damaged");
  await expect(row(page, 'done.jpg').locator('.note')).toHaveText('It is already a JPG');
  const white = await look(page, (await download(page, '.row:nth-child(1) .act')).buffer, [[0.9, 0.5]]);
  near(white.colours[0], [255, 255, 255]);

  // One bad file stops the shared PDF, names itself, and can be replaced.
  await choose(page, 'to', 'pdf');
  await convert(page);
  await expect(page.getByRole('alert')).toContainText('because "damaged.heic" and 1 more didn\'t work');
  await page.getByRole('button', { name: 'Remove fake.webp' }).click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Replace file damaged.heic' }).click();
  await (await chooser).setFiles(heic('photo.heic'));
  await convert(page);
  await expect(page.locator('#total')).toHaveText('Images.pdf is ready');

  await page.locator('#picker').setInputFiles({ name: 'letter.docx', mimeType: 'application/msword', buffer: Buffer.from('x') });
  await expect(page.getByRole('alert')).toContainText('For Word, Excel or PowerPoint, use "Save as PDF" in that app.');
  await choose(page, 'mode', 'compress');
  await page.locator('#picker').setInputFiles(heic('photo.heic'));
  await expect(page.getByRole('alert')).toContainText('Turn iPhone photos (HEIC) into JPG under "Convert files" first');
});

test('Stop keeps what is finished', async ({ page }) => {
  await start(page);
  const picture = (await photo(page, 'x', 'image/jpeg', 600, 450)).buffer;
  await add(page, heic('photo.heic'), pdf('long.pdf', picture, 60));
  await choose(page, 'to', 'png');
  await choose(page, 'dpi', '300');
  await page.locator('#go').click();
  await expect(row(page, 'long.pdf')).toHaveAttribute('data-state', 'working');
  // Downloading what is ready must not disturb the file being worked on.
  expect((await download(page, '.row:nth-child(1) .act')).name).toBe('photo.png');
  await page.locator('#stop').click();
  await expect(page.locator('body.busy')).toHaveCount(0);
  await expect(row(page, 'photo.heic')).toHaveAttribute('data-state', 'done');
  await expect(row(page, 'long.pdf')).toHaveAttribute('data-state', 'ready');
  await expect(page.locator('#go')).toHaveText('Convert 1 new file');
});

for (const [name, width, height] of [['phone', 390, 844], ['small phone', 360, 640], ['tablet', 820, 1180], ['wide tablet', 1000, 800], ['narrow window', 921, 700], ['small laptop', 1101, 700], ['laptop', 1241, 800]] as const) {
  test(`${name}: tabs fit, nothing sticks out, and the order buttons are easy to reach`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await start(page);
    const wideParts = () =>
      page.evaluate(() => {
        const labels = [...document.querySelectorAll('.segments label')].filter((label) => (label as HTMLElement).offsetParent && label.scrollWidth > label.clientWidth);
        // A headline narrower than its longest word would break inside the word.
        const title = document.querySelector<HTMLElement>('#drop-title')!;
        title.style.overflowWrap = 'normal';
        const broken = title.scrollWidth > title.clientWidth;
        title.style.overflowWrap = '';
        return [document.documentElement.scrollWidth - innerWidth, labels.length, broken];
      });
    expect(await wideParts()).toEqual([0, 0, false]);
    await add(page, heic('photo.heic'), { ...heic('turned.heic'), name: 'A very long name for a holiday photo from last summer at the lake.heic' });
    await expect(page.locator('.tile.preview')).toHaveCount(2, { timeout: 30_000 });
    expect(await wideParts()).toEqual([0, 0, false]);
    for (const button of await page.locator('.up, .down').all()) {
      await button.scrollIntoViewIfNeeded();
      await expect(button).toBeInViewport({ ratio: 1 });
      expect((await button.boundingBox())!.width).toBeGreaterThanOrEqual(width <= 920 ? 44 : 40);
    }
    await convert(page);
    await expect(page.locator('#download-all')).toBeInViewport({ ratio: 1 });
    expect(await wideParts()).toEqual([0, 0, false]);
  });
}

/** Turns a PNG into an animated one with two equal frames. */
function animated({ buffer, ...rest }: Upload): Upload {
  const chunk = (name: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(name), data]);
    const [length, check] = [Buffer.alloc(4), Buffer.alloc(4)];
    length.writeUInt32BE(data.length);
    check.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, check]);
  };
  const numbers = (...values: number[]) => Buffer.concat(values.map((value) => Buffer.from([value >>> 24, value >>> 16, value >>> 8, value])));
  const frame = (order: number) => chunk('fcTL', Buffer.concat([numbers(order, buffer.readUInt32BE(16), buffer.readUInt32BE(20), 0, 0), Buffer.from([0, 1, 0, 2, 0, 0])]));
  const parts: { name: string; data: Buffer }[] = [];
  for (let at = 8; at < buffer.length; at += buffer.readUInt32BE(at) + 12) parts.push({ name: buffer.toString('latin1', at + 4, at + 8), data: buffer.subarray(at + 8, at + 8 + buffer.readUInt32BE(at)) });
  const pixels = Buffer.concat(parts.filter(({ name }) => name === 'IDAT').map(({ data }) => data));
  const bytes = [buffer.subarray(0, 8), chunk('IHDR', parts[0].data), chunk('acTL', numbers(2, 0)), frame(0), chunk('IDAT', pixels), frame(1), chunk('fdAT', Buffer.concat([numbers(2), pixels])), chunk('IEND', Buffer.alloc(0))];
  return { ...rest, buffer: Buffer.concat(bytes) };
}
