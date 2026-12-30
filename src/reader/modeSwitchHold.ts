// src/reader/modeSwitchHold.ts
// Reading mode switch (CONTEXT.md), scrolling to pages: the paged surface lays
// out and checks its first page before it shows anything, so for a moment
// there was nothing on screen and the switch flashed. The text that was in
// view stays where it was, as a picture of itself, until the page is ready.
//
// Only the pieces in view are copied, so a long work costs no more than a
// short one. The copy is decoration: hidden from assistive tech, inert, and
// stripped of the ids and data hooks the reader looks its own blocks up by.
import { effectiveZoom } from "./annotations/anchorPosition";

/** Past this the surface is honestly slow, and the loading card explains. */
const HOLD_MAX_MS = 400;
const PIECES = "[data-block-index], header, .article-top-meta";
const HOOKS = ["id", "data-block-index", "data-highlight-id", "data-block-current", "tabindex"];

/** Hold the scrolling text in view. Returns the release (safe to call twice). */
export function holdReadingInView(root: HTMLElement): () => void {
  const zoom = effectiveZoom();
  const hold = document.createElement("div");
  hold.className = "mode-switch-hold";
  hold.setAttribute("aria-hidden", "true");
  hold.inert = true;
  const body = document.createElement("div");
  body.className = "article-body";
  for (const el of root.querySelectorAll<HTMLElement>(PIECES)) {
    if (el.parentElement?.closest(PIECES)) continue; // copied with its parent
    const rect = el.getBoundingClientRect();
    if (rect.height === 0 || rect.bottom <= 0) continue;
    if (rect.top >= window.innerHeight) break; // document order: all below
    const copy = el.cloneNode(true) as HTMLElement;
    for (const node of [copy, ...copy.querySelectorAll<HTMLElement>("*")]) {
      for (const hook of HOOKS) node.removeAttribute(hook);
    }
    Object.assign(copy.style, {
      position: "fixed",
      margin: "0",
      boxSizing: "border-box",
      left: `${rect.left / zoom}px`,
      top: `${rect.top / zoom}px`,
      width: `${rect.width / zoom}px`,
    });
    body.append(copy);
  }
  hold.append(body);
  document.body.append(hold);
  const timer = window.setTimeout(() => hold.remove(), HOLD_MAX_MS);
  return () => {
    window.clearTimeout(timer);
    hold.remove();
  };
}
