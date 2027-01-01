// src/reader/annotations/SelectionToolbar.tsx
// Phase 5 Plan 05-02 Task 2 — floating selection toolbar (D5-05, D5-06/D5-13
// invalid hints, UI-SPEC §Interaction 25/34).
//
// A conditionally-rendered position:fixed element (NOT a popover, NOT a dialog
// — see UI-SPEC §Design System rationale: popover="auto" would light-dismiss
// on the mouseup that finalizes the selection; <dialog> is too heavy). The
// toolbar appears near a VALID non-collapsed selection and offers five
// numbered highlight slots + "Highlight + note" (compact-selection-toolbar spec). It shows a calm hint replacing the buttons when the
// selection is invalid (boundary-ineligible / overlap / empty / ineligible —
// Phase 19 vocabulary; spans themselves are valid selections, D19-09).
//
// Geometry (UI-SPEC §Interaction 25): centered on the selection midpoint,
// placed --space-sm above the top edge; edge-clamped horizontally to
// --space-sm from viewport; flips below when there is insufficient headroom.
// Reserve the on-demand label's footprint to keep controls stable. z-index: 8 (above content at 1 + hairline/chevrons
// at 5; below header at 10 + top-layer dialogs/popovers).
//
// Reduced motion (A11Y-06): instant mount/unmount. No transition/animation
// property on any toolbar selector (mirrors ProgressHairline.tsx L17
// discipline — the global prefers-reduced-motion gate is trivially satisfied).
//
// Keyboard path (Plan 13-11, G6 — ACPT-05 Flow C2/C3): the toolbar IS the
// primary screen-reader path (the Phase 6 protocol rewrite). It is
// reachable by a SINGLE Tab from the reading context in all engines
// (ArticleView's Tab routing), and its lifecycle keeps it mounted while it
// contains document.activeElement (Gecko/WebKit collapse the selection on
// any DOM focus move — .planning/debug/flowc-selection-toolbar-nvda.md)
// and dismisses it when focus exits (focusout with the incoming target
// outside the toolbar). H/N remain the sighted keyboard convenience
// (screen readers consume bare letters).
import { useEffect, useId, useRef, useState } from "react";
import { useActionInspection } from "./useActionInspection";
// Issue #98 — the ONE polite status-region primitive.
import { StatusRegion } from "../../ui/StatusRegion";
// Issue #175 — the shared anchored-surface geometry (identical contract for
// the selection toolbar + the highlight controls).
import { computeAnchoredPosition, effectiveZoom } from "./anchorPosition";
import type { ToolbarCaptureResult } from "./HighlightOverlay";
// Issue #195 — the numbered slots (HighlightSlot rides the settings
// record; the toolbar renders one labeled button per slot).
import type { HighlightSlot } from "../../content/schema";
// Issue #190 — the shared refusal copy (one string, two surfaces: this hint
// + the create-path status announcement; the e2e anchor pins both).
import { OVERLAP_REFUSAL_COPY } from "./HighlightOverlay";
// Issue #196 — the ONE slot swatch anatomy (custom tint vs. named class).
import { SlotSwatch } from "./SlotSwatch";
// Issue #41 — the ONE label vocabulary (an unnamed slot reads "Slot 6 · Neutral").
import { slotDisplayName, slotLabel } from "../../annotations/highlightSlots";
// Issue #198 — New slot ("+"): its icon and the full-list explanation.
import { PlusIcon } from "../../ui/icons";
import { SLOTS_FULL_COPY } from "./useSlotEditing";
// Issue #261 — the N cue in the Highlight + note name.
import { withShortcutLetter } from "../../ui/ShortcutLetter";

/** The visible hold label ("Save as 2: Yellow"; an unnamed slot already
 * carries its number — "Save as Slot 6 · Neutral", never a doubled one). */
function saveAsLabel(slot: HighlightSlot, index: number, isDefault: boolean): string {
  const display = slotDisplayName(slot, index);
  const base = display === slot.name ? `Save as ${index + 1}: ${display}` : `Save as ${display}`;
  return `${base}${isDefault ? " — default slot" : ""}`;
}
import type { HighlightTintBases } from "../../settings/highlightTint";

/** The Highlight + note button's name (accessible and floating). */
const HIGHLIGHT_AND_NOTE_LABEL = "Highlight + note";

export interface SelectionToolbarProps {
  /**
   * The live selection rect (from ArticleView's selectionchange listener).
   * Null when no non-collapsed selection exists within the reading surface.
   * When null, the toolbar does not render.
   */
  selectionRect: DOMRect | null;
  /**
   * The enriched capture result. When null, capture hasn't been computed yet
   * (the toolbar stays hidden). When ok:true, buttons render. When ok:false,
   * the corresponding hint replaces the buttons.
   */
  captureResult: ToolbarCaptureResult | null;
  /** Activate "Highlight + note" (creates + opens note popover in Plan 05-03). */
  onHighlightAndNote: () => void;
  /**
   * Issue #195 — the settings' numbered slots (issue #41: 1..10, every one
   * shown in order, wrapping at narrow widths). Each renders as one
   * labeled button ("Slot N: name") with a decorative swatch: the number + name
   * identify the slot, never the color alone (A11Y-05). Activating with a
   * fresh selection creates with that slot's color + tags immediately (the
   * toolbar auto-dismisses on every creation — issue #220; applying a slot
   * to an EXISTING highlight lives in the annotation panel). Issue #222 —
   * the row IS the creation vocabulary: the generic "Highlight" button is
   * gone (the default-slot creation is the default slot's pill), leaving the
   * slot pills + "Highlight + note".
   */
  slots: HighlightSlot[];
  defaultSlotIndex?: number;
  /**
   * Issue #196 — the active theme's surface + ink pair, so a custom-color
   * slot's swatch paints its derived readable tint (the same derivation the
   * reader mark + settings preview use). Optional: absent (unit tests) keeps
   * the named-swatch fallback for custom slots.
   */
  bases?: HighlightTintBases;
  /** Activate slot `index` (create fresh, or apply to the saved highlight). */
  onActivateSlot: (index: number) => void;
  /**
   * Plan 13-11 (G6): invoked when focus EXITS the toolbar root (native
   * focusout, detected via React's onFocusOut on the root — focusout
   * bubbles from the two buttons, so one root handler covers every exit).
   * The owner (ArticleView's dismissToolbarFromFocusExit) clears the
   * toolbar state, unmounting it. Intra-toolbar moves (Highlight →
   * Highlight + note) do NOT fire this — relatedTarget stays inside the
   * root. This is the ONLY Tab-past dismissal mechanism in Chromium, where
   * the live selection survives focus moves so selectionchange never
   * clears anything.
   */
  onFocusExit: () => void;
  /**
   * Issue #198 — New slot ("+", after the pills, before Highlight + note):
   * saves the highlight at once with a new slot (a copy of the default),
   * then Settings opens on that slot. Absent: not offered.
   */
  onNewSlot?: () => void;
  /** Issue #198 — all ten slots are in use: "+" stays visible but
   * unavailable, its label giving the reason. */
  slotsFull?: boolean;
}

function readViewport() {
  const viewport = window.visualViewport;
  return {
    width: viewport?.width ?? window.innerWidth,
    height: viewport?.height ?? window.innerHeight,
    left: viewport?.offsetLeft ?? 0,
    top: viewport?.offsetTop ?? 0,
  };
}

export function SelectionToolbar({
  selectionRect,
  captureResult,
  onHighlightAndNote,
  slots,
  defaultSlotIndex = 0,
  bases,
  onActivateSlot,
  onFocusExit,
  onNewSlot,
  slotsFull = false,
}: SelectionToolbarProps): React.ReactElement | null {
  // Measure the toolbar's rendered size for position computation. A ref +
  // state bridge: the first render places at (0,0) off-screen, we measure, then
  // the second render places at the computed position. Re-runs when the
  // content changes (buttons vs. hint — different widths). The value
  // comparison prevents the infinite update chain the exhaustive-deps rule
  // guards against (only setState when the size actually changed).
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const descriptionId = useId();
  const { activeLabel, inspectionProps, resetInspection } = useActionInspection();
  const [viewport, setViewport] = useState(readViewport);
  useEffect(() => {
    const update = () => setViewport(readViewport());
    window.addEventListener("resize", update);
    window.visualViewport?.addEventListener("resize", update);
    window.visualViewport?.addEventListener("scroll", update);
    return () => {
      window.removeEventListener("resize", update);
      window.visualViewport?.removeEventListener("resize", update);
      window.visualViewport?.removeEventListener("scroll", update);
    };
  }, []);
  const [measuredSize, setMeasuredSize] = useState<{
    width: number;
    height: number;
  } | null>(null);
  const isToolbarRendered = selectionRect !== null && captureResult !== null;
  const isHint = captureResult ? !captureResult.ok : true;
  useEffect(() => {
    if (isToolbarRendered && !isHint) return;
    resetInspection();
  }, [isToolbarRendered, isHint, resetInspection]);
  const hintRef = useRef(isHint);
  hintRef.current = isHint;
  // Issue #195 — slot renames/color edits resize the slot row; the signature
  // re-runs the measure when the slot configuration changes.
  const slotsSignature = slots
    .map((s) => `${s.id}:${s.name}:${s.color}:${s.tags.length}`)
    .join("|");
  useEffect(() => {
    const el = toolbarRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      const label = el.querySelector(".selection-toolbar-label");
      const height = rect.height + (label?.getBoundingClientRect().height ?? 0);
      if (rect.width <= 0 || rect.height <= 0) return;
      setMeasuredSize((prev) =>
        prev?.width === rect.width && prev.height === height ? prev : { width: rect.width, height },
      );
    };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(el);
    const label = el.querySelector(".selection-toolbar-label");
    if (label) observer?.observe(label);
    return () => observer?.disconnect();
  }, [isHint, slotsSignature, isToolbarRendered, viewport]);

  // Plan 13-11 (G6 — announce-on-appear): the text for the visually-hidden
  // polite live region below. Set ONLY on the transition into the buttons
  // variant (captureResult.ok true, previous render was not buttons — the
  // measuredSize prev-guard discipline above), so the region announces
  // "Highlight actions available." exactly when the actionable toolbar
  // appears. Never fires on rect-only updates (selection reshaping) or the
  // hint variants; never touches ArticleView's separate CRUD announcement
  // region (D5-12 copy unchanged — creation announces through it: issue
  // #220's "Highlight saved. Press Escape to undo."). The saved-state
  // variant and its announcement are gone with the auto-dismiss (#220).
  const [announceText, setAnnounceText] = useState<string | null>(null);
  const prevButtonsVariantRef = useRef(false);
  const buttonsVariant = captureResult?.ok === true;
  useEffect(() => {
    if (buttonsVariant && !prevButtonsVariantRef.current) {
      setAnnounceText("Highlight actions available.");
    }
    prevButtonsVariantRef.current = buttonsVariant;
  }, [buttonsVariant]);

  // Plan 13-11 (G6): focus-exit detection via the NATIVE focusout event,
  // attached imperatively on the toolbar root (focusout bubbles from the
  // two buttons, so one root listener covers every exit; @types/react
  // 19.2 does not ship React's onFocusOut prop, and React's onBlur maps
  // the non-bubbling blur, which would miss button→button moves). Pairs
  // with the owner's dismissToolbarFromFocusExit (passed as onFocusExit).
  // An intra-toolbar move (Highlight → Highlight + note) has
  // relatedTarget inside the root — return WITHOUT dismissing
  // (intra-toolbar survival is co-owned by ArticleView's containment
  // guard, which holds the toolbar across the Gecko/WebKit selection
  // collapse the same focus move triggers). relatedTarget null (focus to
  // body, or the focused node unmounting) or any node outside the root →
  // dismiss. The pointer path is untouched: a pointer user's focus enters
  // the toolbar only by clicking a button, which activates (the
  // idempotent dismissal is a no-op after the activation's own
  // state-clear), and a selection-then-click-elsewhere user never focuses
  // the toolbar at all, so today's selectionchange-driven behavior
  // governs unchanged.
  useEffect(() => {
    const root = toolbarRef.current;
    if (!root) return;
    const handleFocusOut = (event: FocusEvent) => {
      // A render transition that REPLACES the focused button (e.g. a fresh
      // selection flipping the toolbar to a refusal hint) fires focusout
      // without the user leaving; keep the new selection's explanation.
      if (hintRef.current) return;
      const next = event.relatedTarget;
      if (next instanceof Node && root.contains(next)) {
        return; // intra-toolbar move — the toolbar holds
      }
      onFocusExit();
    };
    root.addEventListener("focusout", handleFocusOut);
    return () => {
      root.removeEventListener("focusout", handleFocusOut);
    };
  }, [onFocusExit, isToolbarRendered]);

  // Don't render if there's no selection rect or no capture result.
  if (!isToolbarRendered) return null;

  // Compute position from the measured size (or a fallback estimate).
  const size = measuredSize ?? { width: 240, height: 44 };
  const anchored = computeAnchoredPosition(selectionRect, size.width, size.height);
  const zoom = effectiveZoom();
  const left = Math.max(
    (viewport.left + 8) / zoom,
    Math.min(anchored.left, (viewport.left + viewport.width - 8 - size.width) / zoom),
  );
  const top = Math.max(
    (viewport.top + 8) / zoom,
    Math.min(anchored.top, (viewport.top + viewport.height - 8 - size.height) / zoom),
  );

  const isValid = captureResult.ok;

  return (
    <div
      ref={toolbarRef}
      className="selection-toolbar"
      role="toolbar"
      aria-label="Highlight actions"
      style={{
        left: `${left}px`,
        top: `${top}px`,
        maxWidth: `${(viewport.width - 16) / zoom}px`,
        maxHeight: `${(viewport.height - 16) / zoom}px`,
      }}
    >
      {/* Plan 13-11 (G6): the polite announce-on-appear live region through
          the ONE StatusRegion primitive (issue #98 — the visually-hidden
          register composes via className; .visually-hidden.status carries
          the geometry, and the primitive's "no extra chrome" rule keeps the
          host's geometry untouched). Rendered whenever the toolbar renders
          (live regions must pre-exist to announce reliably); the text is
          set only on the transition into the buttons variant (the effect
          above). */}
      <StatusRegion className="visually-hidden">{announceText}</StatusRegion>
      {isValid ? (
        <>
          {/* Immediate save actions: numbers remain visible, full slot names
              remain accessible and appear in the shared inspection label. */}
          <div className="selection-toolbar-slots" role="group" aria-label="Save highlight as">
            {slots.map((slot, i) => {
              const label = saveAsLabel(slot, i, i === defaultSlotIndex);
              return (
                <button
                  key={slot.id}
                  type="button"
                  className="selection-toolbar-button selection-toolbar-slot"
                  aria-label={slotLabel(slot, i)}
                  aria-describedby={`${descriptionId}${i === defaultSlotIndex ? ` ${descriptionId}-default` : ""}`}
                  {...inspectionProps(label, () => onActivateSlot(i))}
                >
                  {/* SlotSwatch derives theme-safe custom tints. The number
                    remains readable on a theme surface, not arbitrary color. */}
                  <SlotSwatch slot={slot} bases={bases} />
                  <span className="selection-toolbar-slot-number" aria-hidden="true">
                    {i + 1}
                  </span>
                </button>
              );
            })}
          </div>
          <div className="selection-toolbar-main">
            {onNewSlot && (
              // Issue #198 — at ten slots it stays visible and focusable
              // (aria-disabled, never `disabled`), its hover label and
              // description giving the reason.
              <button
                type="button"
                className="selection-toolbar-button selection-toolbar-new-slot"
                aria-label="New slot"
                aria-disabled={slotsFull ? true : undefined}
                aria-describedby={slotsFull ? `${descriptionId}-full` : undefined}
                {...inspectionProps(slotsFull ? SLOTS_FULL_COPY : "New slot", () => {
                  if (!slotsFull) onNewSlot();
                })}
              >
                <PlusIcon />
              </button>
            )}
            <button
              type="button"
              className="selection-toolbar-button"
              aria-label="Highlight + note"
              aria-describedby={descriptionId}
              aria-keyshortcuts="N"
              {...inspectionProps(HIGHLIGHT_AND_NOTE_LABEL, onHighlightAndNote)}
            >
              <svg
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                aria-hidden="true"
              >
                <path d="M12 4H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-7M15 5l4 4M10 14l1-5 7-7 4 4-7 7-5 1Z" />
              </svg>
            </button>
          </div>
          <span id={descriptionId} className="visually-hidden">
            Tap to save; hold to show name.
          </span>
          <span id={`${descriptionId}-default`} className="visually-hidden">
            Default slot.
          </span>
          {onNewSlot && slotsFull && (
            <span id={`${descriptionId}-full`} className="visually-hidden">
              {SLOTS_FULL_COPY}.
            </span>
          )}
          <div
            className="selection-toolbar-label"
            aria-hidden="true"
            data-visible={activeLabel !== null}
          >
            {/* Reserve the largest label footprint without moving the control row. */}
            {slots.map((slot, i) => (
              <span className="selection-toolbar-label-measure" key={slot.id}>
                {saveAsLabel(slot, i, i === defaultSlotIndex)}
              </span>
            ))}
            {onNewSlot && (
              <span className="selection-toolbar-label-measure">
                {slotsFull ? SLOTS_FULL_COPY : "New slot"}
              </span>
            )}
            <span className="selection-toolbar-label-text">
              {/* Issue #261 — N, the one visible key cue, is underlined. */}
              {activeLabel === HIGHLIGHT_AND_NOTE_LABEL
                ? withShortcutLetter(activeLabel, "N")
                : activeLabel}
            </span>
          </div>
        </>
      ) : (
        <p className="selection-toolbar-hint">
          {/* Phase 19 (D19-05/D19-06): an endpoint inside ineligible content
              refuses the WHOLE selection — the ONE new reader-facing string
              (19-UI-SPEC §Copywriting, verbatim e2e anchor). The retired
              D5-06 multi-block branch + its copy are gone; the defensive
              empty-span composes reader-indistinguishably from empty (zero
              new strings). */}
          {captureResult.reason === "boundary-ineligible"
            ? "This selection includes content that can't be highlighted."
            : captureResult.reason === "overlap"
              ? OVERLAP_REFUSAL_COPY
              : captureResult.reason === "empty" || captureResult.reason === "empty-span"
                ? "Select text to highlight it."
                : "Select readable text to highlight it."}
        </p>
      )}
    </div>
  );
}
