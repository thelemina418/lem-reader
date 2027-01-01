// Issue #250 — the Error copy for a library save the browser's storage
// refused, pinned byte-for-byte (the pdf-copy.test.ts discipline).
import { expect, it } from "vitest";
import { STORAGE_SAVE_FAILED_COPY } from "../../src/ingestion/ingestCopy";

it("names the storage failure, says nothing was added, and gives a next step", () => {
  expect(STORAGE_SAVE_FAILED_COPY).toBe(
    "Keepbook couldn't save this in this browser's storage, so nothing was added. Freeing up space or using another browser may help.",
  );
});
