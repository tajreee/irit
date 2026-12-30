/** Same units as Windows Explorer, so the numbers match what people see in their folders. */
export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1000 * 1024) return `${Math.round(bytes / 1024)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

export const baseName = (name: string) => name.replace(/(?<=.)\.[^.]*$/, '');

/** "scan.pdf" becomes "scan-small.pdf", so the original is never overwritten by accident. */
export function smallName(name: string, extension: string): string {
  const dot = name.lastIndexOf('.');
  const original = dot > 0 ? name.slice(dot + 1) : '';
  const same = original.toLowerCase() === extension || (extension === 'jpg' && /^jpe?g$/i.test(original));
  return `${baseName(name)}-small.${same ? original : extension}`;
}

/** Gives repeated paths a number: "a.txt", "a (2).txt". Compared without case, as Windows does. */
export function uniquePaths(paths: string[]): string[] {
  const used = new Set<string>();
  return paths.map((path) => {
    const dot = path.lastIndexOf('.');
    const split = dot > path.lastIndexOf('/') + 1 ? dot : path.length;
    let candidate = path;
    for (let n = 2; used.has(candidate.toLowerCase()); n++) candidate = `${path.slice(0, split)} (${n})${path.slice(split)}`;
    used.add(candidate.toLowerCase());
    return candidate;
  });
}

export function zipName(input: string): string {
  const base = input.replace(/\.zip$/i, '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').trim();
  return `${base || 'Files'}.zip`;
}
