/** One page in the editor. Pages keep their identity, so they can be tracked while others move around them. */
export interface EditPage {
  key: number;
  /** Which opened file it comes from, and its place in that file. */
  source: number;
  index: number;
  width: number;
  height: number;
  added: boolean;
}

/** Cuts are stored as the page they follow. */
export type Cuts = ReadonlySet<number>;

export function toParts(pages: readonly EditPage[], cuts: Cuts): EditPage[][] {
  const parts: EditPage[][] = [[]];
  pages.forEach((page, i) => {
    parts.at(-1)!.push(page);
    if (cuts.has(page.key) && i < pages.length - 1) parts.push([]);
  });
  return parts;
}

/** Removing a page keeps the cut that followed it, unless its whole part disappears. */
export function removePage(pages: readonly EditPage[], cuts: Cuts, key: number): { pages: EditPage[]; cuts: Cuts } {
  const at = pages.findIndex((page) => page.key === key);
  const next = new Set(cuts);
  if (next.delete(key) && at > 0) next.add(pages[at - 1].key);
  return { pages: pages.filter((page) => page.key !== key), cuts: next };
}

export const cutEvery = (pages: readonly EditPage[], n: number): Cuts =>
  new Set(pages.filter((_, i) => (i + 1) % n === 0 && i < pages.length - 1).map((page) => page.key));

export function partNames(file: string, count: number): string[] {
  const base = file.replace(/\.pdf$/i, '');
  if (count === 1) return [`${base}-edited.pdf`];
  const digits = String(count).length;
  return Array.from({ length: count }, (_, i) => `${base}-part-${String(i + 1).padStart(digits, '0')}.pdf`);
}
