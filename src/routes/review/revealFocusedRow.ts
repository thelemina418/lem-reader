// Issue #102 — a long review list lets offscreen cards skip rendering
// (`content-visibility: auto`, `.review-list-long`). A skipped card is laid
// out at an estimated height and re-laid out at its real one once it nears
// the viewport. WebKit does that only in the frames AFTER a focus moved the
// scroll position, and does not reveal a focused control whose card is
// above the viewport at all: focus lands, but the control ends up offscreen
// and the keyboard user loses sight of where they are. Chromium and Firefox
// reveal it themselves.
//
// This helper is the engine-neutral guarantee. When focus enters the list
// it watches the focused control for a short settle window (each frame,
// after the engine's own reveal had its turn): while the control is
// entirely offscreen it is scrolled the minimal distance into view; once it
// has stayed on screen for a few frames running, the watch ends. On screen
// already — the normal case everywhere — it never scrolls. The watch also
// ends the moment focus moves on or the reader scrolls themselves (wheel,
// touch, pointer, a scroll key), so it never fights the reader.

/** Frames the control must stay on screen before the watch ends. */
const SETTLED_FRAMES = 3;
/** Upper bound on the watch (~0.5 s at 60 Hz). */
const MAX_FRAMES = 30;
const READER_SCROLL_EVENTS = ["wheel", "touchstart", "pointerdown", "keydown"] as const;

/** True when the control has a box and no part of it lies inside the
 * viewport's block extent. No box (nothing laid out) is not "offscreen":
 * there is nothing a scroll could bring into view. */
export function isOffscreen(rect: DOMRect, viewportHeight: number): boolean {
  if (rect.width === 0 && rect.height === 0) return false;
  return rect.bottom <= 0 || rect.top >= viewportHeight;
}

let stopWatch: (() => void) | null = null;

/** Focus-event handler for the review list (React `onFocus` bubbles). */
export function revealFocusedRow(event: { target: EventTarget | null }): void {
  const target = event.target;
  if (!(target instanceof HTMLElement)) return;
  const doc = target.ownerDocument;
  const view = doc.defaultView;
  if (!view) return;
  stopWatch?.();

  let frame = 0;
  let onScreenRun = 0;
  let handle = 0;
  const stop = () => {
    view.cancelAnimationFrame(handle);
    for (const type of READER_SCROLL_EVENTS) view.removeEventListener(type, stop, true);
    if (stopWatch === stop) stopWatch = null;
  };
  const tick = () => {
    frame++;
    // Focus moved on (or the row unmounted): the new focus owns the view.
    if (doc.activeElement !== target || !target.isConnected) return stop();
    if (isOffscreen(target.getBoundingClientRect(), view.innerHeight)) {
      onScreenRun = 0;
      // `nearest`: the smallest scroll that shows the control — the reveal
      // a native Tab makes. Instant (no smooth behavior): A11Y-06.
      target.scrollIntoView({ block: "nearest", inline: "nearest" });
    } else {
      onScreenRun++;
    }
    if (onScreenRun >= SETTLED_FRAMES || frame >= MAX_FRAMES) return stop();
    handle = view.requestAnimationFrame(tick);
  };
  stopWatch = stop;
  // Registered after this focus event's own dispatch, so the key or pointer
  // that MOVED focus here does not end the watch; the reader's next one does.
  for (const type of READER_SCROLL_EVENTS) {
    view.addEventListener(type, stop, { capture: true, passive: true });
  }
  handle = view.requestAnimationFrame(tick);
}
