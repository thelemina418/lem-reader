// src/reader/loading/useLoadingCard.ts
// Issue #205 — when the reader's loading card is on screen. A quick open
// never flashes it: it appears only once the open has been busy for
// LOADING_CARD_DELAY_MS. Once shown it never flickers: it stays at least
// LOADING_CARD_MIN_VISIBLE_MS, even if the open finishes a moment later. A
// busy spell that resumes while the card is still up keeps it up (one card,
// not two).
//
// `context` (what the card says, and where it is drawn) is captured at the
// moment the card appears and held while it stays: a library snapshot that
// settles mid-load must not rename the card, and the one announcement is
// made where the card first appeared, never again. A different open
// (`key` — the article id) that starts while the card is still up is a new
// open: the card takes its context at once.
import { useEffect, useRef, useState } from "react";

export const LOADING_CARD_DELAY_MS = 300;
export const LOADING_CARD_MIN_VISIBLE_MS = 400;

export interface LoadingCardTiming {
  delayMs?: number;
  minVisibleMs?: number;
}

/** The captured context while the card is shown; null while it is not. */
export function useLoadingCard<T>(
  busy: boolean,
  key: string,
  context: T,
  timing: LoadingCardTiming = {},
): T | null {
  const delayMs = timing.delayMs ?? LOADING_CARD_DELAY_MS;
  const minVisibleMs = timing.minVisibleMs ?? LOADING_CARD_MIN_VISIBLE_MS;
  const [shown, setShown] = useState<{ key: string; context: T } | null>(null);
  const contextRef = useRef(context);
  contextRef.current = context;
  const shownAtRef = useRef(0);
  const visible = shown !== null;
  // A new open while the card is still up re-captures (adjusting state
  // during render: no frame shows the previous open's words).
  if (busy && shown !== null && shown.key !== key) {
    setShown({ key, context });
  }

  useEffect(() => {
    if (busy) {
      if (visible) return; // already up — it stays while the open goes on
      const timer = window.setTimeout(() => {
        shownAtRef.current = Date.now();
        setShown({ key, context: contextRef.current });
      }, delayMs);
      return () => window.clearTimeout(timer);
    }
    if (!visible) return;
    const timer = window.setTimeout(
      () => setShown(null),
      Math.max(0, shownAtRef.current + minVisibleMs - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [busy, visible, key, delayMs, minVisibleMs]);

  return shown?.context ?? null;
}
