// src/reader/annotations/HighlightSlotEntry.tsx
// Issue #222 — the ONE color control of the annotation panel (and the review
// color dialog): ONE wrapping row of slot pills in the color-pill anatomy
// (swatch + number + name). The old named-color picker (HighlightColorEntry,
// issue #118) and the separate "Apply slot" row (issue #195) are gone — the
// slots are THE color vocabulary everywhere a highlight's color is
// chosen.
//
// The pills are ACTION BUTTONS, not radios: no checked/current state (a
// record's color may match no slot), no inert Custom pill. Activating one
// applies the slot through the ONE applyHighlightSlot seam — the highlight's
// color changes to the slot's ACTIVE source (a dormant hex never paints) and
// the slot's tags replace the old slot's, keeping the reader's own (swapSlotTags).
//
// Success is the visible color + tag change itself — there is no "Slot
// applied." status card (the field-feedback round: the panel was too tall).
// Failure keeps the TagEntry discipline: onApply classifies + routes to
// StorageBanner AND rethrows; this host catches the rethrow and surfaces the
// calm inline "Couldn't apply slot." copy in its own StatusRegion so the
// failure is announced INSIDE the modal surface. Each failed write rolled
// its own optimistic field back, so the panel re-matches the persisted rows.
//
// Not gated on isUnresolved: like tags, applying a slot never depends on
// re-anchoring, so it stays editable on ambiguous/orphaned highlights.
import { useId, useState } from "react";
import { useActionInspection } from "./useActionInspection";
import type { HighlightSlot } from "../../content/schema";
// Issue #98 (decision #96) — the ONE polite status-region primitive.
import { StatusRegion } from "../../ui/StatusRegion";
// Issue #196 — the ONE slot swatch anatomy (the ACTIVE hex vs. named class).
import { SlotSwatch } from "./SlotSwatch";
import type { HighlightTintBases } from "../../settings/highlightTint";
// Issue #41 — the ONE label vocabulary (an unnamed slot reads "Slot 6 · Neutral").
import { slotDisplayName } from "../../annotations/highlightSlots";
import { SLOTS_FULL_COPY } from "./useSlotEditing";
import { GearIcon, PlusIcon } from "../../ui/icons";

/** "Apply slot 2: Yellow" / "Apply Slot 6 · Neutral" — the pill's name. */
function applyLabel(slot: HighlightSlot, index: number): string {
  const display = slotDisplayName(slot, index);
  return display === slot.name ? `Apply slot ${index + 1}: ${display}` : `Apply ${display}`;
}

interface HighlightSlotEntryProps {
  /** The settings' ordered slots (issue #195; issue #41 — 1..10, all shown). */
  slots: HighlightSlot[];
  /** Reader panel presentation; review dialogs retain full-name pills. */
  compact?: boolean;
  /**
   * Issue #196 — the active theme's surface + ink pair, so a custom-color
   * slot's swatch paints its derived readable tint (the shared SlotSwatch
   * anatomy). Optional: absent (unit tests) keeps the named-swatch fallback.
   */
  bases?: HighlightTintBases;
  /**
   * Apply one slot to the open highlight: change color + add the slot's
   * tags (existing tags preserved). Rejects on persistence failure
   * (rethrow path) — the hook routed the failure and rolled the optimistic
   * fields back before this resolves.
   */
  onApply: (slot: HighlightSlot) => Promise<void>;
  /** Issue #198 — "Edit slots…": the host closes itself the normal way,
   * then Settings opens at the slot editor. Absent: not offered. */
  onEditSlots?: () => void;
  /** Issue #198 — "New slot…" (the annotation panel only). Absent: not
   * offered. */
  onNewSlot?: () => void;
  /** Issue #198 — all ten slots are in use: New slot… stays visible but
   * unavailable, and says why. */
  slotsFull?: boolean;
}

/**
 * HighlightSlotEntry — fieldset + legend + one row of five action pills + a
 * small .status live region (failure copy only).
 *
 * The legend reads "Color & tags" (field-feedback round): activating a pill
 * also JOINS the slot's tags, and a "Color"-only label under-disclosed that
 * — the visible label never under-promises what activation does.
 */
export function HighlightSlotEntry({
  slots,
  bases,
  onApply,
  compact = false,
  onEditSlots,
  onNewSlot,
  slotsFull = false,
}: HighlightSlotEntryProps) {
  const [statusCopy, setStatusCopy] = useState<string | null>(null);
  const { activeLabel, inspectionProps } = useActionInspection();
  const labelId = useId();
  const fullId = useId();

  async function commit(slot: HighlightSlot) {
    setStatusCopy(null);
    try {
      await onApply(slot);
      // Success is the visible change itself — no status card (issue #222).
    } catch {
      // Dexie write failure — each hook path rolled its optimistic field
      // back, so the panel re-matches the persisted rows. Calm voice.
      setStatusCopy("Couldn't apply slot.");
    }
  }

  return (
    <fieldset className={`highlight-slot-entry${compact ? " highlight-slot-entry-compact" : ""}`}>
      <legend className={compact ? "visually-hidden" : undefined}>{"Color & tags"}</legend>
      <div className="highlight-slot-picker">
        {slots.map((slot, i) => (
          <button
            key={slot.id}
            type="button"
            className="highlight-slot-choice"
            aria-label={applyLabel(slot, i)}
            aria-describedby={compact ? labelId : undefined}
            // The annotation panel's slot tap: the digit naming this slot
            // (0 for slot 10) applies it. Review dialogs take no digits.
            aria-keyshortcuts={compact ? String((i + 1) % 10) : undefined}
            {...(compact
              ? inspectionProps(applyLabel(slot, i), () => void commit(slot))
              : { onClick: () => void commit(slot) })}
          >
            {/* Issue #196 — a custom-color slot paints its derived tint (the
                shared SlotSwatch anatomy; issue #222 — the ACTIVE hex only);
                number + name identify the slot. */}
            <SlotSwatch slot={slot} bases={bases} />
            <span className="highlight-slot-number" aria-hidden="true">
              {i + 1}
            </span>
            {!compact && <span className="highlight-slot-name">{slotDisplayName(slot, i)}</span>}
          </button>
        ))}
        {/* Issue #198 field feedback — in the compact panel, New slot and
            Edit slots are icon actions ON the pill row (their own text row
            made the form clunky). Named the pills' way: aria-label plus the
            shared floating label on hover, focus, or touch inspection. At
            ten slots New slot stays focusable (aria-disabled) and its
            reason is the description and the floating label. */}
        {compact && onNewSlot && (
          <button
            type="button"
            className="highlight-slot-choice highlight-slot-tool highlight-slot-entry-new"
            aria-label="New slot"
            aria-disabled={slotsFull ? true : undefined}
            aria-describedby={slotsFull ? fullId : labelId}
            {...inspectionProps(slotsFull ? SLOTS_FULL_COPY : "New slot", () => {
              if (!slotsFull) onNewSlot();
            })}
          >
            <span className="highlight-slot-tool-ring" aria-hidden="true">
              <PlusIcon />
            </span>
          </button>
        )}
        {compact && onEditSlots && (
          <button
            type="button"
            className="highlight-slot-choice highlight-slot-tool highlight-slot-entry-edit"
            aria-label="Edit slots"
            aria-describedby={labelId}
            {...inspectionProps("Edit slots", onEditSlots)}
          >
            <GearIcon />
          </button>
        )}
        {compact && onNewSlot && slotsFull && (
          <span className="visually-hidden" id={fullId}>
            {`${SLOTS_FULL_COPY}.`}
          </span>
        )}
      </div>
      {!compact && (onEditSlots || onNewSlot) && (
        <div className="highlight-slot-entry-actions">
          {onNewSlot && (
            // Issue #198 — at ten slots it stays visible and focusable
            // (aria-disabled, never `disabled` — the slot editor's bound
            // discipline) with its reason shown beside it.
            <button
              type="button"
              className="btn btn-quiet highlight-slot-entry-new"
              aria-disabled={slotsFull ? true : undefined}
              aria-describedby={slotsFull ? fullId : undefined}
              onClick={() => {
                if (!slotsFull) onNewSlot();
              }}
            >
              New slot…
            </button>
          )}
          {onEditSlots && (
            <button
              type="button"
              className="btn btn-quiet highlight-slot-entry-edit"
              onClick={onEditSlots}
            >
              Edit slots…
            </button>
          )}
          {onNewSlot && slotsFull && (
            <span className="settings-help" id={fullId}>
              {SLOTS_FULL_COPY}
            </span>
          )}
        </div>
      )}
      {compact && (
        <div
          id={labelId}
          className="annotation-panel-slot-label"
          aria-hidden="true"
          hidden={!activeLabel}
        >
          {activeLabel}
        </div>
      )}
      {/* Status region (A11Y-08 — failure feedback is announced politely).
          Issue #98 — the ONE StatusRegion primitive, ALWAYS MOUNTED (a live
          region must exist before its content changes to announce reliably);
          idle it renders no children and the per-surface CSS collapses it. */}
      <StatusRegion>{statusCopy !== null && <p>{statusCopy}</p>}</StatusRegion>
    </fieldset>
  );
}
