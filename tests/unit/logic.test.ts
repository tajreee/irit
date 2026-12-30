import { expect, test } from 'vitest';
import { fit } from '../../src/compress/steps';
import { isAnimated, sniff } from '../../src/compress/image';
import { isHeic } from '../../src/compress/heic';
import { pageFor } from '../../src/compress/paper';
import { baseName, formatSize, smallName, uniquePaths, zipName } from '../../src/names';

// Step 0 gives 1000 bytes, step 9 gives 100.
const run = (seen: number[] = []) => async (step: number) => (seen.push(step), { size: 1000 - step * 100, step });

test('without a limit each strength runs once, at its own step', async () => {
  const seen: number[] = [];
  expect((await fit('best', null, run(seen))).step).toBe(0);
  expect((await fit('balanced', null, run(seen))).step).toBe(2);
  expect((await fit('smallest', null, run(seen))).step).toBe(4);
  expect(seen).toEqual([0, 2, 4]);
});

test('a limit picks the sharpest step that fits', async () => {
  for (const [limit, step] of [[800, 2], [799, 3], [600, 4], [450, 6]]) expect((await fit('balanced', limit, run())).step).toBe(step);
  expect((await fit('smallest', 150, run())).step).toBe(9);
});

test('an impossible limit gives the smallest the strength allows', async () => {
  expect((await fit('best', 10, run())).step).toBe(3);
  expect((await fit('balanced', 10, run())).step).toBe(6);
  expect((await fit('smallest', 10, run())).step).toBe(9);
});

test('result names keep the original ending and never match the original', () => {
  expect(smallName('scan.PDF', 'pdf')).toBe('scan-small.PDF');
  expect(smallName('photo.jpeg', 'jpg')).toBe('photo-small.jpeg');
  expect(smallName('photo.v2.png', 'webp')).toBe('photo.v2-small.webp');
  expect(smallName('noending', 'jpg')).toBe('noending-small.jpg');
});

test('repeated paths get numbers, ignoring case and folders with dots', () => {
  expect(uniquePaths(['a.txt', 'A.txt', 'a (2).txt', 'b/a.txt'])).toEqual(['a.txt', 'A (2).txt', 'a (2) (2).txt', 'b/a.txt']);
  expect(uniquePaths(['v1.0/read', 'v1.0/read', '.env', '.env'])).toEqual(['v1.0/read', 'v1.0/read (2)', '.env', '.env (2)']);
});

test('only the ending is taken off a name', () => {
  expect(['IMG_1.heic', 'v1.2 plan.pdf', 'noending', '.env'].map(baseName)).toEqual(['IMG_1', 'v1.2 plan', 'noending', '.env']);
});

test('pages turn with the image, or take its shape', () => {
  const sizes = (width: number, height: number, a4: boolean) => Object.values(pageFor({ width, height }, a4)).map(Math.round);
  expect([sizes(400, 300, true), sizes(300, 400, true), sizes(300, 300, true)]).toEqual([[842, 595], [595, 842], [595, 842]]);
  expect([sizes(4000, 1000, false), sizes(100, 200, false)]).toEqual([[842, 210], [421, 842]]);
});

test('iPhone photos are known by their first bytes', () => {
  const bytes = (text: string) => new TextEncoder().encode(`....${text}....`);
  expect(['ftypheic', 'ftypmif1', 'ftypavif', 'ftypmp42', ''].map((text) => isHeic(bytes(text)))).toEqual([true, true, false, false, false]);
});

test('ZIP names are safe for Windows', () => {
  expect(zipName('Tax 2026')).toBe('Tax 2026.zip');
  expect(zipName('a/b:c?.ZIP')).toBe('abc.zip');
  expect(zipName('  ')).toBe('Files.zip');
});

test('sizes read like Windows Explorer', () => {
  expect([0, 900, 500_000, 1_990_000, 2 ** 31].map(formatSize)).toEqual(['0 B', '900 B', '488 KB', '1.9 MB', '2.00 GB']);
});

test('file types come from content, and animations are recognised', () => {
  const chunk = (name: string) => [0, 0, 0, 0, ...Buffer.from(name), 0, 0, 0, 0];
  const png = (...names: string[]) => new Uint8Array([0x89, ...Buffer.from('PNG'), 13, 10, 26, 10, ...names.flatMap(chunk)]);
  expect(sniff(png('IHDR'))).toBe('png');
  expect(sniff(new Uint8Array([0xff, 0xd8, 0xff]))).toBe('jpg');
  expect(sniff(new TextEncoder().encode('hello there, friend'))).toBeNull();
  expect(isAnimated(png('IHDR', 'acTL', 'IDAT'), 'png')).toBe(true);
  expect(isAnimated(png('IHDR', 'IDAT', 'acTL'), 'png')).toBe(false);
});
