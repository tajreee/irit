import { Failure } from './types';

/** The photo type iPhones use. Most browsers can't open it themselves. */
export const isHeic = (bytes: Uint8Array) => /^ftyp(hei[cxms]|hev[cx]|mif1|msf1)$/.test(String.fromCharCode(...bytes.subarray(4, 12)));

let heic: Promise<InstanceType<ReturnType<typeof import('libheif-js/libheif-wasm/libheif-bundle.mjs').default>['HeifDecoder']>> | undefined;

export async function readHeic(file: File): Promise<ImageData> {
  heic ??= import('libheif-js/libheif-wasm/libheif-bundle.mjs').then(({ default: create }) => new (create().HeifDecoder)());
  const decoder = await heic;
  const bytes = new Uint8Array(await file.arrayBuffer());
  const found = decoder.decode(bytes);
  const main = found.find((image) => image.is_primary()) ?? found[0];
  if (!main) throw new Failure('broken');
  try {
    const image = new ImageData(main.get_width(), main.get_height());
    if (!(await new Promise((resolve) => main.display(image, resolve)))) throw new Failure('broken');
    if (isWideColour(bytes)) toScreenColours(image);
    return image;
  } finally {
    found.forEach((image) => image.free());
  }
}

/** iPhones save in Display P3. The file says so in its colour profile's name (two bytes a letter), or with the number 12. */
function isWideColour(bytes: Uint8Array): boolean {
  const start = String.fromCharCode(...bytes.subarray(0, 1 << 15));
  return start.includes([...'Display P3'].join('\0')) || start.includes('colrnclx\0\x0c');
}

/** Without this, photos with wide colours come out dull. Done in strips, because phones limit the size of a canvas. */
function toScreenColours(image: ImageData) {
  const { width, height, data } = image;
  const rows = 512;
  const context = new OffscreenCanvas(width, Math.min(rows, height)).getContext('2d', { willReadFrequently: true });
  if (!context) throw new Failure('too-large');
  for (let y = 0; y < height; y += rows) {
    const strip = data.slice(y * width * 4, (y + rows) * width * 4);
    context.putImageData(new ImageData(strip, width, strip.length / width / 4, { colorSpace: 'display-p3' }), 0, 0);
    data.set(context.getImageData(0, 0, width, strip.length / width / 4).data, y * width * 4);
  }
}
