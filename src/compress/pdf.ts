import encodeJpeg from '@jsquash/jpeg/encode.js';
import * as mupdf from 'mupdf';
import { fit } from './steps';
import { Failure, type Output, type Progress, type Settings } from './types';

/** [JPEG quality, dots per inch] */
const STEPS = [[85, 220], [80, 200], [72, 150], [65, 130], [55, 110], [48, 96], [42, 84], [38, 72], [32, 60], [28, 50]] as const;
const SAVE = 'garbage=deduplicate,compress,compress-fonts,objstms';
const GRAYSCALE = 1;

mupdf.setLog(null);

export async function compressPdf(file: File, { strength, limit }: Settings, progress: Progress): Promise<Output> {
  const source = new Uint8Array(await file.arrayBuffer());
  let pages = 0;
  let signed = false;
  let runs = 0;

  const blob = await fit(strength, limit, async (step) => {
    const doc = open(source);
    try {
      pages = doc.countPages();
      signed = isSigned(doc);
      const from = runs === 0 ? 0 : 0.6 + 0.08 * (runs - 1);
      const share = runs === 0 ? 0.6 : 0.08;
      runs++;
      await shrinkImages(doc, step, (fraction) => progress(from + fraction * share));
      const saved = doc.saveToBuffer(SAVE);
      const result = new Blob([saved.asUint8Array() as BlobPart], { type: 'application/pdf' });
      saved.destroy();
      return result;
    } finally {
      doc.destroy();
    }
  });
  return {
    blob,
    extension: 'pdf',
    meta: describePages(pages),
    notice: signed ? 'Its digital signature is no longer valid' : undefined,
  };
}

export const describePages = (pages: number) => `PDF, ${pages} ${pages === 1 ? 'page' : 'pages'}`;

/** Draws the first page at the given height. */
export async function previewPdf(file: File, height: number): Promise<{ picture: ImageBitmap; meta: string; pages: number }> {
  const doc = open(new Uint8Array(await file.arrayBuffer()));
  try {
    const page = doc.loadPage(0);
    const [, top, , bottom] = page.getBounds();
    const scale = height / (bottom - top);
    const pixmap = page.toPixmap([scale, 0, 0, scale, 0, 0], mupdf.ColorSpace.DeviceRGB, false, true);
    const picture = await createImageBitmap(toImageData(pixmap)!);
    pixmap.destroy();
    page.destroy();
    return { picture, meta: describePages(doc.countPages()), pages: doc.countPages() };
  } finally {
    doc.destroy();
  }
}

export function open(source: Uint8Array): mupdf.PDFDocument {
  let doc: mupdf.PDFDocument | null;
  try {
    doc = mupdf.Document.openDocument(source, 'application/pdf').asPDF();
  } catch {
    throw new Failure('broken');
  }
  if (!doc) throw new Failure('broken');
  if (doc.needsPassword()) {
    doc.destroy();
    throw new Failure('locked');
  }
  if (doc.countPages() === 0) throw new Failure('broken');
  return doc;
}

export function isSigned(doc: mupdf.PDFDocument): boolean {
  const flags = doc.getTrailer().get('Root', 'AcroForm', 'SigFlags');
  return flags.isNumber() && (flags.asNumber() & 1) === 1;
}

async function shrinkImages(doc: mupdf.PDFDocument, step: number, progress: Progress) {
  const [quality, dpi] = STEPS[step];
  const longestSide = (longestPageSide(doc) / 72) * dpi;
  const images = findImages(doc);
  for (const [index, number] of images.entries()) {
    const image = doc.newIndirect(number);
    try {
      await shrinkImage(doc, image, quality, longestSide);
    } catch (error) {
      // One unreadable image must not stop the file. It simply stays as it was.
      if (error instanceof WebAssembly.RuntimeError) throw error;
    }
    progress((index + 1) / images.length);
  }
}

function longestPageSide(doc: mupdf.PDFDocument): number {
  let longest = 0;
  for (let i = 0; i < doc.countPages(); i++) {
    const page = doc.loadPage(i);
    const [left, top, right, bottom] = page.getBounds();
    longest = Math.max(longest, right - left, bottom - top);
    page.destroy();
  }
  return longest;
}

/** Plain photos only. Masks, two-colour scans and images with special colour rules stay untouched. */
function findImages(doc: mupdf.PDFDocument): number[] {
  const images: number[] = [];
  const masks = new Set<number>();
  for (let number = 1; number < doc.countObjects(); number++) {
    const object = doc.newIndirect(number);
    if (!object.isStream() || object.get('Subtype').toString() !== '/Image') continue;
    for (const key of ['SMask', 'Mask']) {
      const mask = object.get(key);
      if (!mask.isIndirect()) continue;
      masks.add(mask.asIndirect());
      if (!mask.get('Matte').isNull()) masks.add(number);
    }
    const special = !object.get('Decode').isNull() || object.get('Mask').isArray() || object.get('ImageMask').toString() === 'true';
    if (!special) images.push(number);
  }
  return images.filter((number) => !masks.has(number));
}

async function shrinkImage(doc: mupdf.PDFDocument, object: mupdf.PDFObject, quality: number, longestSide: number) {
  const raw = object.readRawStream();
  const before = raw.getLength();
  raw.destroy();
  if (before < 8_000) return;

  const image = doc.loadImage(object);
  const space = image.getColorSpace();
  const gray = space?.isGray() ?? false;
  if (!space || !(gray || space.isRGB()) || space.isIndexed() || image.getBitsPerComponent() !== 8) {
    image.destroy();
    return;
  }
  const pixmap = image.toPixmap();
  image.destroy();
  const pixels = toImageData(pixmap);
  pixmap.destroy();
  if (!pixels) return;

  const scale = Math.min(1, longestSide / Math.max(pixels.width, pixels.height));
  const resized = scale < 1 ? resize(pixels, scale) : pixels;
  const jpeg = await encodeJpeg(resized, { quality, ...(gray && { color_space: GRAYSCALE }) });
  if (jpeg.byteLength >= before) return;

  object.writeRawStream(jpeg);
  object.put('Filter', doc.newName('DCTDecode'));
  object.delete('DecodeParms');
  object.put('Width', resized.width);
  object.put('Height', resized.height);
  object.put('BitsPerComponent', 8);
  if (object.get('ColorSpace').isNull()) object.put('ColorSpace', doc.newName(gray ? 'DeviceGray' : 'DeviceRGB'));
}

export function toImageData(pixmap: mupdf.Pixmap): ImageData | null {
  const width = pixmap.getWidth();
  const height = pixmap.getHeight();
  const stride = pixmap.getStride();
  const size = pixmap.getNumberOfComponents();
  const colours = size - pixmap.getAlpha();
  if (colours !== 1 && colours !== 3) return null;
  const source = pixmap.getPixels();
  const target = new Uint8ClampedArray(width * height * 4);
  for (let y = 0, out = 0; y < height; y++) {
    for (let x = 0, at = y * stride; x < width; x++, at += size, out += 4) {
      target[out] = source[at];
      target[out + 1] = source[colours === 3 ? at + 1 : at];
      target[out + 2] = source[colours === 3 ? at + 2 : at];
      target[out + 3] = 255;
    }
  }
  return new ImageData(target, width, height);
}

function resize(pixels: ImageData, scale: number): ImageData {
  const width = Math.max(1, Math.round(pixels.width * scale));
  const height = Math.max(1, Math.round(pixels.height * scale));
  const full = new OffscreenCanvas(pixels.width, pixels.height);
  full.getContext('2d')!.putImageData(pixels, 0, 0);
  const context = new OffscreenCanvas(width, height).getContext('2d')!;
  context.imageSmoothingQuality = 'high';
  context.drawImage(full, 0, 0, width, height);
  return context.getImageData(0, 0, width, height);
}
