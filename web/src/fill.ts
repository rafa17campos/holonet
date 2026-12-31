// Redrawing a part of the page without the person noticing.

const drawn = new WeakMap<HTMLElement, string>();

/** What tells a button or row from the others: it is the same one after a redraw. */
const markOf = (el: HTMLElement) => JSON.stringify([el.tagName, { ...el.dataset }, el.getAttribute("href"), el.classList[0] ?? ""]);

/** Puts `html` in `el`, not at all when it is what is there already. */
export function fill(el: HTMLElement, html: string): void {
  if (drawn.get(el) === html) return;
  drawn.set(el, html);
  swap(el, html);
}

/** Puts `html` in `el`, giving the keyboard focus back to the same button or row when it was in there. */
export function swap(el: HTMLElement, html: string): void {
  const focused = document.activeElement;
  const mark = focused instanceof HTMLElement && focused !== el && el.contains(focused) ? markOf(focused) : null;
  const twins = () => [...el.querySelectorAll<HTMLElement>(focused!.tagName)].filter((x) => markOf(x) === mark);
  const at = mark === null ? -1 : twins().indexOf(focused as HTMLElement);
  el.innerHTML = html;
  if (mark === null) return;
  const same = twins();
  (same[at] ?? same[0])?.focus({ preventScroll: true });
}
