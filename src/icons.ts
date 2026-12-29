import check from '@phosphor-icons/core/bold/check-bold.svg?raw';
import folder from '@phosphor-icons/core/regular/folder-open.svg?raw';
import image from '@phosphor-icons/core/regular/image.svg?raw';
import lock from '@phosphor-icons/core/regular/lock-simple.svg?raw';
import pdf from '@phosphor-icons/core/regular/file-pdf.svg?raw';
import text from '@phosphor-icons/core/regular/file-text.svg?raw';
import x from '@phosphor-icons/core/regular/x.svg?raw';

const icons = { check, folder, image, lock, pdf, text, x };
export type Icon = keyof typeof icons;

export function setIcon(element: Element, name: Icon) {
  element.innerHTML = icons[name];
  element.firstElementChild!.setAttribute('aria-hidden', 'true');
}
