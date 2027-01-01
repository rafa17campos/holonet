// A page left open does not stay on an old version: every time the live stream
// opens (a deploy restarts the server) the page on offer is compared with this
// one, and loaded when that takes nothing away from whoever is looking.

/** Without a touch or a key for this long, nobody is in the middle of something. */
const IDLE_MS = 30_000;
/** The version last reloaded for: if it did not come, asking again would never end. */
const TRIED = "holonet.reloadedFor";

const ASSET = /assets\/[\w.-]+\.(?:js|css)/g;
/** Files a build is made of; their names change with what is in them. */
export const assetsOf = (html: string): string[] => [...new Set(html.match(ASSET))].sort();

const mine = () => assetsOf([...document.querySelectorAll("script[src], link[href]")].map((el) => el.getAttribute("src") ?? el.getAttribute("href")).join("\n"));

let lastTouch = -Infinity;
let timer: number | undefined;
for (const type of ["pointerdown", "keydown", "wheel", "touchmove"]) window.addEventListener(type, () => (lastTouch = Date.now()), { capture: true, passive: true });

/** A form or a dialog that is open, or words in the field that has the keyboard. */
function writing(): boolean {
  const seen = (el: Element) => el.checkVisibility();
  const forms = '[aria-modal="true"], textarea, .panel [data-path], .panel select[name]';
  const at = document.activeElement;
  return [...document.querySelectorAll(forms)].some(seen) || (at instanceof HTMLInputElement && at.value !== "" && seen(at));
}

const canReload = () => !writing() && (document.visibilityState === "hidden" || Date.now() - lastTouch > IDLE_MS);

/** Loads the newest version if this is not it, as soon as it can. `before` runs just before leaving. */
export async function checkVersion(before: () => void): Promise<void> {
  let next: string[];
  try {
    const res = await fetch("./", { cache: "no-cache", redirect: "manual" });
    if (!res.ok) return;
    next = assetsOf(await res.text());
  } catch {
    return; // the next time the stream opens
  }
  window.clearInterval(timer);
  const own = mine();
  const key = next.join();
  // no files: a page that is not ours (a login in front), or the development server
  if (!next.length || next.every((a) => own.includes(a)) || sessionStorage.getItem(TRIED) === key) return;
  const go = () => {
    if (!canReload()) return;
    window.clearInterval(timer);
    sessionStorage.setItem(TRIED, key);
    before();
    location.reload();
  };
  timer = window.setInterval(go, 1000);
  go();
}
