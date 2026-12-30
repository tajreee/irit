import check from '@phosphor-icons/core/bold/check-bold.svg?raw';
import down from '@phosphor-icons/core/regular/arrow-down.svg?raw';
import folder from '@phosphor-icons/core/regular/folder-open.svg?raw';
import image from '@phosphor-icons/core/regular/image.svg?raw';
import info from '@phosphor-icons/core/regular/info.svg?raw';
import left from '@phosphor-icons/core/regular/caret-left.svg?raw';
import lock from '@phosphor-icons/core/regular/lock-simple.svg?raw';
import next from '@phosphor-icons/core/regular/arrow-right.svg?raw';
import pdf from '@phosphor-icons/core/regular/file-pdf.svg?raw';
import plus from '@phosphor-icons/core/regular/plus.svg?raw';
import right from '@phosphor-icons/core/regular/caret-right.svg?raw';
import scissors from '@phosphor-icons/core/regular/scissors.svg?raw';
import text from '@phosphor-icons/core/regular/file-text.svg?raw';
import trash from '@phosphor-icons/core/regular/trash.svg?raw';
import up from '@phosphor-icons/core/regular/arrow-up.svg?raw';
import x from '@phosphor-icons/core/regular/x.svg?raw';

const icons = { check, down, folder, image, info, left, lock, next, pdf, plus, right, scissors, text, trash, up, x };
export type Icon = keyof typeof icons;

export function setIcon(element: Element, name: Icon) {
  element.innerHTML = icons[name];
  element.firstElementChild!.setAttribute('aria-hidden', 'true');
}
