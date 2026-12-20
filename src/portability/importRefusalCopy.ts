// src/portability/importRefusalCopy.ts — the import refusal kinds → the
// locked calm .status copy (verbatim strings — the 09-06 e2e asserts the
// older lines; tests/unit/portability/import-refusal-copy.test.ts pins
// them). Never throws, never reveals internals: each line names what
// happened and confirms nothing was imported.
import { PDF_MAX_BYTES } from "../ingestion/types";
import { pdfSizeMb } from "../ingestion/ingestCopy";
import type { ImportRefusal } from "./ExportImportService";

export function importRefusalCopy(refusal: ImportRefusal): string {
  switch (refusal.kind) {
    case "not-a-zip":
      return "This file isn't a Keepbook bundle. Nothing was imported.";
    case "unsafe-entry":
      return "This bundle contains an unsafe file entry and can't be imported. Nothing was imported.";
    case "missing-entry":
      return `This bundle is incomplete — ${refusal.name} is missing. Nothing was imported.`;
    case "newer-schema-version":
      return "This bundle was exported by a newer Keepbook version. Please update Keepbook and try again.";
    case "invalid":
      return `This bundle contains ${refusal.issues.length} problems and can't be imported. Nothing was imported.`;
    case "corrupted":
      return `This bundle may be corrupted — ${refusal.failedBlocks.length} record types failed integrity checking. Nothing was imported.`;
    // Issue #235 (ADR 0028) — a newer build with a higher PDF cap made the
    // bundle; Keepbook is hosted, so reloading brings this tab up to date.
    case "kept-file-too-large":
      return `This bundle holds a ${pdfSizeMb(refusal.byteLength)} PDF, larger than this version of Keepbook accepts (${pdfSizeMb(PDF_MAX_BYTES)}). Reload Keepbook to update it, then try again. Nothing was imported.`;
  }
}
