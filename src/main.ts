import '@fontsource-variable/geist/index.css';
import './styles.css';
import type { Converted, ConvertSettings, FailureCode, ImageKind, Output, Reply, Request, Settings, ZipEntry, ZipLevel } from './compress/types';
import type { Strength } from './compress/steps';
import { createEditor } from './edit';
import { readDrop, readFolder, single, type Pick } from './files';
import { setIcon, type Icon } from './icons';
import { count, enter, glide, leave, morph, reveal, squeeze } from './motion';
import { baseName, formatSize, smallName, uniquePaths, zipName } from './names';

type Mode = 'compress' | 'convert' | 'edit' | 'zip';
type Kind = 'pdf' | 'heic' | ImageKind;
type State = 'ready' | 'waiting' | 'working' | 'done' | 'failed';
interface Item {
  name: string;
  meta: string;
  icon: Icon;
  size: number;
  entries: ZipEntry[];
  row: HTMLElement;
  state: State;
  output?: Output;
  failure?: FailureCode;
  /** The settings that produced the output. */
  used?: Settings;
  /** The converted files, and the settings they are for. */
  made?: Converted & { key: string };
  /** The image as it goes into a shared PDF, kept so a new order is quick. */
  picture?: Converted;
  /** Known once the preview is drawn. */
  pages?: number;
  wide?: boolean;
}

const ZIP_CAP = 2 * 1024 ** 3;
const HEAVY = 300 * 1024 ** 2;
const FAILURES: Record<FailureCode, string> = {
  locked: 'Locked. Remove its password, then add it again',
  broken: "Can't be opened. It may be damaged",
  'too-large': 'Too large for this browser to handle',
};
const KINDS = new Map<string | undefined, Kind>([['pdf', 'pdf'], ['jpg', 'jpg'], ['jpeg', 'jpg'], ['png', 'png'], ['webp', 'webp'], ['heic', 'heic'], ['heif', 'heic']]);
const LABELS: Record<Kind, string> = { pdf: 'PDF', jpg: 'JPG', png: 'PNG', webp: 'WebP', heic: 'HEIC' };
const WORDS = {
  compress: { step: 'Choose how small', best: 'Best quality', bestHint: 'Closest to the original', balanced: 'Good for email and sharing', smallest: 'Smallest file', smallestHint: 'Images look softer' },
  zip: { step: 'Name your ZIP', best: 'Fastest', bestHint: 'Done sooner, larger ZIP', balanced: 'Good for most files', smallest: 'Smallest ZIP', smallestHint: 'Takes longer' },
};
const LEVELS: Record<Strength, ZipLevel> = { best: 1, balanced: 6, smallest: 9 };

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const form = $<HTMLFormElement>('settings');
const picker = $<HTMLInputElement>('picker');
const folderPicker = $<HTMLInputElement>('folder-picker');
const touch = matchMedia('(hover: none)').matches;
const { hardwareConcurrency: cores = 2, deviceMemory: gigabytes = 8 } = navigator as Navigator & { deviceMemory?: number };
/** How many files are worked on at once. Phones and tablets close a page that uses too much memory, so there it is one. */
const LANES = touch ? 1 : Math.max(1, Math.min(3, cores - 1, Math.floor(gigabytes / 2)));
/** Files this large are always worked on alone. */
const ALONE = 30 * 1024 ** 2;

let mode: Mode = 'compress';
const lists: Record<Exclude<Mode, 'edit'>, Item[]> = { compress: [], convert: [], zip: [] };
let zipResult: Output | null = null;
/** All images in one PDF. Gone as soon as the list changes. */
let pdfResult: (Converted & { key: string }) | null = null;
let busy = false;
let stopped = false;
let replacing: Item | null = null;

// ---------- Worker ----------

const workers: (Worker | null)[] = [];
const aborts = new Set<() => void>();

const newWorker = () => new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });

function work<T extends Output | Converted = Output>(request: Request, progress: (fraction: number) => void, lane = 0): Promise<T> {
  const current = (workers[lane] ??= newWorker());
  let abort: () => void;
  return new Promise<T>((resolve, reject) => {
    aborts.add((abort = () => reject('stopped')));
    current.onerror = () => {
      dropWorker(lane);
      reject('broken');
    };
    current.onmessage = ({ data }: MessageEvent<Reply>) => {
      if (data.type === 'progress') progress(data.fraction);
      else if (data.type === 'done') resolve(data.output as T);
      else if (data.type === 'failed') {
        // After running out of memory the engine can't be trusted, so the next file gets a fresh one.
        if (data.code === 'too-large') dropWorker(lane);
        reject(data.code);
      }
    };
    current.postMessage(request);
  }).finally(() => aborts.delete(abort));
}

/** Packs finished files in a worker of its own, so a download never disturbs files still being worked on. */
function pack(entries: ZipEntry[]): Promise<Blob> {
  const packer = newWorker();
  return new Promise<Blob>((resolve, reject) => {
    packer.onerror = reject;
    packer.onmessage = ({ data }: MessageEvent<Reply>) => {
      if (data.type === 'done') resolve((data.output as Output).blob);
      else if (data.type === 'failed') reject(data.code);
    };
    packer.postMessage({ type: 'zip', entries, level: 0 } satisfies Request);
  }).finally(() => packer.terminate());
}

function dropWorker(lane: number) {
  workers[lane]?.terminate();
  workers[lane] = null;
}

// ---------- Previews ----------

const PREVIEW_CAP = 100 * 1024 ** 2;
const previews: Item[] = [];
let artist: Worker | null = null;

/** Previews get their own worker, so they never hold up the real work. It is closed as soon as they are done. */
function drawNext() {
  const item = previews.shift();
  if (!item) {
    artist?.terminate();
    artist = null;
    return;
  }
  if (!Object.values(lists).some((list) => list.includes(item))) return drawNext();
  artist ??= newWorker();
  artist.onerror = () => {
    artist?.terminate();
    artist = null;
    drawNext();
  };
  artist.onmessage = ({ data }: MessageEvent<Reply>) => {
    // Without a preview, for example for a locked PDF, the icon simply stays.
    if (data.type === 'preview') {
      item.pages = data.pages;
      item.wide = data.picture.width > data.picture.height;
      const canvas = document.createElement('canvas');
      canvas.width = data.picture.width;
      canvas.height = data.picture.height;
      canvas.getContext('bitmaprenderer')!.transferFromImageBitmap(data.picture);
      const tile = item.row.querySelector('.tile')!;
      tile.classList.add('preview');
      tile.replaceChildren(canvas);
      if (item.state !== 'done') {
        item.meta = data.meta ?? item.meta;
        updateRow(item);
      }
    }
    drawNext();
  };
  artist.postMessage({ type: 'preview', file: item.entries[0].file } satisfies Request);
}

function drawPreviews(items: Item[]) {
  previews.push(...items.filter(({ icon, size }) => (icon === 'pdf' || icon === 'image') && size < PREVIEW_CAP));
  if (!artist) drawNext();
}

// ---------- Settings ----------

function readSettings(): Settings {
  const data = new FormData(form);
  const choice = data.get('limit');
  const megabytes = choice === 'other' ? Number(data.get('other')) : Number(choice);
  return {
    strength: data.get('strength') as Strength,
    // A million bytes per MB is the strictest reading, so the file passes whichever way a website counts.
    limit: megabytes > 0 ? megabytes * 1_000_000 : null,
    imageType: data.get('imageType') as Settings['imageType'],
  };
}

function readConvert(): ConvertSettings {
  const data = new FormData(form);
  return { to: data.get('to') as ConvertSettings['to'], together: data.get('pdfs') === 'one', a4: data.get('paper') === 'a4', dpi: Number(data.get('dpi')) };
}

const sameSettings = (a: Settings | undefined, b: Settings) => JSON.stringify(a) === JSON.stringify(b);

// ---------- Adding and removing ----------

const kindOf = ({ name, type }: File) => KINDS.get(name.split('.').pop()?.toLowerCase()) ?? KINDS.get(type.split('/')[1]);
const fits = (file: File) => kindOf(file) !== undefined && (mode === 'convert' || kindOf(file) !== 'heic');

function describe({ name, isFolder, entries }: Pick): { meta: string; icon: Icon } {
  if (isFolder) return { meta: `Folder, ${plural(entries.length, 'file')}`, icon: 'folder' };
  const icon = kindOf(entries[0].file);
  const kind = name.includes('.') ? name.split('.').pop()!.toUpperCase().slice(0, 8) : 'File';
  return { meta: kind, icon: icon === 'pdf' ? 'pdf' : icon ? 'image' : 'text' };
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const sum = (items: Item[], size: (item: Item) => number) => items.reduce((total, item) => total + size(item), 0);

function add(picks: Pick[]) {
  if (mode === 'edit') return void editor.take(picks.flatMap((pick) => pick.entries.map((entry) => entry.file)));
  if (busy) return say('Wait until this finishes, then add more files.');
  const list = lists[mode];
  let skipped: string[] = [];
  let heic = false;
  let usable = picks.filter((pick) => pick.entries.length > 0);
  if (mode !== 'zip') {
    const files = usable.flatMap((pick) => pick.entries.map((entry) => entry.file));
    const refused = files.filter((file) => !fits(file));
    skipped = refused.map((file) => file.name);
    heic = refused.length > 0 && refused.every((file) => kindOf(file) === 'heic');
    usable = files.filter(fits).map(single);
  } else {
    let total = sum(list, (item) => item.size);
    usable = usable.filter((pick) => {
      const size = pick.entries.reduce((all, { file }) => all + file.size, 0);
      if (total + size > ZIP_CAP) return skipped.push(pick.name), false;
      total += size;
      return true;
    });
  }
  say(skipped.length ? skippedMessage(skipped, heic) : '');
  if (!usable.length) return;

  const items = usable.map(createItem);
  if (replacing && list.includes(replacing)) {
    replacing.row.replaceWith(items[0].row);
    list.splice(list.indexOf(replacing), 1, ...items);
  } else list.push(...items);
  replacing = null;
  if (mode === 'zip') zipResult = null;
  if (mode === 'convert') {
    pdfResult = null;
    // A PDF can't become a PDF, so start with the choice that makes sense.
    if (list.every((item) => kindOf(item.entries[0].file) === 'pdf') && readConvert().to === 'pdf') form.querySelector<HTMLInputElement>('[name=to][value=jpg]')!.checked = true;
  }

  const show = () => {
    render();
    items.forEach((item, i) => enter(item.row, i));
  };
  if (list.length === items.length) morph(show);
  else show();
  drawPreviews(items);
}

function skippedMessage(names: string[], heic: boolean) {
  const which = names.length === 1 ? `"${names[0]}"` : `${names.length} files`;
  if (heic) return `${which} skipped. Turn iPhone photos (HEIC) into JPG under "Convert files" first, then make them smaller here.`;
  if (mode === 'convert') return `${which} skipped. Only PDF, HEIC, JPG, PNG and WebP can be converted here. For Word, Excel or PowerPoint, use "Save as PDF" in that app.`;
  return mode === 'compress'
    ? `${which} skipped. Only PDF, JPG, PNG and WebP can be made smaller here. Use "Bundle into a ZIP" for other files.`
    : `${which} skipped. A ZIP made here can hold up to 2 GB.`;
}

function createItem(pick: Pick): Item {
  const row = ($<HTMLTemplateElement>(mode === 'convert' ? 'convert-row' : 'row').content.cloneNode(true) as DocumentFragment).firstElementChild as HTMLElement;
  const item: Item = {
    name: pick.name,
    ...describe(pick),
    entries: pick.entries,
    size: pick.entries.reduce((all, { file }) => all + file.size, 0),
    row,
    state: 'ready',
  };
  const part = (name: string) => row.querySelector<HTMLElement>(`.${name}`)!;
  row.querySelectorAll<HTMLElement>('[data-icon]').forEach((element) => setIcon(element, element.dataset.icon as Icon));
  setIcon(part('tile'), item.icon);
  part('name').textContent = item.name;
  part('name').title = item.name;
  part('remove').ariaLabel = `Remove ${item.name}`;
  part('remove').onclick = () => remove(item);
  part('act').onclick = () => {
    if (item.state !== 'failed') return void saveFiles(filesOf(item), `${baseName(item.name)}.zip`, part('act') as HTMLButtonElement);
    replacing = item;
    picker.click();
  };
  if (mode === 'convert') {
    part('up').ariaLabel = `Move ${item.name} up`;
    part('down').ariaLabel = `Move ${item.name} down`;
    part('up').onclick = () => move(item, -1);
    part('down').onclick = () => move(item, 1);
    return item;
  }
  part('try').onclick = () => {
    form.querySelector<HTMLInputElement>('[name=strength][value=smallest]')!.checked = true;
    void compress([item]);
  };
  return item;
}

function remove(item: Item) {
  if (mode === 'edit') return;
  const list = lists[mode];
  list.splice(list.indexOf(item), 1);
  if (mode === 'zip') zipResult = null;
  if (mode === 'convert') pdfResult = null;
  if (!list.length) return morph(render);
  void leave(item.row, render);
}

function clear() {
  if (mode === 'edit') return;
  lists[mode] = [];
  if (mode === 'zip') zipResult = null;
  if (mode === 'convert') pdfResult = null;
  say('');
  morph(render);
}

// ---------- Working ----------

async function compress(items: Item[]) {
  const settings = readSettings();
  await run(() =>
    eachFile(items, 'Compressing', async (item, progress, lane) => {
      item.output = await work({ type: 'compress', file: item.entries[0].file, settings }, progress, lane);
      item.used = settings;
      item.state = 'done';
      if (item.output.meta) item.meta = item.output.meta;
      updateRow(item);
      squeeze(item.row.querySelector<HTMLElement>('.bar')!, item.output.blob.size / item.size);
      count(item.row.querySelector<HTMLElement>('.now')!, item.size, item.output.blob.size, formatSize);
    }),
  );
  const { saved, before, after } = totals();
  if (!stopped) {
    if (before) squeeze($('overall'), after / before);
    count($('total'), 0, saved, savedText);
    announce(savedText(saved));
  }
}

type Job = (item: Item, progress: (fraction: number) => void, lane: number) => Promise<void>;

/** Works on several files at once where the device can take it. A file that fails says why, and the rest go on. */
async function eachFile(items: Item[], verb: string, job: Job) {
  items.forEach((item) => (item.state = 'waiting'));
  const shares = new Map<Item, number>();
  let finished = 0;
  const show = () => {
    const share = [...shares.values()].reduce((total, one) => total + one, 0) / items.length;
    setOverall(share, items.length === 1 ? `${verb} your file` : `${verb}, ${finished} of ${items.length} done`);
  };
  const alone = items.filter((item) => item.size > ALONE);
  const together = items.filter((item) => item.size <= ALONE);
  const lanes = Math.min(LANES, together.length);

  const workOn = async (item: Item, lane: number, crowded: boolean) => {
    item.state = 'working';
    render();
    const progress = (fraction: number) => {
      item.row.querySelector<HTMLElement>('.bar')!.style.setProperty('--share', String(fraction));
      shares.set(item, fraction);
      show();
    };
    progress(0);
    try {
      await job(item, progress, lane);
    } catch (reason) {
      if (stopped) return;
      // Next to others a file can run out of memory, which doesn't always look like it. Alone it gets a fair chance.
      if (crowded && reason !== 'locked') {
        item.state = 'waiting';
        alone.push(item);
        return updateRow(item);
      }
      item.output = item.made = undefined;
      item.failure = reason as FailureCode;
      item.state = 'failed';
      updateRow(item);
    }
    finished++;
    shares.set(item, 1);
    show();
  };
  const takeTurns = async (queue: Item[], lane: number, crowded: boolean) => {
    for (let item; !stopped && (item = queue.shift()); ) await workOn(item, lane, crowded);
  };

  await Promise.all(Array.from({ length: lanes }, (_, lane) => takeTurns(together, lane, lanes > 1)));
  // The extra engines hold on to their memory until they are closed.
  for (let lane = 1; lane < lanes; lane++) dropWorker(lane);
  await takeTurns(alone, 0, false);
  // Whatever was stopped keeps its earlier result, if it had one.
  for (const item of items) if (item.state === 'waiting' || item.state === 'working') item.state = item.output || item.made ? 'done' : 'ready';
}

async function convert(items: Item[]) {
  const settings = readConvert();
  await run(() =>
    eachFile(items, 'Converting', async (item, progress, lane) => {
      const made = await work<Converted>({ type: 'convert', file: item.entries[0].file, settings }, progress, lane);
      item.made = { ...made, key: keyFor(item, settings) };
      if (made.meta) item.meta = made.meta;
      item.state = 'done';
      updateRow(item);
    }),
  );
  if (!stopped && convertStatus().done.length) announce($('total').textContent!);
}

async function makePdf(items: Item[]) {
  const { a4 } = readConvert();
  await run(async () => {
    const waiting = items.filter((item) => !item.picture);
    await eachFile(waiting, 'Preparing', async (item, progress, lane) => {
      item.picture = await work<Converted>({ type: 'prepare', file: item.entries[0].file }, progress, lane);
      item.state = 'ready';
      updateRow(item);
    });
    if (stopped) return;
    const failed = items.filter((item) => !item.picture);
    if (failed.length) {
      const others = failed.length > 1 ? ` and ${failed.length - 1} more` : '';
      return say(`The PDF wasn't made, because "${failed[0].name}"${others} didn't work. Replace or remove what failed, then try again.`);
    }
    setOverall(1, 'Making your PDF');
    const pictures = items.map((item) => item.picture!);
    const name = items.length === 1 ? `${baseName(items[0].name)}.pdf` : 'Images.pdf';
    try {
      const made = await work<Converted>({ type: 'bind', pictures: pictures.map(({ files }) => files[0]), name, a4 }, () => {});
      const notes = new Set(pictures.flatMap(({ notice }) => notice?.split(', ') ?? []));
      pdfResult = { ...made, notice: [...notes].join(', '), key: String(a4) };
      announce(`${name} is ready`);
    } catch {
      if (!stopped) say("The PDF couldn't be made. This browser may be low on memory, so try fewer images at once.");
    }
  });
}

async function makeZip() {
  const entries = lists.zip.flatMap((item) => item.entries);
  const paths = uniquePaths(entries.map((entry) => entry.path));
  const level = LEVELS[readSettings().strength];
  await run(async () => {
    setOverall(0, 'Making your ZIP');
    try {
      zipResult = await work(
        { type: 'zip', level, entries: entries.map(({ file }, i) => ({ file, path: paths[i] })) },
        (fraction) => setOverall(fraction, 'Making your ZIP'),
      );
      announce('Your ZIP is ready');
    } catch {
      if (!stopped) say("The ZIP couldn't be made. A file may have been moved or changed since you added it.");
    }
  });
}

async function run(job: () => Promise<void>) {
  busy = true;
  stopped = false;
  say('');
  render();
  // On a phone the button sits far below the progress and the results.
  reveal($('summary'));
  await job();
  busy = false;
  render();
}

function stop() {
  stopped = true;
  workers.forEach((_, lane) => dropWorker(lane));
  aborts.forEach((abort) => abort());
}

// ---------- Downloads ----------

const resultName = ({ name, output }: Item) => (output!.extension ? smallName(name, output!.extension) : name);

function save(blob: Blob, name: string) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}

const filesOf = (item: Item): ZipEntry[] =>
  item.made ? item.made.files.map((file) => ({ path: file.name, file })) : [{ path: resultName(item), file: new File([item.output!.blob], resultName(item)) }];

/** One file is saved as it is, several come together in a ZIP. */
async function saveFiles(entries: ZipEntry[], zip: string, button: HTMLButtonElement) {
  if (entries.length === 1) return save(entries[0].file, entries[0].path);
  button.disabled = true;
  try {
    save(await pack(entries), zip);
  } catch {
    say("The ZIP couldn't be made. This browser may be low on memory, so try fewer files at once.");
  }
  button.disabled = false;
}

async function downloadAll() {
  if (mode === 'zip') return save(zipResult!.blob, zipName($<HTMLInputElement>('zip-name').value));
  const status = convertStatus();
  if (mode === 'convert' && status.together) return save(pdfResult!.files[0], pdfResult!.files[0].name);
  const done = mode === 'convert' ? status.done : lists.compress.filter((item) => item.output);
  const entries = done.flatMap((item) => {
    const files = filesOf(item);
    // The images of a PDF stay together in a folder.
    return files.length > 1 ? files.map(({ path, file }) => ({ path: `${baseName(item.name)}/${path}`, file })) : files;
  });
  const paths = uniquePaths(entries.map((entry) => entry.path));
  await saveFiles(entries.map(({ file }, i) => ({ path: paths[i], file })), mode === 'convert' ? 'Converted files.zip' : 'Smaller files.zip', $('download-all'));
}

// ---------- Converting ----------

const canConvert = (item: Item, to: ConvertSettings['to']) => kindOf(item.entries[0].file) !== to;

/** Results stay with the settings they were made for, so changing your mind and back loses nothing. */
const keyFor = (item: Item, { to, a4, dpi }: ConvertSettings) => `${to} ${to === 'pdf' ? a4 : kindOf(item.entries[0].file) === 'pdf' ? dpi : ''}`;
const resultOf = (item: Item, settings: ConvertSettings) => (item.made?.key === keyFor(item, settings) ? item.made : undefined);

function convertStatus() {
  const settings = readConvert();
  const usable = lists.convert.filter((item) => canConvert(item, settings.to));
  const together = settings.to === 'pdf' && settings.together;
  if (pdfResult?.key !== String(settings.a4)) pdfResult = null;
  return {
    settings,
    usable,
    together,
    done: usable.filter((item) => resultOf(item, settings)),
    pending: usable.filter((item) => !resultOf(item, settings) && item.state !== 'failed'),
  };
}

function move(item: Item, by: number) {
  const { usable } = convertStatus();
  const place = usable.indexOf(item) + by;
  const list = lists.convert;
  const [from, to] = [list.indexOf(item), list.indexOf(usable[place])];
  [list[from], list[to]] = [list[to], list[from]];
  pdfResult = null;
  glide(list.map(({ row }) => row), render);
  const [same, other] = by < 0 ? ['.up', '.down'] : ['.down', '.up'];
  const button = item.row.querySelector<HTMLButtonElement>(same)!;
  (button.disabled ? item.row.querySelector<HTMLButtonElement>(other)! : button).focus({ preventScroll: true });
  announce(`${item.name} is now page ${place + 1}`);
}

function updateConvertRow(item: Item) {
  const { settings, usable, together } = convertStatus();
  const { to, a4 } = settings;
  const { row, failure } = item;
  const part = (name: string) => row.querySelector<HTMLElement>(`.${name}`)!;
  const usual = canConvert(item, to);
  const made = together ? undefined : resultOf(item, settings);
  const active = item.state === 'waiting' || item.state === 'working' || (item.state === 'failed' && usual);
  const state: State = active ? item.state : made ? 'done' : 'ready';
  const place = usable.indexOf(item);
  const isDocument = kindOf(item.entries[0].file) === 'pdf';

  let now = `${baseName(item.name)}.${to}`;
  let note = `${LABELS[to]} ${to === 'pdf' ? 'with one page' : 'image'}`;
  if (state === 'waiting') [now, note] = ['Waiting', ''];
  else if (state === 'working') [now, note] = ['Converting', ''];
  else if (state === 'failed') [now, note] = ['Not converted', FAILURES[failure!]];
  else if (!usual) [now, note] = to === 'pdf' ? ['Left out', 'Already a PDF. Join PDFs in Edit PDF pages'] : ['Stays as it is', `It is already a ${LABELS[to]}`];
  else if (made) {
    const several = made.files.length > 1;
    if (several) now = `${made.files.length} ${LABELS[to]} images`;
    note = [formatSize(sizeOf(made.files)), several && 'downloads as a ZIP', made.notice].filter(Boolean).join(', ');
  } else if (together) {
    const shape = item.wide === undefined ? 'A4' : item.wide ? 'Sideways A4, because this image is wide' : 'Upright A4';
    [now, note] = [`Page ${place + 1}`, a4 ? shape : 'Same shape as the image'];
  } else if (isDocument && item.pages !== 1) [now, note] = [`${item.pages ?? ''} ${LABELS[to]} images`.trim(), 'One image for each page'];

  row.dataset.state = state;
  row.classList.toggle('left-out', !usual);
  part('meta').textContent = `${item.meta}, ${formatSize(item.size)}`;
  part('now').textContent = now;
  part('note').textContent = note;
  part('act').hidden = state !== 'done' && state !== 'failed';
  part('act').textContent = state === 'failed' ? 'Replace file' : 'Download';
  part('act').ariaLabel = `${part('act').textContent} ${item.name}`;
  part('up').hidden = part('down').hidden = !together || !usual || usable.length < 2 || busy || state === 'failed';
  (part('up') as HTMLButtonElement).disabled = place === 0;
  (part('down') as HTMLButtonElement).disabled = place === usable.length - 1;
}

const sizeOf = (files: File[]) => files.reduce((total, file) => total + file.size, 0);

// ---------- Showing ----------

function totals() {
  const done = lists.compress.filter((item) => item.output);
  const before = sum(done, (item) => item.size);
  const after = sum(done, (item) => item.output!.blob.size);
  return { done, before, after, saved: before - after };
}

const savedText = (saved: number) => (saved > 0 ? `You saved ${formatSize(saved)}` : 'Your files were already small');
const announce = (text: string) => ($('live').textContent = text);

function say(text: string) {
  $('message').textContent = text;
  $('message').hidden = !text;
}

function setOverall(fraction: number, title: string) {
  $('overall').style.setProperty('--share', String(fraction));
  if ($('total').textContent !== title) $('total').textContent = title;
}

function render() {
  document.body.dataset.mode = mode;
  document.querySelectorAll<HTMLElement>('[data-for]').forEach((element) => (element.hidden = !element.dataset.for!.split(' ').includes(mode)));
  $('step-one').textContent = mode === 'edit' ? 'Add a PDF' : 'Add files';
  picker.multiple = mode !== 'edit';
  picker.accept = mode === 'zip' ? '' : mode === 'edit' ? '.pdf' : `.pdf,.jpg,.jpeg,.png,.webp${mode === 'convert' ? ',.heic,.heif' : ''}`;
  if (mode === 'edit') return renderEditor();
  $('editor').hidden = $('signed').hidden = true;

  const list = lists[mode];
  const words = WORDS[mode === 'zip' ? 'zip' : 'compress'];
  const status = convertStatus();
  const { settings, usable, together } = status;
  const { done, before, after, saved } = totals();
  const pending = mode === 'convert' ? status.pending : list.filter((item) => item.state === 'ready');
  const single = mode === 'zip' ? zipResult : mode === 'convert' && together ? pdfResult : null;
  const finished = single !== null || (mode === 'compress' ? done.length > 0 : mode === 'convert' && !together && status.done.length > 0);
  const step = !list.length ? 1 : finished && !busy && (single || !pending.length) ? 3 : 2;

  document.body.classList.toggle('empty', !list.length);
  document.body.classList.toggle('busy', busy);
  form.inert = busy;
  document.querySelector<HTMLFieldSetElement>('.modes')!.disabled = busy;

  showStep(step);
  $('step-two').textContent = mode === 'convert' ? 'Choose a type' : words.step;
  $('best-name').textContent = words.best;
  $('best-hint').textContent = words.bestHint;
  $('balanced-hint').textContent = words.balanced;
  $('smallest-name').textContent = words.smallest;
  $('smallest-hint').textContent = words.smallestHint;

  const showDrop = !list.length || step === 2;
  $('drop').hidden = busy || !showDrop;
  const target = mode === 'zip' ? 'files or folders' : 'PDFs or images';
  $('drop-title').textContent = `${touch ? 'Add' : 'Drop'} ${list.length ? 'more ' : ''}${target}${touch ? '' : ' here'}`;
  $('drop-hint').textContent = {
    compress: 'Add several at once, then choose how small they should be.',
    convert: 'Turn photos into a PDF, PDF pages into images, or one image type into another.',
    zip: 'Everything you add ends up in one file that is easy to send.',
  }[mode];
  $('types').textContent = { compress: 'PDF, JPG, PNG, WebP', convert: 'PDF, HEIC, JPG, PNG, WebP', zip: 'Any type, up to 2 GB' }[mode];
  $('choose-folder').hidden = mode !== 'zip' || touch;
  $('choose').textContent = 'Choose files';
  $<HTMLButtonElement>('choose').disabled = false;

  $('summary').hidden = !busy && !finished;
  $('stop').hidden = !busy;
  $('restart').hidden = busy;
  $('download-all').hidden = busy;
  $('overall').hidden = mode === 'convert' && !busy;
  if (busy) {
    $('total-now').textContent = 'Keep this tab open until it finishes';
    $('total-was').textContent = '';
  } else if (mode === 'zip' && zipResult) {
    $('total').textContent = `${zipName($<HTMLInputElement>('zip-name').value)} is ready`;
    const size = sum(list, (item) => item.size);
    $('total-now').textContent = `${formatSize(zipResult.blob.size)} now`;
    $('total-was').textContent = `${plural(fileCount(), 'file')}, ${formatSize(size)} before`;
    $('overall').style.setProperty('--share', String(Math.min(1, zipResult.blob.size / (size || 1))));
    $('download-all').textContent = 'Download ZIP';
  } else if (mode === 'convert' && finished) {
    const files = single ? pdfResult!.files : status.done.flatMap((item) => resultOf(item, settings)!.files);
    const ready = plural(files.length, settings.to === 'pdf' ? 'PDF' : 'image');
    $('total').textContent = single ? `${files[0].name} is ready` : `${ready} ${files.length === 1 ? 'is' : 'are'} ready`;
    $('total-now').textContent = `${formatSize(sizeOf(files))}${files.length > 1 ? ' in total' : ''}`;
    $('total-was').textContent = single ? [plural(usable.length, 'page'), pdfResult!.notice].filter(Boolean).join(', ') : `Made from ${plural(status.done.length, 'file')}`;
    $('download-all').textContent = single ? 'Download PDF' : files.length === 1 ? 'Download' : 'Download all as ZIP';
  } else if (finished) {
    $('total').textContent = savedText(saved);
    $('total-now').textContent = `${formatSize(after)} now`;
    $('total-was').textContent = `${plural(done.length, 'file')}, ${formatSize(before)} before`;
    $('overall').style.setProperty('--share', String(after / (before || 1)));
    $('download-all').textContent = done.length === 1 ? 'Download' : 'Download all as ZIP';
  }

  $('list').hidden = !list.length;
  const size = sum(list, (item) => item.size);
  $('count').textContent = `${plural(fileCount(), 'file')}, ${formatSize(size)}${size > HEAVY ? '. Large files need time and memory' : ''}`;
  $('order-hint').hidden = mode !== 'convert' || !together || usable.length < 2;
  $('images-become').hidden = $('page-size').hidden = mode !== 'convert' || settings.to !== 'pdf';
  $('page-pictures').hidden = mode !== 'convert' || settings.to === 'pdf' || !list.some((item) => item.icon === 'pdf');
  $('outcome').hidden = mode !== 'convert' || !together || !usable.length || step === 3;
  $('outcome').textContent = usable.length ? `You get ${usable.length === 1 ? `${baseName(usable[0].name)}.pdf` : 'Images.pdf'} with ${plural(usable.length, 'page')}.` : '';
  $('add-more').hidden = busy || showDrop;
  $('remove-all').hidden = busy || step === 3;
  list.forEach(updateRow);
  // Before the work starts, bars compare the files with the largest one.
  const largest = Math.max(1, ...list.map((item) => item.size));
  for (const { row, state, size } of list) {
    if (state === 'ready' && mode !== 'convert') row.querySelector<HTMLElement>('.bar')!.style.setProperty('--share', String(size / largest));
  }
  // Putting a row back in place would restart its animations and drop keyboard focus, so only do it when the list changed.
  const rows = $('rows');
  if (rows.children.length !== list.length || list.some((item, i) => rows.children[i] !== item.row)) {
    rows.replaceChildren(...list.map((item) => item.row));
  }

  const go = $<HTMLButtonElement>('go');
  const again = step === 3;
  const changed = mode === 'compress' && done.some((item) => !sameSettings(item.used, readSettings()));
  go.disabled = !list.length || busy || (mode === 'convert' && !usable.length);
  go.classList.toggle('primary', !again || changed);
  if (!list.length) go.textContent = 'Add files to start';
  else if (busy) go.textContent = 'Working';
  else if (mode === 'convert') {
    const several = plural(pending.length || usable.length, status.done.length ? 'new file' : 'file');
    go.textContent = !usable.length ? 'Nothing to convert' : together ? (again ? 'Make PDF again' : usable.length > 1 ? 'Make one PDF' : 'Make PDF') : again ? 'Convert again' : `Convert ${several}`;
  } else if (mode === 'zip') go.textContent = again ? 'Make ZIP again' : 'Make ZIP';
  else go.textContent = again ? 'Compress again' : `Compress ${plural(pending.length || list.length, done.length ? 'new file' : 'file')}`;
}

function showStep(step: number) {
  [...$('steps').children].forEach((element, i) => {
    element.classList.toggle('past', i + 1 < step);
    if (i + 1 === step) element.setAttribute('aria-current', 'step');
    else element.removeAttribute('aria-current');
  });
}

function renderEditor() {
  const open = editor.isOpen();
  document.body.classList.toggle('empty', !open);
  showStep(editor.step());
  $('step-two').textContent = 'Edit pages';
  $('drop').hidden = open;
  const opening = editor.opening();
  $('drop-title').textContent = opening ? 'Opening your PDF' : `${touch ? 'Choose' : 'Drop'} a PDF to edit its pages`;
  $('drop-hint').textContent = opening ? `${opening} will be ready in a moment. The first one takes a little longer.` : "Split it into parts, add pages between others, or remove the ones you don't need.";
  $<HTMLButtonElement>('choose').disabled = Boolean(opening);
  $('types').textContent = 'One PDF at a time';
  $('choose').textContent = 'Choose a PDF';
  $('choose-folder').hidden = $('summary').hidden = $('list').hidden = true;
  editor.render();
}

const fileCount = () => sum(mode === 'edit' ? [] : lists[mode], (item) => item.entries.length);

function updateRow(item: Item) {
  if (lists.convert.includes(item)) return updateConvertRow(item);
  const { row, state, output, size, used } = item;
  const part = (name: string) => row.querySelector<HTMLElement>(`.${name}`)!;
  const now = output?.blob.size ?? size;
  const over = state === 'done' && used?.limit != null && now > used.limit;
  const kept = output && !output.extension;

  row.dataset.state = state;
  row.classList.toggle('over', over);
  row.classList.toggle('kept', Boolean(kept));
  part('meta').textContent = item.meta;
  part('was').textContent = state === 'done' && !kept ? `was ${formatSize(size)}` : state === 'waiting' || state === 'working' ? formatSize(size) : '';
  part('now').textContent =
    state === 'waiting' ? 'Waiting' : state === 'working' ? 'Compressing' : state === 'failed' ? FAILURES[item.failure!] : formatSize(now);
  if (state === 'done') part('bar').style.setProperty('--share', String(now / size));

  const percent = Math.round((1 - now / size) * 100);
  part('verdict').textContent = over ? `Still over ${formatLimit(used!.limit!)}` : kept ? 'Already small' : `${percent < 1 ? 'Under 1' : percent}% smaller`;
  const canTry = over && used!.strength !== 'smallest';
  part('try').hidden = !canTry;
  part('note').textContent = canTry ? '' : over ? 'This is the smallest' : (output?.notice ?? (kept ? 'Original kept' : used?.limit ? `Under ${formatLimit(used.limit)}` : ''));
  part('act').textContent = state === 'failed' ? 'Replace file' : 'Download';
  part('act').ariaLabel = `${part('act').textContent} ${item.name}`;
}

const formatLimit = (bytes: number) => `${Number((bytes / 1_000_000).toFixed(1))} MB`;

const editor = createEditor({ say, announce, save, refresh: () => render() });

// ---------- Events ----------

document.querySelectorAll<HTMLElement>('[data-icon]').forEach((element) => setIcon(element, element.dataset.icon as Icon));

const pick = (input: HTMLInputElement) => () => {
  replacing = null;
  input.click();
};
$('choose').onclick = $('add-more').onclick = pick(picker);
$('choose-folder').onclick = pick(folderPicker);
picker.onchange = () => {
  add([...picker.files!].map(single));
  picker.value = '';
};
picker.oncancel = () => (replacing = null);
folderPicker.onchange = () => {
  add(readFolder([...folderPicker.files!]));
  folderPicker.value = '';
};

$('stop').onclick = stop;
$('restart').onclick = $('remove-all').onclick = clear;
$('download-all').onclick = () => void downloadAll();

form.onsubmit = (event) => {
  event.preventDefault();
  if (busy || mode === 'edit' || !lists[mode].length) return;
  if (mode === 'zip') return void makeZip();
  if (mode === 'convert') {
    const { usable, pending, together } = convertStatus();
    return void (together ? makePdf(usable) : convert(pending.length ? pending : usable));
  }
  const pending = lists.compress.filter((item) => item.state === 'ready');
  void compress(pending.length ? pending : [...lists.compress]);
};
form.oninput = () => {
  $('other').hidden = new FormData(form).get('limit') !== 'other';
  if (!busy) render();
};

document.querySelectorAll<HTMLInputElement>('[name=mode]').forEach((input) => {
  // Browsers may restore the last choice after a reload.
  input.checked = input.value === mode;
  input.onchange = () => {
    mode = input.value as Mode;
    say('');
    morph(render);
  };
});

// Files can be dropped anywhere on the page, not only on the marked area.
const hasFiles = (event: DragEvent) => event.dataTransfer?.types.includes('Files');
let depth = 0;
const over = (on: boolean) => document.body.classList.toggle('dragging', on);
document.addEventListener('dragenter', (event) => hasFiles(event) && over(++depth > 0));
document.addEventListener('dragleave', (event) => hasFiles(event) && over(--depth > 0));
document.addEventListener('dragover', (event) => hasFiles(event) && event.preventDefault());
document.addEventListener('drop', async (event) => {
  if (!hasFiles(event)) return;
  event.preventDefault();
  over(Boolean((depth = 0)));
  replacing = null;
  try {
    add(await readDrop(event.dataTransfer!));
  } catch {
    say("Those files couldn't be read. Try the Choose files button instead.");
  }
});

render();
