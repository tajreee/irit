import { Failure, type Output, type Reply, type Request } from './compress/types';

const reply = (message: Reply) => self.postMessage(message);
const progress = (fraction: number) => reply({ type: 'progress', fraction });

self.onmessage = async ({ data }: MessageEvent<Request>) => {
  try {
    reply({ type: 'done', output: await run(data) });
  } catch (error) {
    if (!(error instanceof Failure)) console.error(error);
    const code = error instanceof Failure ? error.code : outOfMemory(error) ? 'too-large' : 'broken';
    reply({ type: 'failed', code });
  }
};

// Each engine loads only when it is needed. The PDF one is about 10 MB.
async function run(request: Request): Promise<Output> {
  if (request.type === 'zip') {
    const { makeZip } = await import('./compress/zip');
    return makeZip(request.entries, request.level, progress);
  }
  const { file, settings } = request;
  const isPdf = (await file.slice(0, 1024).text()).includes('%PDF-') || /\.pdf$/i.test(file.name);
  const output = isPdf
    ? await (await import('./compress/pdf')).compressPdf(file, settings, progress)
    : await (await import('./compress/image')).compressImage(file, settings, progress);
  // Never hand back something bigger than what came in.
  if (output.blob !== file && output.blob.size >= file.size) {
    return { blob: file, extension: '', meta: output.meta };
  }
  return output;
}

const outOfMemory = (error: unknown) =>
  error instanceof RangeError || error instanceof WebAssembly.RuntimeError || /memory|malloc/i.test(String(error));
