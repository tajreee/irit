import { Zip, ZipDeflate, ZipPassThrough } from 'fflate';
import type { Output, Progress, ZipEntry, ZipLevel } from './types';

/** Already compressed inside, so squeezing them again only costs time. */
const PACKED = /\.(7z|aac|avif|docx|flac|gif|gz|heic|jpe?g|m4a|mkv|mov|mp3|mp4|ogg|pdf|png|pptx|rar|webm|webp|xlsx|zip)$/i;
const FLUSH_AT = 64 * 1024 * 1024;
const OLDEST = Date.UTC(1980, 0, 2);
const NEWEST = Date.UTC(2099, 11, 30);

// shortcut: fflate writes archives up to 4 GB, the page stops at 2 GB. Switch to a ZIP64 writer to go beyond.
export async function makeZip(entries: ZipEntry[], level: ZipLevel, progress: Progress): Promise<Output> {
  const total = entries.reduce((sum, { file }) => sum + file.size, 0) || 1;
  let read = 0;
  let parts: BlobPart[] = [];
  let waiting = 0;
  let failure: Error | null = null;

  const zip = new Zip((error, chunk) => {
    if (error) failure = error;
    parts.push(chunk as BlobPart);
    waiting += chunk.length;
    // A Blob can live on disk, loose chunks stay in memory.
    if (waiting > FLUSH_AT) {
      parts = [new Blob(parts)];
      waiting = 0;
    }
  });

  for (const { path, file } of entries) {
    const entry = level === 0 || PACKED.test(path) ? new ZipPassThrough(path) : new ZipDeflate(path, { level });
    entry.mtime = Math.min(NEWEST, Math.max(OLDEST, file.lastModified));
    zip.add(entry);
    const reader = file.stream().getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      read += value.length;
      entry.push(value);
      progress(read / total);
    }
    entry.push(new Uint8Array(0), true);
    if (failure) throw failure;
  }
  zip.end();
  return { blob: new Blob(parts, { type: 'application/zip' }), extension: 'zip' };
}
