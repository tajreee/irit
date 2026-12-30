import * as mupdf from 'mupdf';
import { baseName } from '../names';
import { encodeImage, mime, notices, readImage, whiten } from './convert';
import { addPicture } from './pages';
import { describePages, open, toImageData } from './pdf';
import { pageFor } from './paper';
import type { Converted, ImageKind, Progress } from './types';

/** About 6300 x 6300. Larger pages, such as building plans, would fill a phone's memory. */
const MOST_PIXELS = 40_000_000;

export async function pdfToImages(file: File, to: ImageKind, dpi: number, progress: Progress): Promise<Converted> {
  const doc = open(new Uint8Array(await file.arrayBuffer()));
  try {
    const files: File[] = [];
    const count = doc.countPages();
    let reduced = false;
    for (let i = 0; i < count; i++) {
      const page = doc.loadPage(i);
      const [left, top, right, bottom] = page.getBounds();
      const most = Math.sqrt(MOST_PIXELS / ((right - left) * (bottom - top)));
      const scale = Math.min(dpi / 72, most);
      reduced ||= scale === most;
      const pixmap = page.toPixmap([scale, 0, 0, scale, 0, 0], mupdf.ColorSpace.DeviceRGB, false, true);
      const image = toImageData(pixmap)!;
      pixmap.destroy();
      page.destroy();
      const name = `${baseName(file.name)}${count > 1 ? `-${i + 1}` : ''}.${to}`;
      files.push(new File([await encodeImage(image, to)], name, { type: mime(to) }));
      progress((i + 1) / count);
    }
    return { files, meta: describePages(count), notice: reduced ? 'very large pages are less sharp' : undefined };
  } finally {
    doc.destroy();
  }
}

/** Before each image, the progress says how many are finished, so a failure can be traced to its file. */
export async function imagesToPdf(files: File[], a4: boolean, progress: Progress): Promise<Converted> {
  const doc = new mupdf.PDFDocument();
  try {
    let whitened = false;
    let animated = false;
    for (const [i, file] of files.entries()) {
      progress(i / files.length);
      const read = await readImage(file);
      whitened = whiten(read.image) || whitened;
      animated ||= read.animated;
      // Screenshots and drawings stay exact. Photos would become huge that way.
      const picture = await encodeImage(read.image, /\.png$/i.test(file.name) ? 'png' : 'jpg');
      addPicture(doc, await new Blob([picture]).arrayBuffer(), pageFor(read.image, a4));
    }
    const saved = doc.saveToBuffer('compress');
    const name = files.length === 1 ? `${baseName(files[0].name)}.pdf` : 'Images.pdf';
    const made = new File([saved.asUint8Array() as BlobPart], name, { type: 'application/pdf' });
    saved.destroy();
    return { files: [made], notice: notices(whitened, animated) };
  } finally {
    doc.destroy();
  }
}
