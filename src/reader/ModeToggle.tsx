// src/reader/ModeToggle.tsx
// D4-09 (PAGE-01, A11Y-01/02/07, READ-04): the quiet reading-mode toggle that
// lives in the slim header, inline-start of the gear. Clicking it (or pressing
// the M shortcut — registered in PageTurnControls) flips `readingMode` via the
// parent's onToggle, which routes through SettingsContext.update() (live-apply
// + debounced persist — D2-03).
//
// The toggle is a `<button type="button" class="mode-toggle" aria-pressed>`
// with an inline-SVG glyph that swaps between a paginated icon (single page)
// and a scrolling icon (continuous flow). The glyph change is the SECONDARY
// cue beyond aria-pressed — it must be perceivable in forced-colors (no
// color-alone meaning — UI-SPEC §Color contrast contract).
//
// Quiet-chrome rule (D4-09 + READ-04 + issue #192): the glyph speaks the
// header's board voice — --board-soft rest; --brass-bright ONLY when
// aria-pressed="true" (paginated active) — mirrors the gear-button open/closed
// discipline. No fill, no toolbar styling, no shadow. Min 44×44px hit area
// (A11Y-07).
//
// Live announce (A11Y-08): a visually-hidden polite live region announces
// "Switched to paginated reading." / "Switched to scrolling reading." on mode
// change. Mirrors SectionAnnouncer's timerRef-debounce pattern so rapid
// toggles do not flood the live region.
//
// Presentational + minimal — ModeToggle does NOT read useSettings() itself;
// the parent (Header) owns the live-apply path so the D4-10 mode-switch anchor
// capture (ArticleView) can intercept the toggle synchronously BEFORE the
// render swap (Pitfall 7).

import { useEffect, useRef, useState } from "react";
import { PaginatedIcon, ScrollingIcon } from "../ui/icons";
import { StatusRegion } from "../ui/StatusRegion";

export type ReadingMode = "paginated" | "scrolling";

/**
 * The toggle's STABLE accessible name. State rides aria-pressed alone
 * (pressed = paginated, not pressed = scrolling): a name that also changed
 * with the mode ("Reading mode: paginated", pressed) made screen readers
 * announce the state twice (design critique). The glyph swap stays the
 * visible secondary cue.
 */
export const MODE_TOGGLE_LABEL = "Paginated reading";

interface ModeToggleProps {
  /** Current reading mode — drives aria-pressed + the glyph + the announce copy. */
  mode: ReadingMode;
  /** Invoked on click. The parent routes this through SettingsContext.update(). */
  onToggle: () => void;
  /** Issue #70 — inert while the Correction view is up (not a reading mode). */
  disabled?: boolean;
}

/**
 * ModeToggle — header reading-mode switch. The announce fires on mode CHANGE
 * (detected via a prevMode ref) so it covers BOTH the click path AND the M
 * keyboard shortcut (which flips the same preference via a different route).
 */
export function ModeToggle({
  mode,
  onToggle,
  disabled = false,
}: ModeToggleProps): React.ReactElement {
  const isPaginated = mode === "paginated";
  const [announce, setAnnounce] = useState("");
  const prevModeRef = useRef<ReadingMode>(mode);
  const timerRef = useRef<number | null>(null);

  // Announce on mode change. Covers click + M shortcut (both flip the same
  // preference → this component re-renders with the new `mode` prop). The
  // timerRef debounce mirrors SectionAnnouncer L69-78 so rapid toggles
  // reflect the FINAL mode, not every intermediate.
  useEffect(() => {
    if (prevModeRef.current === mode) return;
    prevModeRef.current = mode;
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }
    timerRef.current = window.setTimeout(() => {
      // UI-SPEC §Copywriting: concise, names the new mode, never the offset math.
      setAnnounce(
        mode === "paginated" ? "Switched to paginated reading." : "Switched to scrolling reading.",
      );
    }, 0);
  }, [mode]);

  // Cleanup the debounce timer on unmount so it cannot fire after the toggle
  // is gone (no setState-after-unmount warning).
  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, []);

  return (
    <>
      <button
        type="button"
        className="mode-toggle"
        aria-pressed={isPaginated}
        aria-label={MODE_TOGGLE_LABEL}
        disabled={disabled}
        onClick={onToggle}
      >
        {/*
          Visible glyph state (forced-colors safety — UI-SPEC §Interaction 15):
          swaps between a single-page icon (paginated) and a continuous-scroll
          icon (scrolling). aria-hidden because aria-label carries the name
          and aria-pressed the state.
          viewBox 0 0 24 24 + stroke currentColor mirrors the gear/chevron
          glyph discipline so the three header icons read as one family.
        */}
        {isPaginated ? <PaginatedIcon /> : <ScrollingIcon />}
      </button>
      {/* Polite live region — the ONE StatusRegion primitive (issue #98),
          visually-hidden variant. */}
      <StatusRegion className="visually-hidden">{announce}</StatusRegion>
    </>
  );
}
