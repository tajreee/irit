import type { ZipEntry } from './compress/types';

export interface Pick {
  name: string;
  isFolder: boolean;
  entries: ZipEntry[];
}

/** Reads dropped files and folders. The entries must be taken before the first await, or the browser drops them. */
export async function readDrop(data: DataTransfer): Promise<Pick[]> {
  const roots = [...data.items].filter((item) => item.kind === 'file').map((item) => item.webkitGetAsEntry());
  const loose = [...data.files];
  if (roots.some((root) => !root)) return loose.map(single);
  const picks: Pick[] = [];
  for (const root of roots as FileSystemEntry[]) {
    picks.push({ name: root.name, isFolder: root.isDirectory, entries: await walk(root) });
  }
  return picks;
}

export const single = (file: File): Pick => ({ name: file.name, isFolder: false, entries: [{ path: file.name, file }] });

/** The folder picker returns a flat list, so files are grouped by their top folder. */
export function readFolder(files: File[]): Pick[] {
  const folders = new Map<string, ZipEntry[]>();
  for (const file of files) {
    const path = file.webkitRelativePath || file.name;
    const name = path.split('/')[0];
    folders.set(name, [...(folders.get(name) ?? []), { path, file }]);
  }
  return [...folders].map(([name, entries]) => ({ name, isFolder: true, entries }));
}

async function walk(entry: FileSystemEntry): Promise<ZipEntry[]> {
  if (entry.isFile) {
    const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
    return [{ path: entry.fullPath.replace(/^\//, ''), file }];
  }
  const reader = (entry as FileSystemDirectoryEntry).createReader();
  const found: ZipEntry[] = [];
  for (;;) {
    // Browsers return at most 100 entries at a time.
    const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
    if (!batch.length) return found;
    for (const child of batch) found.push(...(await walk(child)));
  }
}
