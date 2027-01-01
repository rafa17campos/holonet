// Phones: which layout applies, and full-screen pages kept in the browser's
// history, so the phone's own back button or gesture closes them.

const POCKET = window.matchMedia("(max-width: 820px), (max-height: 500px) and (pointer: coarse)");

/** Phones and other small screens get their own view instead of the map with a panel. */
export const isPocket = () => POCKET.matches;
export const onPocketChange = (fn: () => void) => POCKET.addEventListener("change", fn);

/**
 * A page is a pick key ("h:solo", "s:…"), a list of the panel ("list:lan") or
 * of the console ("view:cves", see viewPage in consoleviews.ts), or
 * a dialog ("settings", "search", "legend", "digest"); null is the tab below.
 */
export type Page = string | null;
export type Move = "open" | "back" | "replace";

export class Nav {
  page: Page = null;
  private depth = 0;
  private onMove: (page: Page, how: Move) => void = () => {};

  constructor() {
    history.replaceState({ page: null, depth: 0 }, "");
    window.addEventListener("popstate", (e) => {
      const s = e.state as { page?: Page; depth?: number } | null;
      this.page = s?.page ?? null;
      this.depth = s?.depth ?? 0;
      this.onMove(this.page, "back");
    });
  }

  listen(fn: (page: Page, how: Move) => void): void {
    this.onMove = fn;
  }

  open(page: string): void {
    if (page === this.page) return;
    this.page = page;
    history.pushState({ page, depth: ++this.depth }, "");
    this.onMove(page, "open");
  }

  /** Swap the open page for another one at the same depth. */
  replace(page: string): void {
    if (!this.depth) return this.open(page);
    this.page = page;
    history.replaceState({ page, depth: this.depth }, "");
    this.onMove(page, "replace");
  }

  back(): void {
    if (this.depth) history.back();
  }

  /** Close every page. */
  home(): void {
    if (this.depth) history.go(-this.depth);
  }
}
