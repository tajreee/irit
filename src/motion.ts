const calm = matchMedia('(prefers-reduced-motion: reduce)');
const EASE = 'cubic-bezier(0.22, 1, 0.36, 1)';

/** Morphs between two screens, such as the big drop area turning into the slim bar. */
export function morph(update: () => void) {
  if (calm.matches || !document.startViewTransition) return update();
  document.startViewTransition(update);
}

/** Scrolls something into view, but only if it isn't already. */
export function reveal(element: HTMLElement) {
  element.scrollIntoView({ block: 'nearest', behavior: calm.matches ? 'auto' : 'smooth' });
}

export function enter(element: HTMLElement, index: number) {
  if (calm.matches) return;
  element.animate(
    { opacity: [0, 1], transform: ['translateY(10px)', 'none'] },
    { duration: 320, delay: Math.min(index, 6) * 45, easing: EASE, fill: 'backwards' },
  );
}

/** Fades a row out, then lets the rows below glide up into the gap. */
export async function leave(element: HTMLElement, removed: () => void) {
  if (calm.matches) {
    element.remove();
    return removed();
  }
  element.inert = true;
  await element.animate({ opacity: [1, 0], transform: ['none', 'translateX(16px)'] }, { duration: 160, easing: EASE }).finished;
  const others = [...(element.parentElement?.children ?? [])].filter((row) => row !== element);
  glide(others, () => {
    element.remove();
    removed();
  });
}

/** Lets rows slide from their old place to their new one. */
export function glide(rows: Element[], update: () => void) {
  const before = rows.map((row) => row.getBoundingClientRect());
  update();
  if (calm.matches) return;
  rows.forEach((row, i) => {
    const now = row.getBoundingClientRect();
    const [x, y] = [before[i].left - now.left, before[i].top - now.top];
    if ((x || y) && row.isConnected) row.animate({ transform: [`translate(${x}px, ${y}px)`, 'none'] }, { duration: 260, easing: EASE });
  });
}

/** Counts from one number to another while the bar shrinks. */
export function count(element: HTMLElement, from: number, to: number, format: (value: number) => string) {
  if (calm.matches || from === to) {
    element.textContent = format(to);
    return;
  }
  const start = performance.now();
  const frame = (now: number) => {
    const t = Math.min(1, Math.max(0, now - start) / 700);
    element.textContent = format(from + (to - from) * (1 - (1 - t) ** 4));
    if (t < 1 && element.isConnected) requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

/** Starts the bar full, then squeezes it to its share of the original size. */
export function squeeze(bar: HTMLElement, share: number) {
  bar.style.transition = 'none';
  bar.style.setProperty('--share', '1');
  bar.getBoundingClientRect();
  bar.style.transition = '';
  bar.style.setProperty('--share', String(share));
}
