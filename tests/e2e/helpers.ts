import { readFileSync } from 'node:fs';
import { expect, type Download, type Page } from '@playwright/test';
import * as mupdf from 'mupdf';

export interface Upload {
  name: string;
  mimeType: string;
  buffer: Buffer;
}

/** A photo-like picture: smooth colours with fine grain, red in its top left corner. */
export async function photo(page: Page, name: string, type: string, width = 1600, height = 1200, clear = false): Promise<Upload> {
  const base64 = await page.evaluate(
    async ({ type, width, height, clear }) => {
      const canvas = new OffscreenCanvas(width, height);
      const context = canvas.getContext('2d')!;
      const image = context.createImageData(width, height);
      let seed = 7;
      for (let i = 0; i < image.data.length; i += 4) {
        const x = (i / 4) % width;
        const y = Math.floor(i / 4 / width);
        seed = (seed * 1103515245 + 12345) & 0x7fffffff;
        const grain = (seed >> 16) % 24;
        image.data[i] = 120 + 90 * Math.sin(x / 90) + grain;
        image.data[i + 1] = 120 + 90 * Math.cos(y / 70) + grain;
        image.data[i + 2] = 100 + 60 * Math.sin((x + y) / 120) + grain;
        image.data[i + 3] = clear && x > width / 2 ? 0 : 255;
      }
      context.putImageData(image, 0, 0);
      context.fillStyle = '#f00';
      context.fillRect(0, 0, width / 5, height / 5);
      const bytes = new Uint8Array(await (await canvas.convertToBlob({ type, quality: 0.97 })).arrayBuffer());
      let text = '';
      for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
      return btoa(text);
    },
    { type, width, height, clear },
  );
  return { name, mimeType: type, buffer: Buffer.from(base64, 'base64') };
}

/** Adds camera data saying "turn me 90 degrees clockwise". */
export function turned({ buffer, ...rest }: Upload): Upload {
  const exif = Buffer.from('ffe1002245786966000049492a00080000000100120103000100000006000000' + '00000000', 'hex');
  return { ...rest, buffer: Buffer.concat([buffer.subarray(0, 2), exif, buffer.subarray(2)]) };
}

/** A scanned-style PDF: one big picture and a line of real text on every page. */
export function pdf(name: string, picture: Buffer, pages = 2, options = 'compress'): Upload {
  const doc = new mupdf.PDFDocument();
  const image = doc.addImage(new mupdf.Image(picture));
  const font = doc.addSimpleFont(new mupdf.Font('Helvetica'));
  for (let i = 1; i <= pages; i++) {
    const content = `q 560 0 0 420 17 300 cm /Im Do Q BT /F 18 Tf 40 100 Td (Contract page ${i}) Tj ET`;
    doc.insertPage(-1, doc.addPage([0, 0, 595, 842], 0, { XObject: { Im: image }, Font: { F: font } }, content));
  }
  return { name, mimeType: 'application/pdf', buffer: Buffer.from(doc.saveToBuffer(options).asUint8Array()) };
}

export const read = async (download: Download) => readFileSync(await download.path());
export const row = (page: Page, name: string) => page.locator('.row', { has: page.locator('.name', { hasText: name }) });

export async function add(page: Page, ...files: Upload[]) {
  const before = await page.locator('.row').count();
  await page.locator('#picker').setInputFiles(files);
  await expect(page.locator('.row')).toHaveCount(before + files.length);
}

export async function compress(page: Page) {
  await page.locator('#go').click();
  await expect(page.locator('body.busy')).toHaveCount(0, { timeout: process.env.CI ? 60_000 : 20_000 });
}

export async function download(page: Page, button = '#download-all') {
  const [file] = await Promise.all([page.waitForEvent('download'), page.locator(button).first().click()]);
  return { name: file.suggestedFilename(), buffer: await read(file) };
}

/** Decodes a picture in the browser: its size and a few colours. */
export function look(page: Page, buffer: Buffer, points: [number, number][] = []) {
  return page.evaluate(
    async ({ base64, points }) => {
      const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))]));
      const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
      context.drawImage(bitmap, 0, 0);
      return {
        width: bitmap.width,
        height: bitmap.height,
        colours: points.map(([x, y]) => [...context.getImageData(x * bitmap.width, y * bitmap.height, 1, 1).data]),
      };
    },
    { base64: buffer.toString('base64'), points },
  );
}
