// src/reader/annotations/SelectionToolbarHost.tsx
// Issue #177 — the ONE subscriber to the selection toolbar's render state.
//
// useSelectionToolbar keeps the toolbar's rect, capture result, and the
// armed hold's paint slot in a small external store instead of React state
// owned by its caller. This host subscribes to that store and renders the
// <SelectionToolbar> from it, and applies the armed hold's live selection
// paint to the reading root. So a toolbar mounting or unmounting (every new
// pointer selection while one is up) and a hold starting or ending
// re-render only this host, never the article route around it — the route's
// re-render (and every child it re-rendered) used to make starting a new
// selection lag while the previous toolbar was still up.
//
// The paint (issue #220): while an armed hold sweeps, the reading root
// carries the `held-slot-armed` class plus the slot's derived tint under the
// inline `--held-slot-tint` custom property (app.css owns the ::selection
// rule). Set imperatively here; React never writes that custom property, and
// the class is re-asserted after any parent render that rewrites the root's
// className.
import { useLayoutEffect } from "react";
import { SelectionToolbar, type SelectionToolbarProps } from "./SelectionToolbar";
import {
  heldSlotTintFor,
  useSelectionToolbarView,
  type SelectionToolbarViewStore,
} from "./useSelectionToolbar";

const ARMED_CLASS = "held-slot-armed";

export interface SelectionToolbarHostProps extends Omit<
  SelectionToolbarProps,
  "selectionRect" | "captureResult"
> {
  /** The controller's view store (SelectionToolbarController.view). */
  view: SelectionToolbarViewStore;
  /** The reading root the armed hold paints (the article element). */
  paintRoot: HTMLElement | null;
}

export function SelectionToolbarHost({
  view,
  paintRoot,
  ...toolbarProps
}: SelectionToolbarHostProps): React.ReactElement {
  const { selectionRect, captureResult, paintSlot } = useSelectionToolbarView(view);
  const heldSlotTint = heldSlotTintFor(paintSlot, toolbarProps.slots, toolbarProps.bases);

  useLayoutEffect(() => {
    if (!paintRoot || heldSlotTint === null) return;
    paintRoot.classList.add(ARMED_CLASS);
    paintRoot.style.setProperty("--held-slot-tint", heldSlotTint);
    return () => {
      paintRoot.classList.remove(ARMED_CLASS);
      paintRoot.style.removeProperty("--held-slot-tint");
    };
  }, [paintRoot, heldSlotTint]);
  // A parent render that changes the root's className (e.g. a reading-mode
  // switch) rewrites the whole attribute; put the class back mid-hold.
  useLayoutEffect(() => {
    if (paintRoot && heldSlotTint !== null && !paintRoot.classList.contains(ARMED_CLASS)) {
      paintRoot.classList.add(ARMED_CLASS);
    }
  });

  return (
    <SelectionToolbar
      selectionRect={selectionRect}
      captureResult={captureResult}
      {...toolbarProps}
    />
  );
}
