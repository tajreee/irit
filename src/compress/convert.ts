import encodeJpeg from '@jsquash/jpeg/encode.js';
import encodeWebp from '@jsquash/webp/encode.js';
import initOxipng, { optimise_raw } from '@jsquash/oxipng/codec/pkg/squoosh_oxipng.js';
import { baseName } from '../names';
import { isHeic, readHeic } from './heic';
import { hasTransparency, isAnimated, pixels, sniff } from './image';
import { Failure, type Converted, type ImageKind, type Progress } from './types';

export async function convertImage(file: File, to: ImageKind, progress: Progress): Promise<Converted> {
  const { image, animated } = await readImage(file);
  progress(0.4);
  const whitened = to === 'jpg' && whiten(image);
  const made = new File([await encodeImage(image, to)], `${baseName(file.name)}.${to}`, { type: mime(to) });
  return { files: [made], notice: notices(whitened, animated) };
}

/** An image for a PDF page. Screenshots and drawings stay exact. Photos would become huge that way. */
export async function preparePicture(file: File): Promise<Converted> {
  const { image, animated } = await readImage(file);
  const whitened = whiten(image);
  const picture = await encodeImage(image, /\.png$/i.test(file.name) ? 'png' : 'jpg');
  return { files: [new File([picture], file.name)], notice: notices(whitened, animated) };
}

export const mime = (kind: ImageKind) => (kind === 'jpg' ? 'image/jpeg' : `image/${kind}`);

export const notices = (whitened: boolean, animated: boolean) =>
  [whitened && 'see-through parts are now white', animated && 'only the first picture of the animation is kept'].filter(Boolean).join(', ') || undefined;

/** Reads any supported image, upright and in normal screen colours. */
export async function readImage(file: File): Promise<{ image: ImageData; animated: boolean }> {
  const head = new Uint8Array(await file.slice(0, 1 << 20).arrayBuffer());
  if (isHeic(head)) return { image: await readHeic(file), animated: false };
  const kind = sniff(head);
  const bitmap = kind && (await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => null));
  if (!bitmap) throw new Failure('broken');
  const image = pixels(bitmap, 1, false);
  bitmap.close();
  return { image, animated: isAnimated(head, kind) };
}

/** Puts see-through parts on white, and says whether there were any. */
export function whiten(image: ImageData): boolean {
  if (!hasTransparency(image)) return false;
  const { data } = image;
  for (let i = 0; i < data.length; i += 4) {
    const alpha = data[i + 3] / 255;
    for (let c = i; c < i + 3; c++) data[c] = data[c] * alpha + 255 * (1 - alpha);
    data[i + 3] = 255;
  }
  return true;
}

/** iPhones leave a canvas above this size empty, without an error. */
const CANVAS_LIMIT = 16_000_000;

export async function encodeImage(image: ImageData, to: ImageKind): Promise<BlobPart> {
  // The browser's own encoder is many times faster. Safari has none for WebP.
  if (to !== 'webp' && image.width * image.height <= CANVAS_LIMIT) {
    const canvas = new OffscreenCanvas(image.width, image.height);
    canvas.getContext('2d')!.putImageData(image, 0, 0);
    return canvas.convertToBlob({ type: mime(to), quality: 0.92 });
  }
  if (to === 'jpg') return encodeJpeg(image, { quality: 92 });
  if (to === 'webp') return encodeWebp(image, { quality: 90 });
  await initOxipng();
  return optimise_raw(image.data, image.width, image.height, 1, false, true) as BlobPart;
}
