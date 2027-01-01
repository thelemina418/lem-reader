// src/ingestion/library/ShelfCoverSizeSlider.tsx
// Issue #244 (CONTEXT.md "Shelf") — the shelf's cover size control, in the
// Books section header beside its sort while books show as covers. A
// controlled native stepped range: LibraryView owns the value and writes the
// choice through SettingsContext.update, so it is kept on this device.
//
// Accessibility: a visible <label> names it ("Cover size"); the native range
// owns keyboard operation (arrows, Home/End) and aria-valuetext speaks the
// step's name ("Medium") rather than its number. Changing it resizes the
// covers in place: no focus move, no announcement beyond the value itself.
import type { ShelfCoverSize } from "../../content/schema";
import {
  SHELF_COVER_SIZE_MAX,
  SHELF_COVER_SIZE_MIN,
  shelfCoverSizeLabel,
  toShelfCoverSize,
} from "./shelfCoverSize";

interface ShelfCoverSizeSliderProps {
  size: ShelfCoverSize;
  onSizeChange: (next: ShelfCoverSize) => void;
}

export function ShelfCoverSizeSlider({ size, onSizeChange }: ShelfCoverSizeSliderProps) {
  return (
    <div className="shelf-cover-size">
      <label htmlFor="shelf-cover-size">Cover size</label>
      <input
        id="shelf-cover-size"
        type="range"
        min={SHELF_COVER_SIZE_MIN}
        max={SHELF_COVER_SIZE_MAX}
        step={1}
        value={size}
        aria-valuetext={shelfCoverSizeLabel(size)}
        onChange={(e) => {
          // The range can only produce one of its steps.
          const next = toShelfCoverSize(Number(e.currentTarget.value));
          if (next !== null) onSizeChange(next);
        }}
      />
    </div>
  );
}
