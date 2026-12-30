import encodeJpeg from '@jsquash/jpeg/encode.js';
import encodeWebp from '@jsquash/webp/encode.js';
import initOxipng, { optimise, optimise_raw } from '@jsquash/oxipng/codec/pkg/squoosh_oxipng.js';
import UPNG from 'upng-js';
import { fit } from './steps';
import { Failure, type Output, type Progress, type Settings } from './types';

type Extension = 'jpg' | 'png' | 'webp';

/** [quality, scale] and, for PNG, [colours (0 keeps all), scale]. */
const LOSSY = [[88, 1], [82, 1], [75, 1], [65, 1], [55, 1], [45, 1], [45, 0.75], [40, 0.6], [35, 0.45], [30, 0.3]] as const;
const PNG = [[0, 1], [0, 0.9], [256, 1], [128, 1], [64, 1], [64, 0.75], [48, 0.6], [32, 0.5], [32, 0.4], [16, 0.3]] as const;

export async function compressImage(file: File, { strength, limit, imageType }: Settings, progress: Progress): Promise<Output> {
  const head = new Uint8Array(await file.slice(0, 1 << 20).arrayBuffer());
  const original = sniff(head);
  if (!original) throw new Failure('broken');
  // Re-encoding would keep only the first frame.
  if (isAnimated(head, original)) return { blob: file, extension: '', notice: 'Animated, kept as it is' };

  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => {
    throw new Failure('broken');
  });
  const extension: Extension = imageType === 'same' ? original : imageType;
  const flatten = extension === 'jpg' && original !== 'jpg' && hasTransparency(pixels(bitmap, 1, false));
  progress(0.2);

  let runs = 0;
  const blob = await fit(strength, limit, async (step) => {
    const encoded = await encode(bitmap, extension, step, flatten);
    progress(Math.min(0.95, 0.2 + ++runs * 0.2));
    return new Blob([encoded], { type: extension === 'jpg' ? 'image/jpeg' : `image/${extension}` });
  });
  const meta = `${bitmap.width} x ${bitmap.height}`;
  bitmap.close();
  return { blob, extension, meta, notice: flatten ? 'White background added' : undefined };
}

async function encode(bitmap: ImageBitmap, extension: Extension, step: number, flatten: boolean): Promise<BlobPart> {
  if (extension === 'png') {
    const [colours, scale] = PNG[step];
    const image = pixels(bitmap, scale, false);
    await initOxipng();
    if (!colours) return optimise_raw(image.data, image.width, image.height, 2, false, true) as BlobPart;
    const reduced = UPNG.encode([image.data.buffer], image.width, image.height, colours);
    return optimise(new Uint8Array(reduced), 2, false, true) as BlobPart;
  }
  const [quality, scale] = LOSSY[step];
  const image = pixels(bitmap, scale, flatten);
  return extension === 'jpg' ? encodeJpeg(image, { quality }) : encodeWebp(image, { quality });
}

export function pixels(bitmap: ImageBitmap, scale: number, flatten: boolean): ImageData {
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const context = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true });
  if (!context) throw new Failure('too-large');
  if (flatten) {
    context.fillStyle = '#fff';
    context.fillRect(0, 0, width, height);
  }
  context.imageSmoothingQuality = 'high';
  context.drawImage(bitmap, 0, 0, width, height);
  try {
    return context.getImageData(0, 0, width, height);
  } catch {
    throw new Failure('too-large');
  }
}

export function hasTransparency({ data }: ImageData): boolean {
  for (let i = 3; i < data.length; i += 4) if (data[i] < 255) return true;
  return false;
}

const ascii = (bytes: Uint8Array, start: number, length: number) =>
  String.fromCharCode(...bytes.subarray(start, start + length));

/** Reads the real type from the first bytes, because file names can be wrong. */
export function sniff(bytes: Uint8Array): Extension | null {
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'jpg';
  if (ascii(bytes, 1, 3) === 'PNG') return 'png';
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') return 'webp';
  return null;
}

export function isAnimated(bytes: Uint8Array, type: Extension): boolean {
  if (type === 'webp') return ascii(bytes, 12, 4) === 'VP8X' && (bytes[20] & 2) !== 0;
  if (type !== 'png') return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // PNG chunks: length, name, data, checksum. An animation is declared before the image data.
  for (let at = 8; at + 8 <= bytes.length; at += view.getUint32(at) + 12) {
    const name = ascii(bytes, at + 4, 4);
    if (name === 'acTL') return true;
    if (name === 'IDAT') return false;
  }
  return false;
}
