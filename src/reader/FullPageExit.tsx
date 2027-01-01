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

import { useEffect } from "react";
import { CloseIcon } from "../ui/icons";

/** How long the reveal lasts after the last pointer movement or tap. */
export const FULL_PAGE_EXIT_IDLE_MS = 2000;

/** The root attribute the reveal CSS keys on. */
export const FULL_PAGE_REVEALED_ATTRIBUTE = "data-full-page-revealed";

interface FullPageExitProps {
  onExit: () => void;
}

export function FullPageExit({ onExit }: FullPageExitProps): React.ReactElement {
  useEffect(() => {
    const root = document.documentElement;
    let timer: number | null = null;
    // An attribute write, not React state: revealing re-renders nothing.
    const reveal = () => {
      root.setAttribute(FULL_PAGE_REVEALED_ATTRIBUTE, "");
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        root.removeAttribute(FULL_PAGE_REVEALED_ATTRIBUTE);
      }, FULL_PAGE_EXIT_IDLE_MS);
    };
    // pointermove covers mouse and pen movement; a touch tap fires
    // pointerdown without movement, so it reveals too. Passive: revealing
    // never takes the gesture from the page.
    window.addEventListener("pointermove", reveal, { passive: true });
    window.addEventListener("pointerdown", reveal, { passive: true });
    return () => {
      window.removeEventListener("pointermove", reveal);
      window.removeEventListener("pointerdown", reveal);
      if (timer !== null) window.clearTimeout(timer);
      root.removeAttribute(FULL_PAGE_REVEALED_ATTRIBUTE);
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
