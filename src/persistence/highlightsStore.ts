// src/persistence/highlightsStore.ts
// Persistence seam for durable highlight records (Phase 5 — ANNO-05/06/07,
// STATE-03/04/05). Mirrors src/persistence/locationStore.ts structure: one
// Zod-validated record per row, discriminated HighlightsLoadResult union on
// read, STATE-05 error classification via the shared errors.ts classifier.
//
// STATE-04 (validated/versioned records): every record loaded from Dexie
// passes through `HighlightRecordSchema.safeParse()` on the READ path. A
// SINGLE corrupt row is DROPPED (defensive — one bad row must not block the
// rest of the article's highlights, unlike locationStore's single-record
// corrupt→WipeConfirm). We never silently coerce a corrupt record into a
// valid offset.
//
// STATE-05 (recoverable error state): loadHighlights never throws — it
// returns a discriminated `HighlightsLoadResult` so the caller can route the
// reason to the existing StorageBanner (no new surface). Article reading
// never depends on Dexie (D2-13 — fixtures are bundled JSON); a total storage
// failure cannot block opening or reading an article, and highlights simply
// do not render until storage recovers.
//
// D5-01 (cross-revision re-attachment): highlights are looked up by articleId
// across ALL revisions via the `[articleId+revision]` compound-index range
// query (Pitfall 6 — array-form range query, NOT a plain articleId field
// query which would require a Dexie version bump per Pitfall 9). The stored
// TextQuoteSelector is re-resolved against the CURRENT revision's normalized
// text by the caller (Plan 05-03's useAnnotationState).
//
// D5-12 (cascade-delete): deleteHighlight runs a Dexie transaction deleting
// the highlight AND its note(s) atomically (Pitfall 10 — a highlight and its
// note are removed together). Issue #178: the highlight's note-write
// recovery draft joins the same transaction — every confirmed deletion path
// (the reader's inline delete confirmation, the no-note immediate delete, the review
// panel's Remove confirm) funnels through this ONE seam, while a cancelled
// or failed deletion never reaches it and keeps the draft.
import { db } from "./db";
import { HighlightRecordSchema } from "../content/schema";
import type { HighlightColor, HighlightRecord } from "../content/schema";
import { classifyStorageError } from "./errors";

/**
 * Discriminated result of loading highlights from Dexie.
 * - `ok: true`  → load succeeded; `highlights` may be empty (no highlights
 *                 saved yet for this article) but is always a valid array.
 * - `ok: false` → recovery routing required; `reason` selects the surface:
 *   - `"unavailable"`   → StorageBanner + read without highlights (D2-13)
 *   - `"corrupt"`       → (reserved — individual corrupt rows are dropped,
 *                         not surfaced as a load failure; this branch fires
 *                         only if safeParse fails en masse, which the
 *                         per-row drop policy makes unreachable in practice)
 *   - `"unupgradeable"` → StorageBanner (Dexie UpgradeError/VersionError)
 */
export type HighlightsLoadResult =
  | { ok: true; highlights: HighlightRecord[] }
  | { ok: false; reason: "unavailable" | "corrupt" | "unupgradeable" };

/**
 * Load ALL highlights for an articleId across revisions (D5-01). Never throws
 * (STATE-05). Uses the compound-index range query (Pitfall 6):
 *   db.highlights.where("[articleId+revision]")
 *     .between([articleId, 0], [articleId, Number.MAX_SAFE_INTEGER])
 *
 * Read path validates each row with `HighlightRecordSchema.safeParse()`.
 * Invalid rows are DROPPED (defensive — a single corrupt row does not block
 * the rest), so the returned array may be shorter than the persisted set.
 */
export async function loadHighlights(articleId: string): Promise<HighlightsLoadResult> {
  try {
    const rows = await db.highlights
      .where("[articleId+revision]")
      .between([articleId, 0], [articleId, Number.MAX_SAFE_INTEGER])
      .toArray();
    const valid: HighlightRecord[] = [];
    for (const row of rows) {
      const parsed = HighlightRecordSchema.safeParse(row);
      if (parsed.success) {
        valid.push(parsed.data);
      }
      // else: drop the corrupt row silently — STATE-04 says never coerce; we
      // do NOT route to WipeConfirm here (unlike the single-record settings/
      // location stores) because dropping one highlight among many is the
      // calm degradation that preserves the reader's other highlights.
    }
    return { ok: true, highlights: valid };
  } catch (e) {
    return { ok: false, reason: classifyStorageError(e) };
  }
}

/**
 * Save (upsert) a highlight. `h` is validated by construction (the only
 * producer is the annotation state hook, which builds the record from typed
 * article + selector fields); we do not re-parse on write. Throws propagate
 * to the caller (useAnnotationState), which classifies via errors.ts and
 * routes to StorageBanner — never to the reader.
 */
export async function saveHighlight(h: HighlightRecord): Promise<void> {
  await db.highlights.put(h);
}

/**
 * Delete a highlight AND cascade-delete its note(s) + note-write recovery
 * draft atomically (D5-12 / Pitfall 10). The Dexie transaction ensures all
 * three deletes commit together or roll back together — a highlight, its
 * note, and its recovery draft are always removed as a unit (issue #178:
 * only a CONFIRMED deletion discards the draft; a cancelled or failed one
 * never enters this transaction, so the draft survives for the highlight).
 *
 * Throws propagate to the caller for STATE-05 routing.
 */
export async function deleteHighlight(highlightId: string): Promise<void> {
  await db.transaction("rw", db.highlights, db.notes, db.noteDrafts, async () => {
    await db.highlights.delete(highlightId);
    await db.notes.where("highlightId").equals(highlightId).delete();
    await db.noteDrafts.delete(highlightId);
  });
}

/**
 * `setHighlightColor` — write the color state for one HighlightRecord by id
 * (issue #118; issue #196 adds the custom snapshot). `color` is the closed
 * named id (the fallback vocabulary); `customColor` is the strict-hex custom
 * snapshot — PASS UNDEFINED to clear it (a named pick on a custom-colored
 * highlight removes the override: direct color editing changes ONLY color).
 * Dexie's update semantics treat an undefined value as key DELETION, so the
 * cleared row matches the pre-#196 shape byte-for-byte (no null/undefined
 * residue). The fields are plain non-indexed row fields (no Dexie version
 * bump — the tags precedent), written through the highlights persistence
 * seam so every write path funnels through ONE module. Color picks are
 * discrete commit-per-change events (no debounce needed — the TagEntry
 * discipline); rapid picks are separate idempotent updates, last write wins.
 * Idempotent primary-key update; a non-existent id is a no-op (Dexie
 * `update` returns 0 rows updated; no throw). Throws propagate to the
 * caller (useAnnotationState) for STATE-05 routing.
 */
export async function setHighlightColor(
  highlightId: string,
  color: HighlightColor,
  customColor?: string,
): Promise<void> {
  await db.highlights.update(highlightId, { color, customColor });
}

/**
 * `loadAllHighlights` — Load EVERY persisted HighlightRecord in a single
 * `db.highlights.toArray()` read (Plan 09-02 — PORT-01 export side; RESEARCH
 * Pitfall 5: the export service must not N+1 the per-article loader above or
 * bypass STATE-04 validation with a raw read).
 *
 * Mirrors `loadAllLocations` (locationStore.ts L136-147) exactly: whole-store
 * toArray + per-row `HighlightRecordSchema.safeParse()` + silent corrupt-row
 * drop (STATE-04 says never coerce — one bad row must not block the reader's
 * export) + a plain-array return. This is the whole-library read contract —
 * deliberately NOT the per-article `HighlightsLoadResult` union.
 */
export async function loadAllHighlights(): Promise<HighlightRecord[]> {
  const rows = await db.highlights.toArray();
  const valid: HighlightRecord[] = [];
  for (const row of rows) {
    const parsed = HighlightRecordSchema.safeParse(row);
    if (parsed.success) {
      valid.push(parsed.data);
    }
    // else: drop the corrupt row silently — STATE-04 says never coerce.
  }
  return valid;
}
