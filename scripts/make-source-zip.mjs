// The AGPL lets visitors ask for this app's source, so every build ships it.
// Only what is named here goes in. Nothing else in the folder can leak out.
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { strToU8, zipSync } from 'fflate';

const include = [
  'index.html', 'package.json', 'package-lock.json', 'tsconfig.json', 'vite.config.ts', 'playwright.config.ts',
  'Dockerfile', 'Caddyfile', 'compose.yaml', '.dockerignore', '.gitignore', 'README.md', 'LICENSE',
  '.github', 'src', 'scripts', 'tests', 'public/icon.svg',
];
const files = {};
const add = (path) => {
  if (statSync(path).isDirectory()) return readdirSync(path).forEach((name) => add(`${path}/${name}`));
  files[`irit/${path}`] = readFileSync(path);
};
include.forEach(add);

const libraries = ['mupdf', '@jsquash/jpeg', '@jsquash/webp', '@jsquash/oxipng', 'libheif-js', 'wasm-feature-detect', 'upng-js', 'pako', 'fflate', '@fontsource-variable/geist', '@phosphor-icons/core'];
const licenses = libraries.map((name) => {
  const folder = `node_modules/${name}`;
  const { version, license } = JSON.parse(readFileSync(`${folder}/package.json`, 'utf8'));
  const file = readdirSync(folder).find((entry) => /^licen[cs]e/i.test(entry));
  return `${'='.repeat(70)}\n${name} ${version} (${license})\n${'='.repeat(70)}\n\n${file ? readFileSync(`${folder}/${file}`, 'utf8') : `Published under ${license}.\n`}`;
});
const text = `Irit is free software under the GNU AGPL, version 3 or later.\nIts source code: /source.zip\n\nIt is built with these libraries:\n\n${licenses.join('\n\n')}`;

mkdirSync('public', { recursive: true });
writeFileSync('public/licenses.txt', text);
files['irit/THIRD_PARTY_LICENSES.txt'] = strToU8(text);
writeFileSync('public/source.zip', zipSync(files, { level: 9 }));
console.log(`source.zip: ${Object.keys(files).length} files`);
