import { mkdirSync, writeFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { unzipSync } from 'fflate';
import { add, compress, download, photo } from './helpers';

test.beforeEach(async ({ page }) => {
  await page.goto('/');
});

const note = (name: string, text: string) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(text) });

test('files come out of the ZIP exactly as they went in, folders included', async ({ page }, info) => {
  await page.getByText('Bundle into a ZIP').click();
  const picture = await photo(page, 'photo.png', 'image/png', 300, 200);
  await add(page, picture, note('data.csv', 'a,b,c\n'.repeat(50_000)), note('résumé.txt', 'one'));
  await add(page, note('résumé.txt', 'two'));

  const folder = info.outputPath('Tax papers');
  mkdirSync(`${folder}/2026`, { recursive: true });
  writeFileSync(`${folder}/2026/income.txt`, 'income');
  writeFileSync(`${folder}/list.txt`, 'list');
  await page.locator('#folder-picker').setInputFiles(folder);
  await expect(page.locator('.row')).toHaveCount(5);
  await expect(page.locator('#count')).toContainText('6 files');

  await page.locator('#zip-name').fill('Tax: 2026');
  await compress(page);
  await expect(page.locator('#total')).toHaveText('Tax 2026.zip is ready');
  const { name, buffer } = await download(page);
  expect(name).toBe('Tax 2026.zip');
  expect(buffer.length).toBeLessThan(picture.buffer.length + 20_000);

  const files = unzipSync(buffer);
  expect(Object.keys(files).sort()).toEqual(['Tax papers/2026/income.txt', 'Tax papers/list.txt', 'data.csv', 'photo.png', 'résumé (2).txt', 'résumé.txt'].sort());
  expect(Buffer.from(files['photo.png']).equals(picture.buffer)).toBe(true);
  expect(Buffer.from(files['data.csv']).toString()).toBe('a,b,c\n'.repeat(50_000));
  expect(Buffer.from(files['résumé (2).txt']).toString()).toBe('two');
});

test('changing the list after making a ZIP asks for a new one', async ({ page }) => {
  await page.getByText('Bundle into a ZIP').click();
  await add(page, note('a.txt', 'a'), note('b.txt', 'b'));
  await compress(page);
  await expect(page.locator('#go')).toHaveText('Make ZIP again');
  await page.getByRole('button', { name: 'Remove a.txt' }).click();
  await expect(page.locator('.row')).toHaveCount(1);
  await expect(page.locator('#summary')).toBeHidden();
  await expect(page.locator('#go')).toHaveText('Make ZIP');
});
