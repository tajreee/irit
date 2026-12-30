import * as mupdf from 'mupdf';
import { describePages, isSigned, open, toImageData } from './pdf';
import { Failure, type Output, type PageRef, type PageSize } from './types';
import { makeZip } from './zip';

/** Files opened in the editor. The first one is the PDF being edited. */
const sources = new Map<number, mupdf.PDFDocument>();
let original: Uint8Array;

// Nothing inside is squeezed again, so pages keep their full quality.
const SAVE = 'garbage=compact,compress,objstms';

export async function openPdf(id: number, file: File): Promise<{ sizes: PageSize[]; signed: boolean }> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const doc = open(bytes);
  sources.set(id, doc);
  if (id === 0) original = bytes;
  // Only what is printed on a page can move to another PDF, so comments and filled-in forms become part of the page.
  else doc.bake(true, true);
  const sizes = Array.from({ length: doc.countPages() }, (_, i) => {
    const page = doc.loadPage(i);
    const [left, top, right, bottom] = page.getBounds();
    page.destroy();
    return { width: right - left, height: bottom - top };
  });
  return { sizes, signed: isSigned(doc) };
}

/** Makes a one-page PDF: empty, or with a picture fitted in the middle. */
export async function newPage(id: number, { width, height }: PageSize, file?: File) {
  const doc = new mupdf.PDFDocument();
  if (file) {
    // Drawn once, so it is upright and carries no camera data such as location.
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => {
      throw new Failure('broken');
    });
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext('2d');
    if (!context) throw new Failure('too-large');
    context.drawImage(bitmap, 0, 0);
    bitmap.close();
    const picture = await canvas.convertToBlob(file.type === 'image/jpeg' ? { type: 'image/jpeg', quality: 0.92 } : { type: 'image/png' });
    addPicture(doc, await picture.arrayBuffer(), () => ({ width, height }));
  } else doc.insertPage(-1, doc.addPage([0, 0, width, height], 0, {}, ''));
  sources.set(id, doc);
}

/** Adds a page with the picture fitted in the middle, never cropped. */
export function addPicture(doc: mupdf.PDFDocument, picture: ArrayBuffer, pageFor: (picture: PageSize) => PageSize) {
  const image = new mupdf.Image(picture);
  const size = { width: image.getWidth(), height: image.getHeight() };
  const { width, height } = pageFor(size);
  const scale = Math.min(width / size.width, height / size.height);
  const [w, h] = [size.width * scale, size.height * scale];
  const content = `q ${w} 0 0 ${h} ${(width - w) / 2} ${(height - h) / 2} cm /Picture Do Q`;
  doc.insertPage(-1, doc.addPage([0, 0, width, height], 0, { XObject: { Picture: doc.addImage(image) } }, content));
  image.destroy();
}

export async function drawPage({ source, index }: PageRef, height: number): Promise<ImageBitmap> {
  const page = sources.get(source)!.loadPage(index);
  const [, top, , bottom] = page.getBounds();
  const scale = height / (bottom - top);
  const pixmap = page.toPixmap([scale, 0, 0, scale, 0, 0], mupdf.ColorSpace.DeviceRGB, false, true);
  const pixels = toImageData(pixmap)!;
  pixmap.destroy();
  page.destroy();
  return createImageBitmap(pixels);
}

/** Saves each part as its own PDF, and several parts together in a ZIP. */
export async function savePages(parts: PageRef[][], names: string[], progress: (done: number) => void): Promise<Output> {
  const files: File[] = [];
  for (const [i, part] of parts.entries()) {
    files.push(new File([savePart(part)], names[i], { type: 'application/pdf' }));
    progress(i + 1);
    // Lets the progress message through before the next part.
    await new Promise((resolve) => setTimeout(resolve));
  }
  if (files.length === 1) return { blob: files[0], extension: 'pdf', meta: describePages(parts[0].length) };
  return makeZip(files.map((file) => ({ path: file.name, file })), 0, () => {});
}

/** Starts from the original each time, so bookmarks and links that still have their page stay in place. */
function savePart(part: PageRef[]): BlobPart {
  const doc = open(original);
  // Pages from the same file share their fonts and pictures instead of each bringing a copy.
  const maps = new Map<number, mupdf.PDFGraftMap>();
  try {
    const order = part.map(({ source, index }) => {
      if (source === 0) return index;
      if (!maps.has(source)) maps.set(source, doc.newGraftMap());
      maps.get(source)!.graftPage(-1, sources.get(source)!, index);
      return doc.countPages() - 1;
    });
    doc.rearrangePages(order);
    const saved = doc.saveToBuffer(SAVE);
    const bytes = saved.asUint8Array().slice();
    saved.destroy();
    return bytes;
  } finally {
    doc.destroy();
  }
}
