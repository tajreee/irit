import type { EditReply, EditRequest, FailureCode, Output, PageRef, PageSize } from './compress/types';
import { setIcon, type Icon } from './icons';
import { enter, leave, morph } from './motion';
import { cutEvery, partNames, removePage, toParts, type Cuts, type EditPage } from './parts';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const COLOURS = 4;
const THUMB = 264;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const isPdf = (file: File) => file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
const isImage = (file: File) => /^image\/(jpeg|png|webp)$/.test(file.type) || /\.(jpe?g|png|webp)$/i.test(file.name);
const HOW_TO_UNLOCK =
  "Open it in your browser with its password, choose Print, then Save as PDF, and add that copy here. If printing isn't allowed, ask the sender for a copy without a password.";

interface Hooks {
  say(text: string): void;
  announce(text: string): void;
  save(blob: Blob, name: string): void;
  /** Redraws the parts of the page shared by all tabs. */
  refresh(): void;
}

export function createEditor({ say, announce, save, refresh }: Hooks) {
  let name = '';
  let signed = false;
  let pages: EditPage[] = [];
  let cuts: Cuts = new Set();
  let past: { pages: EditPage[]; cuts: Cuts }[] = [];
  let saved = false;
  let working = false;
  let nextKey = 0;
  let nextSource = 1;
  let insertAt = 0;
  const tiles = new Map<number, HTMLElement>();

  // ---------- Worker: stays open as long as the PDF does ----------

  let worker: Worker | null = null;
  let ticket = 0;
  type Ask = EditRequest extends infer R ? (R extends EditRequest ? Omit<R, 'ticket'> : never) : never;
  const waiting = new Map<number, { resolve(value: unknown): void; reject(code: FailureCode): void; done?(n: number): void }>();

  function ask<T>(request: Ask, done?: (n: number) => void): Promise<T> {
    if (!worker) {
      worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = ({ data }: MessageEvent<EditReply>) => {
        const job = waiting.get(data.ticket);
        if (!job) return;
        if ('done' in data) return job.done?.(data.done);
        waiting.delete(data.ticket);
        if ('code' in data) job.reject(data.code);
        else job.resolve(data.value);
      };
      worker.onerror = () => {
        waiting.forEach((job) => job.reject('too-large'));
        waiting.clear();
      };
    }
    return new Promise<unknown>((resolve, reject) => {
      waiting.set(++ticket, { resolve, reject, done });
      worker!.postMessage({ ...request, ticket });
    }) as Promise<T>;
  }

  // ---------- Opening ----------

  const explain = (code: FailureCode, file: string) =>
    code === 'locked'
      ? `"${file}" is locked with a password, so Irit can't open it. ${HOW_TO_UNLOCK}`
      : code === 'too-large'
        ? `"${file}" is too large for this browser to handle.`
        : `"${file}" can't be opened. It may be damaged.`;

  async function open(file: File) {
    close();
    try {
      const result = await ask<{ sizes: PageSize[]; signed: boolean }>({ type: 'open', id: 0, file });
      name = file.name;
      signed = result.signed;
      pages = result.sizes.map((size, index) => ({ key: nextKey++, source: 0, index, ...size, added: false }));
      morph(() => {
        refresh();
        [...tiles.values()].forEach(enter);
      });
    } catch (code) {
      close();
      refresh();
      say(explain(code as FailureCode, file.name));
    }
  }

  function close() {
    worker?.terminate();
    worker = null;
    waiting.clear();
    watcher.disconnect();
    tiles.clear();
    pages = [];
    cuts = new Set();
    past = [];
    nextSource = 1;
    signed = saved = working = false;
  }

  /** Files dropped or chosen: the first PDF opens, anything after that is added at the end. */
  async function take(files: File[]) {
    const usable = files.filter((file) => isPdf(file) || (pages.length > 0 && isImage(file)));
    say('');
    if (!usable.length) return say(pages.length ? 'Only PDFs and JPG, PNG or WebP images can be added.' : 'Choose a PDF to start. Images can be added once it is open.');
    if (pages.length) return insert(usable, pages.length);
    await open(usable[0]);
    if (usable.length > 1 && pages.length) say(`Only "${usable[0].name}" was opened. To put other files into it, use the plus between two pages.`);
  }

  // ---------- Changing ----------

  function change(next: { pages?: EditPage[]; cuts?: Cuts }) {
    past.push({ pages, cuts });
    pages = next.pages ?? pages;
    cuts = next.cuts ?? cuts;
    saved = false;
  }

  /** The page an added one takes its size from: the one before it, or the first. */
  const neighbour = (at: number) => pages[Math.max(0, at - 1)];

  async function insert(files: File[] | 'blank', at: number) {
    const size = { width: neighbour(at).width, height: neighbour(at).height };
    const fresh: EditPage[] = [];
    const page = (source: number, index: number, measured: PageSize): EditPage => ({ key: nextKey++, source, index, ...measured, added: true });
    let problem = '';
    if (files === 'blank') {
      const id = nextSource++;
      await ask({ type: 'new-page', id, size });
      fresh.push(page(id, 0, size));
    } else {
      for (const file of files) {
        const id = nextSource++;
        try {
          if (isPdf(file)) {
            const { sizes } = await ask<{ sizes: PageSize[] }>({ type: 'open', id, file });
            sizes.forEach((measured, index) => fresh.push(page(id, index, measured)));
          } else {
            await ask({ type: 'new-page', id, size, file });
            fresh.push(page(id, 0, size));
          }
        } catch (code) {
          problem = explain(code as FailureCode, file.name);
        }
      }
    }
    say(problem);
    if (!fresh.length) return;
    // A cut in front of the new pages moves behind them, so they join the part they were added to.
    const before = pages[at - 1];
    const moved = new Set(cuts);
    if (before && moved.delete(before.key)) moved.add(fresh.at(-1)!.key);
    change({ pages: pages.toSpliced(at, 0, ...fresh), cuts: moved });
    refresh();
    fresh.forEach(({ key }, i) => enter(tiles.get(key)!, i));
    tiles.get(fresh[0].key)!.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    announce(`${plural(fresh.length, 'page')} added as page ${at + 1}`);
  }

  function remove(key: number) {
    const at = pages.findIndex((page) => page.key === key);
    const tile = tiles.get(key)!;
    change(removePage(pages, cuts, key));
    tiles.delete(key);
    void leave(tile, () => {
      refresh();
      tiles.get(pages[Math.min(at, pages.length - 1)].key)?.querySelector<HTMLElement>('.drop-page')!.focus({ preventScroll: true });
    });
    announce(`Page ${at + 1} removed`);
  }

  function cut(next: Cuts) {
    change({ cuts: next });
    refresh();
    announce(`You will get ${plural(toParts(pages, cuts).length, 'file')}`);
  }

  // ---------- Showing ----------

  /** Pages are only drawn once they come near the screen, so long PDFs open quickly. */
  const watcher = new IntersectionObserver(
    (entries) => {
      for (const { isIntersecting, target } of entries) {
        if (!isIntersecting) continue;
        watcher.unobserve(target);
        const page = pages.find(({ key }) => tiles.get(key) === target);
        if (page) void draw(page, target.querySelector('.sheet-box')!);
      }
    },
    { rootMargin: '400px' },
  );

  async function draw({ source, index }: EditPage, box: Element) {
    try {
      const picture = await ask<ImageBitmap>({ type: 'draw', page: { source, index }, height: THUMB });
      const canvas = document.createElement('canvas');
      canvas.width = picture.width;
      canvas.height = picture.height;
      canvas.getContext('bitmaprenderer')!.transferFromImageBitmap(picture);
      box.prepend(canvas);
    } catch {
      // The page still works without its picture. It just shows as an empty sheet.
    }
  }

  function createTile(page: EditPage): HTMLElement {
    const tile = ($<HTMLTemplateElement>('page').content.cloneNode(true) as DocumentFragment).firstElementChild as HTMLElement;
    tile.querySelectorAll<HTMLElement>('[data-icon]').forEach((element) => setIcon(element, element.dataset.icon as Icon));
    tile.classList.toggle('added', page.added);
    tile.querySelector<HTMLElement>('.sheet-box')!.style.setProperty('--ratio', String(page.width / page.height));
    tile.querySelector<HTMLElement>('.drop-page')!.onclick = () => remove(page.key);
    tile.querySelector<HTMLElement>('.insert')!.onclick = (event) => openMenu(event.currentTarget as HTMLElement, pages.indexOf(page) + 1);
    tile.querySelector<HTMLElement>('.snip')!.onclick = () => {
      const next = new Set(cuts);
      if (!next.delete(page.key)) next.add(page.key);
      cut(next);
    };
    watcher.observe(tile);
    return tile;
  }

  function openMenu(button: HTMLElement, at: number) {
    insertAt = at;
    $('add-title').textContent = at === 0 ? 'Add before page 1' : at === pages.length ? `Add after page ${at}` : `Add between pages ${at} and ${at + 1}`;
    $('add-size').textContent = `Same size as page ${Math.max(1, at)}`;
    const menu = $('add-menu');
    menu.showPopover();
    const from = button.getBoundingClientRect();
    const { width, height } = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(12, Math.min(from.right + 8, innerWidth - width - 12))}px`;
    menu.style.top = `${Math.max(12, Math.min(from.top - 20, innerHeight - height - 12))}px`;
    menu.querySelector('button')!.focus({ preventScroll: true });
  }

  function render() {
    const open = pages.length > 0;
    const parts = open ? toParts(pages, cuts) : [];
    const names = partNames(name, parts.length || 1);
    const changed = past.length > 0;
    $('editor').hidden = !open;
    $('signed').hidden = !open || !signed;
    $('can').hidden = open;
    $('result-files').hidden = $('edit-save').hidden = !open;
    note(open, parts.length, pages.some((page) => page.added));
    if (!open) return $('pages').replaceChildren();

    const added = pages.filter((page) => page.added).length;
    const summary = `${plural(pages.length, 'page')}${added ? `, ${added} added` : ''}`;
    $('edit-name').textContent = `${name}, ${summary}`;
    $<HTMLButtonElement>('edit-undo').disabled = !changed || working;
    $<HTMLButtonElement>('cut-five').disabled = pages.length <= 5;
    $<HTMLButtonElement>('cut-each').disabled = pages.length < 2;
    $<HTMLButtonElement>('cut-none').disabled = parts.length < 2;
    $('editor').inert = working;
    $('editor').classList.toggle('split', parts.length > 1);

    let number = 0;
    parts.forEach((part, p) => {
      const first = number + 1;
      const last = number + part.length;
      part.forEach((page, i) => {
        number++;
        if (!tiles.has(page.key)) tiles.set(page.key, createTile(page));
        const tile = tiles.get(page.key)!;
        const isCut = i === part.length - 1 && p < parts.length - 1;
        tile.classList.toggle('cut-after', isCut);
        tile.dataset.part = String(p % COLOURS);
        tile.querySelector('.number')!.textContent = page.added ? `${number}, added` : String(number);
        tile.querySelector('.strip')!.textContent = i === 0 ? `Part ${p + 1}, ${range(first, last)}` : '';
        const [drop, plus, snip] = ['.drop-page', '.insert', '.snip'].map((name) => tile.querySelector<HTMLButtonElement>(name)!);
        drop.ariaLabel = `Remove page ${number}`;
        drop.disabled = pages.length === 1;
        plus.ariaLabel = `Add after page ${number}`;
        plus.title = 'Add here';
        snip.ariaLabel = `Split after page ${number}`;
        snip.title = isCut ? 'Undo this split' : 'Split here';
        snip.ariaPressed = String(isCut);
        snip.hidden = number === pages.length;
      });
    });
    const grid = $('pages');
    const order = pages.map((page) => tiles.get(page.key)!);
    // Moving a tile restarts its animations and drops keyboard focus, so only do it when the pages changed.
    if (grid.children.length !== order.length || order.some((tile, i) => grid.children[i] !== tile)) grid.replaceChildren(...order);

    $('result-title').textContent = `You will get ${plural(parts.length, 'file')}`;
    let at = 0;
    $('result-list').replaceChildren(
      ...parts.map((part, p) => {
        const item = document.createElement('li');
        item.dataset.part = String(p % COLOURS);
        const [title, detail] = [document.createElement('b'), document.createElement('span')];
        title.textContent = names[p];
        detail.textContent = parts.length === 1 ? summary : capital(range(at + 1, (at += part.length)));
        item.append(title, detail);
        return item;
      }),
    );
    const button = $<HTMLButtonElement>('edit-save');
    button.disabled = !changed || working;
    if (!working) button.textContent = !changed ? 'Nothing changed yet' : parts.length > 1 ? `Download ${parts.length} parts as ZIP` : 'Download PDF';
  }

  const range = (first: number, last: number) => (first === last ? `page ${first}` : `pages ${first} to ${last}`);
  const capital = (text: string) => text[0].toUpperCase() + text.slice(1);

  /** Says what the current edit costs, right where the download button is. */
  function note(open: boolean, parts: number, added: boolean) {
    const split = parts > 1;
    const lines = open
      ? [
          ...(split ? ['Bookmarks and links that point to a page in another part are left out.'] : []),
          ...(added ? ['Photos are fitted on the page, never cropped.', 'Comments and filled-in forms from another PDF stay visible, but can no longer be changed. Its bookmarks and links are not copied.'] : []),
          `${name} on your device stays the same. You download a new file, and nothing is uploaded.`,
        ]
      : ['This page opens your PDF on this device. Download before you close the tab, because nothing is saved here.'];
    const title = !open ? 'Nothing is uploaded' : split && added ? 'When you split and add pages' : split ? 'When you split' : added ? 'When you add pages' : 'Your original is safe';
    const heading = document.createElement('h2');
    heading.textContent = title;
    $('edit-note').replaceChildren(
      heading,
      ...lines.map((line) => {
        const text = document.createElement('p');
        text.textContent = line;
        return text;
      }),
    );
  }

  // ---------- Saving ----------

  async function download() {
    const parts = toParts(pages, cuts);
    const names = partNames(name, parts.length);
    const button = $('edit-save');
    working = true;
    say('');
    button.textContent = parts.length > 1 ? `Making part 1 of ${parts.length}` : 'Making your PDF';
    render();
    try {
      const refs: PageRef[][] = parts.map((part) => part.map(({ source, index }) => ({ source, index })));
      const output = await ask<Output>({ type: 'save', parts: refs, names }, (done) => {
        if (done < parts.length) button.textContent = `Making part ${done + 1} of ${parts.length}`;
      });
      save(output.blob, parts.length > 1 ? `${name.replace(/\.pdf$/i, '')}-parts.zip` : names[0]);
      saved = true;
      announce('Your download is ready');
    } catch {
      say("The new PDF couldn't be made. Your computer may be low on memory. Close other tabs and try again.");
    }
    working = false;
    refresh();
  }

  // ---------- Buttons ----------

  const picker = $<HTMLInputElement>('insert-picker');
  const choose = (accept: string) => () => {
    $('add-menu').hidePopover();
    picker.accept = accept;
    picker.click();
  };
  $('add-pdf').onclick = choose('.pdf');
  $('add-photo').onclick = choose('.jpg,.jpeg,.png,.webp');
  $('add-blank').onclick = () => {
    $('add-menu').hidePopover();
    void insert('blank', insertAt);
  };
  picker.onchange = () => {
    const files = [...picker.files!];
    picker.value = '';
    void insert(files, insertAt);
  };
  $('add-first').onclick = (event) => openMenu(event.currentTarget as HTMLElement, 0);
  $('cut-each').onclick = () => cut(cutEvery(pages, 1));
  $('cut-five').onclick = () => cut(cutEvery(pages, 5));
  $('cut-none').onclick = () => cut(new Set());
  $('edit-undo').onclick = () => {
    const last = past.pop();
    if (!last) return;
    ({ pages, cuts } = last);
    saved = false;
    refresh();
    announce('Undone');
  };
  $('edit-restart').onclick = () => {
    close();
    say('');
    morph(refresh);
  };
  $('edit-save').onclick = () => void download();

  return { take, render, isOpen: () => pages.length > 0, step: () => (!pages.length ? 1 : saved ? 3 : 2) };
}
