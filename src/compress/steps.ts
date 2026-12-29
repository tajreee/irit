export type Strength = 'best' | 'balanced' | 'smallest';

/** Ten steps from sharpest to smallest. Each strength starts at one step and may go down to another to meet a size limit. */
const RANGE: Record<Strength, [start: number, floor: number]> = {
  best: [0, 3],
  balanced: [2, 6],
  smallest: [4, 9],
};

/** Runs the strength's normal step, then searches for the sharpest step that fits under the limit. Falls back to the smallest result. */
export async function fit<T extends { size: number }>(
  strength: Strength,
  limit: number | null,
  run: (step: number) => Promise<T>,
): Promise<T> {
  const [start, floor] = RANGE[strength];
  let smallest = await run(start);
  if (limit === null || smallest.size <= limit) return smallest;

  let fits: T | undefined;
  let low = start + 1;
  let high = floor;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const result = await run(middle);
    if (result.size <= limit) {
      fits = result;
      high = middle - 1;
    } else {
      if (result.size < smallest.size) smallest = result;
      low = middle + 1;
    }
  }
  return fits ?? smallest;
}
