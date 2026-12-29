import '@fontsource-variable/geist/index.css';
import './styles.css';
import type { FailureCode, Output, Reply, Request, Settings, ZipEntry, ZipLevel } from './compress/types';
import type { Strength } from './compress/steps';
import { createEditor } from './edit';
import { readDrop, readFolder, single, type Pick } from './files';
import { setIcon, type Icon } from './icons';
import { count, enter, leave, morph, reveal, squeeze } from './motion';
import { formatSize, smallName, uniquePaths, zipName } from './names';

type Mode = 'compress' | 'edit' | 'zip';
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
}

const ZIP_CAP = 2 * 1024 ** 3;
const HEAVY = 300 * 1024 ** 2;
const FAILURES: Record<FailureCode, string> = {
  locked: 'Locked. Remove its password, then add it again',
  broken: "Can't be opened. It may be damaged",
  'too-large': 'Too large for this browser to handle',
};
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

let mode: Mode = 'compress';
const lists: Record<Exclude<Mode, 'edit'>, Item[]> = { compress: [], zip: [] };
let zipResult: Output | null = null;
let busy = false;
let stopped = false;
let replacing: Item | null = null;

// ---------- Worker ----------

let worker: Worker | null = null;
let abort: (() => void) | null = null;

function work(request: Request, progress: (fraction: number) => void): Promise<Output> {
  worker ??= new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  const current = worker;
  return new Promise((resolve, reject) => {
    abort = () => reject('stopped');
    current.onerror = () => {
      dropWorker();
      reject('broken');
    };
    current.onmessage = ({ data }: MessageEvent<Reply>) => {
      if (data.type === 'progress') progress(data.fraction);
      else if (data.type === 'done') resolve(data.output);
      else if (data.type === 'failed') {
        // After running out of memory the engine can't be trusted, so the next file gets a fresh one.
        if (data.code === 'too-large') dropWorker();
        reject(data.code);
      }
    };
    current.postMessage(request);
  });
}

function dropWorker() {
  worker?.terminate();
  worker = null;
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
  if (!lists.compress.includes(item) && !lists.zip.includes(item)) return drawNext();
  artist ??= new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  artist.onerror = () => {
    artist?.terminate();
    artist = null;
    drawNext();
  };
  artist.onmessage = ({ data }: MessageEvent<Reply>) => {
    // Without a preview, for example for a locked PDF, the icon simply stays.
    if (data.type === 'preview') {
      const canvas = document.createElement('canvas');
      canvas.width = data.picture.width;
      canvas.height = data.picture.height;
      canvas.getContext('bitmaprenderer')!.transferFromImageBitmap(data.picture);
      const tile = item.row.querySelector('.tile')!;
      tile.classList.add('preview');
      tile.replaceChildren(canvas);
      if (data.meta && item.state !== 'done') {
        item.meta = data.meta;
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

const sameSettings = (a: Settings | undefined, b: Settings) => JSON.stringify(a) === JSON.stringify(b);

// ---------- Adding and removing ----------

const isPdf = (file: File) => file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
const isImage = (file: File) => /^image\/(jpeg|png|webp)$/.test(file.type) || /\.(jpe?g|png|webp)$/i.test(file.name);

function describe({ name, isFolder, entries }: Pick): { meta: string; icon: Icon } {
  if (isFolder) return { meta: `Folder, ${plural(entries.length, 'file')}`, icon: 'folder' };
  const kind = name.includes('.') ? name.split('.').pop()!.toUpperCase().slice(0, 8) : 'File';
  return { meta: kind, icon: isPdf(entries[0].file) ? 'pdf' : isImage(entries[0].file) ? 'image' : 'text' };
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const sum = (items: Item[], size: (item: Item) => number) => items.reduce((total, item) => total + size(item), 0);

function add(picks: Pick[]) {
  if (mode === 'edit') return void editor.take(picks.flatMap((pick) => pick.entries.map((entry) => entry.file)));
  if (busy) return say('Wait until this finishes, then add more files.');
  const list = lists[mode];
  let skipped: string[] = [];
  let usable = picks.filter((pick) => pick.entries.length > 0);
  if (mode === 'compress') {
    const files = usable.flatMap((pick) => pick.entries.map((entry) => entry.file));
    skipped = files.filter((file) => !isPdf(file) && !isImage(file)).map((file) => file.name);
    usable = files.filter((file) => isPdf(file) || isImage(file)).map(single);
  } else {
    let total = sum(list, (item) => item.size);
    usable = usable.filter((pick) => {
      const size = pick.entries.reduce((all, { file }) => all + file.size, 0);
      if (total + size > ZIP_CAP) return skipped.push(pick.name), false;
      total += size;
      return true;
    });
  }
  say(skipped.length ? skippedMessage(skipped) : '');
  if (!usable.length) return;

  const items = usable.map(createItem);
  if (replacing && lists.compress.includes(replacing)) {
    replacing.row.replaceWith(items[0].row);
    list.splice(list.indexOf(replacing), 1, ...items);
  } else list.push(...items);
  replacing = null;
  zipResult = mode === 'zip' ? null : zipResult;

  const show = () => {
    render();
    items.forEach((item, i) => enter(item.row, i));
  };
  if (list.length === items.length) morph(show);
  else show();
  drawPreviews(items);
}

function skippedMessage(names: string[]) {
  const which = names.length === 1 ? `"${names[0]}"` : `${names.length} files`;
  return mode === 'compress'
    ? `${which} skipped. Only PDF, JPG, PNG and WebP can be made smaller here. Use "Bundle into a ZIP" for other files.`
    : `${which} skipped. A ZIP made here can hold up to 2 GB.`;
}

function createItem(pick: Pick): Item {
  const row = ($<HTMLTemplateElement>('row').content.cloneNode(true) as DocumentFragment).firstElementChild as HTMLElement;
  const item: Item = {
    name: pick.name,
    ...describe(pick),
    entries: pick.entries,
    size: pick.entries.reduce((all, { file }) => all + file.size, 0),
    row,
    state: 'ready',
  };
  const part = (name: string) => row.querySelector<HTMLElement>(`.${name}`)!;
  setIcon(part('tile'), item.icon);
  setIcon(part('remove'), 'x');
  part('name').textContent = item.name;
  part('name').title = item.name;
  part('remove').ariaLabel = `Remove ${item.name}`;
  part('remove').onclick = () => remove(item);
  part('act').onclick = () => {
    if (item.state !== 'failed') return save(item.output!.blob, resultName(item));
    replacing = item;
    picker.click();
  };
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
  if (!list.length) return morph(render);
  void leave(item.row, render);
}

function clear() {
  if (mode === 'edit') return;
  lists[mode] = [];
  if (mode === 'zip') zipResult = null;
  say('');
  morph(render);
}

// ---------- Working ----------

async function compress(items: Item[]) {
  const settings = readSettings();
  items.forEach((item) => (item.state = 'waiting'));
  await run(async () => {
    for (const [index, item] of items.entries()) {
      item.state = 'working';
      render();
      const bar = item.row.querySelector<HTMLElement>('.bar')!;
      const progress = (fraction: number) => {
        bar.style.setProperty('--share', String(fraction));
        setOverall((index + fraction) / items.length, `Compressing file ${index + 1} of ${items.length}`);
      };
      progress(0);
      try {
        item.output = await work({ type: 'compress', file: item.entries[0].file, settings }, progress);
        item.used = settings;
        item.state = 'done';
        if (item.output.meta) item.meta = item.output.meta;
        updateRow(item);
        squeeze(bar, item.output.blob.size / item.size);
        count(item.row.querySelector<HTMLElement>('.now')!, item.size, item.output.blob.size, formatSize);
      } catch (reason) {
        if (stopped) break;
        item.output = undefined;
        item.failure = reason as FailureCode;
        item.state = 'failed';
      }
    }
    // Whatever was stopped keeps its earlier result, if it had one.
    for (const item of items) if (item.state === 'waiting' || item.state === 'working') item.state = item.output ? 'done' : 'ready';
  });
  const { saved, before, after } = totals();
  if (!stopped) {
    if (before) squeeze($('overall'), after / before);
    count($('total'), 0, saved, savedText);
    announce(savedText(saved));
  }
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
  abort = null;
  render();
}

function stop() {
  stopped = true;
  dropWorker();
  abort?.();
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

async function downloadAll() {
  if (mode === 'zip') return save(zipResult!.blob, zipName($<HTMLInputElement>('zip-name').value));
  const done = lists.compress.filter((item) => item.output);
  if (done.length === 1) return save(done[0].output!.blob, resultName(done[0]));
  const names = uniquePaths(done.map(resultName));
  const button = $<HTMLButtonElement>('download-all');
  button.disabled = true;
  try {
    const entries = done.map((item, i) => ({ path: names[i], file: new File([item.output!.blob], names[i]) }));
    save((await work({ type: 'zip', entries, level: 0 }, () => {})).blob, 'Smaller files.zip');
  } catch {
    say('Downloading everything at once failed. Use the Download button next to each file instead.');
  }
  button.disabled = false;
}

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
  picker.accept = mode === 'zip' ? '' : mode === 'edit' ? '.pdf' : '.pdf,.jpg,.jpeg,.png,.webp';
  if (mode === 'edit') return renderEditor();
  $('editor').hidden = $('signed').hidden = true;

  const list = lists[mode];
  const words = WORDS[mode];
  const { done, before, after, saved } = totals();
  const pending = list.filter((item) => item.state === 'ready');
  const finished = mode === 'zip' ? zipResult !== null : done.length > 0;
  const step = !list.length ? 1 : finished && !busy && (mode === 'zip' || !pending.length) ? 3 : 2;

  document.body.classList.toggle('empty', !list.length);
  document.body.classList.toggle('busy', busy);
  form.inert = busy;
  document.querySelector<HTMLFieldSetElement>('.modes')!.disabled = busy;

  showStep(step);
  $('step-two').textContent = words.step;
  $('best-name').textContent = words.best;
  $('best-hint').textContent = words.bestHint;
  $('balanced-hint').textContent = words.balanced;
  $('smallest-name').textContent = words.smallest;
  $('smallest-hint').textContent = words.smallestHint;

  const showDrop = !list.length || step === 2;
  $('drop').hidden = busy || !showDrop;
  const target = mode === 'zip' ? 'files or folders' : 'PDFs or images';
  $('drop-title').textContent = `${touch ? 'Add' : 'Drop'} ${list.length ? 'more ' : ''}${target}${touch ? '' : ' here'}`;
  $('drop-hint').textContent = mode === 'zip' ? 'Everything you add ends up in one file that is easy to send.' : 'Add several at once, then choose how small they should be.';
  $('types').textContent = mode === 'zip' ? 'Any type, up to 2 GB' : 'PDF, JPG, PNG, WebP';
  $('choose-folder').hidden = mode !== 'zip' || touch;
  $('choose').textContent = 'Choose files';
  $<HTMLButtonElement>('choose').disabled = false;

  $('summary').hidden = !busy && !finished;
  $('stop').hidden = !busy;
  $('restart').hidden = busy;
  $('download-all').hidden = busy;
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
  $('add-more').hidden = busy || showDrop;
  $('remove-all').hidden = busy || step === 3;
  list.forEach(updateRow);
  // Before the work starts, bars compare the files with the largest one.
  const largest = Math.max(1, ...list.map((item) => item.size));
  for (const { row, state, size } of list) {
    if (state === 'ready') row.querySelector<HTMLElement>('.bar')!.style.setProperty('--share', String(size / largest));
  }
  // Putting a row back in place would restart its animations and drop keyboard focus, so only do it when the list changed.
  const rows = $('rows');
  if (rows.children.length !== list.length || list.some((item, i) => rows.children[i] !== item.row)) {
    rows.replaceChildren(...list.map((item) => item.row));
  }

  const go = $<HTMLButtonElement>('go');
  const again = step === 3;
  const changed = mode === 'compress' && done.some((item) => !sameSettings(item.used, readSettings()));
  go.disabled = !list.length || busy;
  go.classList.toggle('primary', !again || changed);
  if (!list.length) go.textContent = 'Add files to start';
  else if (busy) go.textContent = 'Working';
  else if (mode === 'zip') go.textContent = again ? 'Make ZIP again' : 'Make ZIP';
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
