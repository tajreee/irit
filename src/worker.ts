import { isHeic, readHeic } from './compress/heic';
import { baseName } from './names';
import { Failure, type Converted, type EditReply, type EditRequest, type Output, type Reply, type Request } from './compress/types';

const reply = (message: Reply) => self.postMessage(message);
/** Twice the size on screen, so previews stay crisp on sharp displays. */
const PREVIEW = 96;
const progress = (fraction: number) => reply({ type: 'progress', fraction });

self.onmessage = async ({ data }: MessageEvent<Request>) => {
  if ('ticket' in data) return edit(data);
  try {
    if (data.type === 'preview') return await preview(data.file);
    reply({ type: 'done', output: data.type === 'compress' || data.type === 'zip' ? await run(data) : await convert(data) });
  } catch (error) {
    reply({ type: 'failed', code: codeOf(error) });
  }
};

// Each engine loads only when it is needed. The PDF one is about 10 MB.
async function run(request: Extract<Request, { type: 'compress' | 'zip' }>): Promise<Output> {
  if (request.type === 'zip') {
    const { makeZip } = await import('./compress/zip');
    return makeZip(request.entries, request.level, progress);
  }
  const { file, settings } = request;
  const output = (await isPdf(file))
    ? await (await import('./compress/pdf')).compressPdf(file, settings, progress)
    : await (await import('./compress/image')).compressImage(file, settings, progress);
  // Never hand back something bigger than what came in.
  if (output.blob !== file && output.blob.size >= file.size) {
    return { blob: file, extension: '', meta: output.meta };
  }
  return output;
}

async function convert(request: Extract<Request, { type: 'convert' | 'prepare' | 'bind' }>): Promise<Converted> {
  if (request.type === 'bind') return (await import('./compress/convert-pdf')).bindPdf(request.pictures, request.name, request.a4);
  const { convertImage, preparePicture } = await import('./compress/convert');
  if (request.type === 'prepare') return preparePicture(request.file);
  const { file, settings } = request;
  if (settings.to === 'pdf') {
    const { files, notice } = await preparePicture(file);
    return { ...(await (await import('./compress/convert-pdf')).bindPdf(files, `${baseName(file.name)}.pdf`, settings.a4)), notice };
  }
  if (await isPdf(file)) return (await import('./compress/convert-pdf')).pdfToImages(file, settings.to, settings.dpi, progress);
  return convertImage(file, settings.to, progress);
}

const isHeicFile = async (file: File) => isHeic(new Uint8Array(await file.slice(0, 12).arrayBuffer()));
const isPdf = async (file: File) => (await file.slice(0, 1024).text()).includes('%PDF-') || /\.pdf$/i.test(file.name);

async function edit(request: EditRequest) {
  const { ticket } = request;
  const answer = (message: EditReply, transfer: Transferable[] = []) => self.postMessage(message, { transfer });
  try {
    const pages = await import('./compress/pages');
    if (request.type === 'open') answer({ ticket, value: await pages.openPdf(request.id, request.file) });
    else if (request.type === 'new-page') answer({ ticket, value: await pages.newPage(request.id, request.size, request.file) });
    else if (request.type === 'save') answer({ ticket, value: await pages.savePages(request.parts, request.names, (done) => answer({ ticket, done })) });
    else {
      const picture = await pages.drawPage(request.page, request.height);
      answer({ ticket, value: picture }, [picture]);
    }
  } catch (error) {
    answer({ ticket, code: codeOf(error) });
  }
}

async function preview(file: File) {
  const shown = (await isPdf(file))
    ? await (await import('./compress/pdf')).previewPdf(file, PREVIEW)
    : { picture: await createImageBitmap(await isHeicFile(file) ? await readHeic(file) : file, { resizeHeight: PREVIEW, resizeQuality: 'medium' }) };
  self.postMessage({ type: 'preview', ...shown } satisfies Reply, { transfer: [shown.picture] });
}

function codeOf(error: unknown) {
  if (error instanceof Failure) return error.code;
  console.error(error);
  return outOfMemory(error) ? 'too-large' : 'broken';
}

const outOfMemory = (error: unknown) =>
  error instanceof RangeError || error instanceof WebAssembly.RuntimeError || /memory|malloc/i.test(String(error));
