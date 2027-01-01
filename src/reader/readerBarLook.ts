// src/reader/readerBarLook.ts
// The reader bar's look (CONTEXT.md "Reader bar") on this device: on the
// page (the default — the way back, the title and the reading tools sit on
// the reading area's own ground, the tools in a row beside the title) or on
// a band (an enamel board under the header, the tools at the inline end).
// The one place an absent setting is interpreted.
import type { ReaderBarLook } from "../content/schema";

export const DEFAULT_READER_BAR_LOOK: ReaderBarLook = "page";

export const READER_BAR_LOOK_OPTIONS: ReadonlyArray<{ id: ReaderBarLook; label: string }> = [
  { id: "page", label: "On the page" },
  { id: "band", label: "On a bar" },
];

/** The stored choice, or the default when none is stored. */
export function readerBarLook(stored: ReaderBarLook | undefined): ReaderBarLook {
  return stored ?? DEFAULT_READER_BAR_LOOK;
}
