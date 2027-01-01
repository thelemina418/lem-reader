// src/reader/FullPageExit.tsx
// Issue #195 — the way out of Full-page reading (CONTEXT.md): a ✕ at the
// top inline-end that floats OVER the page (position: fixed — it never
// reflows the text, so revealing it never repaginates). It also owns the
// mode's REVEAL: pointer movement or a tap sets [data-full-page-revealed]
// on the root for about 2s, and the CSS shows the ✕, the page-turn
// chevrons and the page indicator together while it is set — and while
// any of those controls holds keyboard focus (Tab reaches them: they stay
// in the tab order, only their paint fades). The fade is a CSS opacity
// transition, so the global reduced-motion gate makes it instant.
//
// Issue #322 — selecting never reveals. The floating chrome sits over the
// top lines of the page, so a reveal while the reader picks out text covers
// the very words being chosen. A press in the reading text hides the chrome
// at once and holds the reveal until the press ends; a tap (a press that
// selects nothing) reveals on release, as a tap always has. While text is
// selected, the selection toolbar is up, or a highlight is being adjusted,
// pointer movement reveals nothing and the chrome stays hidden.

import { useEffect } from "react";
import { CloseIcon } from "../ui/icons";

/** How long the reveal lasts after the last pointer movement or tap. */
export const FULL_PAGE_EXIT_IDLE_MS = 2000;

/** The root attribute the reveal CSS keys on. */
export const FULL_PAGE_REVEALED_ATTRIBUTE = "data-full-page-revealed";

/** The reading text (never the hidden measurement copy). */
const READING_TEXT = ".article-body:not(.article-body-measurement)";

/** Surfaces that mean the reader is working on a passage: the selection
 *  toolbar, and a highlight being adjusted (AdjustHandles marks the root). */
const PASSAGE_WORK = ".selection-toolbar, [data-adjusting]";

function inReadingText(node: Node | null): boolean {
  const el = node instanceof Element ? node : (node?.parentElement ?? null);
  return el?.closest(READING_TEXT) != null;
}

/** True while the reader has text chosen in the page, or a passage surface
 *  is up: the chrome must not come over it. */
function workingOnPassage(): boolean {
  const selection = document.getSelection();
  if (
    selection &&
    !selection.isCollapsed &&
    (inReadingText(selection.anchorNode) || inReadingText(selection.focusNode))
  ) {
    return true;
  }
  return document.querySelector(PASSAGE_WORK) !== null;
}

interface FullPageExitProps {
  onExit: () => void;
}

export function FullPageExit({ onExit }: FullPageExitProps): React.ReactElement {
  useEffect(() => {
    const root = document.documentElement;
    let timer: number | null = null;
    /** A press that began in the reading text and hasn't ended. */
    let pressInText = false;
    // Attribute writes, not React state: revealing re-renders nothing.
    const conceal = () => {
      if (timer !== null) window.clearTimeout(timer);
      timer = null;
      root.removeAttribute(FULL_PAGE_REVEALED_ATTRIBUTE);
    };
    const reveal = () => {
      if (pressInText || workingOnPassage()) {
        conceal();
        return;
      }
      root.setAttribute(FULL_PAGE_REVEALED_ATTRIBUTE, "");
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        root.removeAttribute(FULL_PAGE_REVEALED_ATTRIBUTE);
      }, FULL_PAGE_EXIT_IDLE_MS);
    };
    // pointermove covers mouse and pen movement; a touch tap fires
    // pointerdown without movement, so it reveals too (on release when it
    // lands in the text). Passive: revealing never takes the gesture from
    // the page.
    const onPointerDown = (event: PointerEvent) => {
      if (event.isPrimary && inReadingText(event.target as Node | null)) {
        pressInText = true;
        conceal();
        return;
      }
      reveal();
    };
    const onPointerEnd = (event: PointerEvent) => {
      if (!pressInText || !event.isPrimary) return;
      pressInText = false;
      // A tap reveals; a press that chose text doesn't (reveal checks).
      // The selection settles with the release, so look after it.
      window.requestAnimationFrame(reveal);
    };
    // Keyboard selection, or the selection toolbar opening, hides the chrome.
    const onSelectionChange = () => {
      if (root.hasAttribute(FULL_PAGE_REVEALED_ATTRIBUTE) && workingOnPassage()) conceal();
    };
    window.addEventListener("pointermove", reveal, { passive: true });
    window.addEventListener("pointerdown", onPointerDown, { passive: true });
    window.addEventListener("pointerup", onPointerEnd, { passive: true });
    window.addEventListener("pointercancel", onPointerEnd, { passive: true });
    document.addEventListener("selectionchange", onSelectionChange);
    return () => {
      window.removeEventListener("pointermove", reveal);
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointerup", onPointerEnd);
      window.removeEventListener("pointercancel", onPointerEnd);
      document.removeEventListener("selectionchange", onSelectionChange);
      conceal();
    };
  }, []);
  return (
    <button
      type="button"
      className="btn btn-icon full-page-exit"
      aria-label="Exit full page"
      aria-keyshortcuts="F Escape"
      title="Exit full page (F or Esc)"
      onClick={onExit}
    >
      <CloseIcon />
    </button>
  );
}
