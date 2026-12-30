import * as mupdf from 'mupdf';
import { baseName } from '../names';
import { encodeImage, mime } from './convert';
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

/** Puts prepared pictures on a page each, in the order given. */
export async function bindPdf(pictures: File[], name: string, a4: boolean): Promise<Converted> {
  const doc = new mupdf.PDFDocument();
  try {
    for (const picture of pictures) addPicture(doc, await picture.arrayBuffer(), (size) => pageFor(size, a4));
    const saved = doc.saveToBuffer('compress');
    const made = new File([saved.asUint8Array() as BlobPart], name, { type: 'application/pdf' });
    saved.destroy();
    return { files: [made] };
  } finally {
    doc.destroy();
  }
}
