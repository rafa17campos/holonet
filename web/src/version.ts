// A page left open runs the old code against the new server until it is loaded
// again: every time the live stream opens (a deploy restarts the server) the
// page on offer is compared with this one. Loading it is up to whoever looks.

const ASSET = /assets\/[\w.-]+\.(?:js|css)/g;
/** Files a build is made of; their names change with what is in them. */
export const assetsOf = (html: string): string[] => [...new Set(html.match(ASSET))].sort();

const mine = () => assetsOf([...document.querySelectorAll("script[src], link[href]")].map((el) => el.getAttribute("src") ?? el.getAttribute("href")).join("\n"));

/** Is there a version that is not this one? null = it could not be known. */
export async function newVersion(): Promise<boolean | null> {
  try {
    const res = await fetch("./", { cache: "no-cache", redirect: "manual" });
    if (!res.ok) return null;
    const next = assetsOf(await res.text());
    // no files: a page that is not ours (a login in front), or the development server
    if (!next.length) return null;
    const own = mine();
    return next.some((a) => !own.includes(a));
  } catch {
    return null; // the next time the stream opens
  }
}
