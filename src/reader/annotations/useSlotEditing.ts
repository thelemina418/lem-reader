// src/reader/annotations/useSlotEditing.ts
// Issue #198 — the slot-editing entry points the annotation surfaces share:
//
//   - editSlots: open Settings at the Highlights group, focus on the slot
//     editor's heading (the annotation panel and the review color dialog;
//     each closes itself first — no stacked dialogs).
//   - newSlot: append a slot that is a COPY of the default slot's color and
//     tags, unnamed (the ONE addSlot rule), open Settings on it with its
//     name field focused, and — when Settings closes — apply the slot ONCE
//     to the originating highlight, with its color and tags as the reader
//     left them. An ordinary apply: a copy, never a live link. A slot the
//     reader removed before closing applies nothing.
//
// Both reach Settings through the ONE launch seam (settingsLaunch.ts). The
// hook returns null where there is no Settings to open (a surface rendered
// on its own in a unit test), and the entry points then do not render.
import { useCallback, useMemo } from "react";
import { addSlot } from "../../annotations/highlightSlots";
import { MAX_HIGHLIGHT_SLOTS } from "../../content/schema";
import type { HighlightSlot } from "../../content/schema";
import { useOptionalSettings } from "../../settings/SettingsContext";
import { useOpenSettings } from "../settingsLaunch";

/** The explanation a full slot list gives on New slot… and the toolbar's +. */
export const SLOTS_FULL_COPY = "All 10 slots are in use";

export interface SlotEditing {
  /** All ten slots are in use: New slot is unavailable (Edit slots… still
   * works). */
  atMax: boolean;
  editSlots: () => void;
  /**
   * Run the New slot flow. `highlightFor` receives the new slot (a copy of
   * the default) and resolves the highlight it is for: the panel's open
   * highlight, or the toolbar's highlight saved with the new slot right
   * now. Null (nothing was saved) ends the flow with no slot added.
   * `apply` writes the slot onto that highlight when Settings closes.
   */
  newSlot: (
    highlightFor: (slot: HighlightSlot) => Promise<string | null>,
    apply: (highlightId: string, slot: HighlightSlot) => Promise<void>,
  ) => Promise<void>;
}

export function useSlotEditing(): SlotEditing | null {
  const openSettings = useOpenSettings();
  const settingsContext = useOptionalSettings();
  const slots = settingsContext?.settings.highlightSlots;
  const defaultId = settingsContext?.settings.defaultHighlightSlotId;
  const update = settingsContext?.update;

  const editSlots = useCallback(() => {
    openSettings?.({ focus: "highlight-slots" });
  }, [openSettings]);

  const newSlot = useCallback<SlotEditing["newSlot"]>(
    async (highlightFor, apply) => {
      if (!openSettings || !update || !slots || defaultId === undefined) return;
      const next = addSlot(slots, defaultId);
      if (next === slots) return; // all ten in use — the control says so
      const slot = next[next.length - 1]!;
      const highlightId = await highlightFor(slot);
      if (highlightId === null) return;
      // Appended against the LATEST list (the await may have spanned an
      // edit); a list that filled up meanwhile keeps its ten and the flow
      // below finds no slot to apply.
      update((prev) =>
        prev.highlightSlots.length >= MAX_HIGHLIGHT_SLOTS
          ? {}
          : { highlightSlots: [...prev.highlightSlots, slot] },
      );
      openSettings({
        focus: { slotName: slot.id },
        onClosed: (settings) => {
          const edited = settings.highlightSlots.find((s) => s.id === slot.id);
          // Removed before Settings closed: the highlight stays as it was.
          if (!edited) return;
          // A failed write was already routed to the storage banner by the
          // annotation write path; nothing else is shown here (Settings has
          // closed and the panel is not reopened).
          void apply(highlightId, edited).catch(() => {});
        },
      });
    },
    [openSettings, update, slots, defaultId],
  );

  return useMemo(
    () =>
      openSettings && slots
        ? { atMax: slots.length >= MAX_HIGHLIGHT_SLOTS, editSlots, newSlot }
        : null,
    [openSettings, slots, editSlots, newSlot],
  );
}
