import type { PageSize } from './types';

const SHORT = 595.28;
const LONG = 841.89;

/** An A4 page turned the way the image is, or a page in the image's own shape with A4's long side. */
export function pageFor({ width, height }: PageSize, a4: boolean): PageSize {
  if (a4) return width > height ? { width: LONG, height: SHORT } : { width: SHORT, height: LONG };
  const scale = LONG / Math.max(width, height);
  return { width: width * scale, height: height * scale };
}
