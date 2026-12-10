// src/reader/FullPageExit.tsx
// Issue #195 — the way out of Full-page reading (CONTEXT.md): a ✕ at the
// top inline-end that floats OVER the page (position: fixed — it never
// reflows the text, so revealing it never repaginates). It appears on
// pointer movement and fades after about 2s idle, appears on a tap, and
// stays while it holds keyboard focus (Tab reaches it: it is always in the
// tab order, only its paint fades). The fade is a CSS opacity transition,
// so the global reduced-motion gate makes it instant.

import { useEffect, useRef, useState } from "react";
import { CloseIcon } from "../ui/icons";

/** How long the ✕ stays after the last pointer movement or tap. */
export const FULL_PAGE_EXIT_IDLE_MS = 2000;

interface FullPageExitProps {
  onExit: () => void;
}

export function FullPageExit({ onExit }: FullPageExitProps): React.ReactElement {
  const [revealed, setRevealed] = useState(false);
  const timerRef = useRef<number | null>(null);
  useEffect(() => {
    const reveal = () => {
      setRevealed(true);
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        setRevealed(false);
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
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);
  return (
    <button
      type="button"
      className="btn btn-icon full-page-exit"
      data-revealed={revealed ? "true" : "false"}
      aria-label="Exit full page"
      aria-keyshortcuts="F Escape"
      title="Exit full page (F or Esc)"
      onClick={onExit}
    >
      <CloseIcon />
    </button>
  );
}
