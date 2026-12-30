// tests/unit/portability/bundle-schema.test.ts
// Plan 09-01 Task 2 (TDD RED → GREEN), extended by Plan 12-07 Task 1 and
// Plan 17-04 Task 1 — PORT-01/02 versioning hook truth. Locks the D9-04
// envelope shape: schemaVersion is the 1|2|3 UNION (the
// ReaderSettingsSchema precedent — v1/v2 rows hydrate, v4+ forward-rejects
// per D9-04; v3 carries reader-owned metadata overrides inside each
// article record since Phase 17, D17-12), books compose BookSchema
// optionally (absent on v1, always present on v2+ writes), all five record
// blocks compose the EXISTING schemas from src/content/schema.ts (no
// record shape re-declared), preferences are always present (D9-12), and
// fixtureIds carries only fixture ids (fixtures never serialize).
import { describe, expect, it } from "vitest";
import {
  ExportBundleSchema,
  BUNDLE_FILENAME,
  BUNDLE_WRITER_VERSION,
} from "../../../src/portability/bundle";
import { resolveAppVersion } from "../../../src/channel/channel";

// ── Fixture builders (schema-valid minimal records) ─────────────────────────

function sampleArticle() {
  return {
    id: "example-article",
    revision: 1,
    lang: "en",
    provenance: {
      title: "Example article",
      retrievedAt: "2026-08-01T00:00:00.000Z",
      originalHtmlHash: "sha256:deadbeef",
    },
    blocks: [
      {
        kind: "paragraph" as const,
        content: [{ text: "Example paragraph text.", marks: [] }],
      },
    ],
  };
}

function sampleLocation() {
  return {
    schemaVersion: 1 as const,
    articleId: "example-article",
    revision: 1,
    graphemeOffset: 0,
    savedAt: "2026-08-15T00:00:00.000Z",
  };
}

function sampleHighlight() {
  return {
    schemaVersion: 1 as const,
    id: "hl-1",
    articleId: "example-article",
    revision: 1,
    position: { start: 0, end: 7 },
    quote: { prefix: "", exact: "Example", suffix: " paragraph text." },
    createdAt: "2026-08-15T00:00:00.000Z",
  };
}

function sampleNote() {
  return {
    schemaVersion: 1 as const,
    id: "note-1",
    highlightId: "hl-1",
    text: "A reader note",
    updatedAt: "2026-08-15T00:00:00.000Z",
  };
}

/** A schema-valid Book row (Phase 12 — the 12-03 BookSchema contract). */
function sampleBook(overrides: Record<string, unknown> = {}) {
  return {
    id: "epub-000000000001",
    title: "The Synthetic Book",
    authors: ["Ada Author"],
    language: "en",
    chapterArticleIds: ["epub-000000000001-c00", "epub-000000000001-c01"],
    skippedChapterCount: 0,
    source: "epub-upload" as const,
    originalFileHash: "sha256:" + "c".repeat(64),
    addedAt: "2026-08-17T00:00:00.000Z",
    ...overrides,
  };
}

function samplePreferences() {
  return {
    schemaVersion: 2 as const,
    font: "serif" as const,
    size: 18 as const,
    measure: 64 as const,
    spacing: "comfortable" as const,
    theme: "paper" as const,
    appearance: "light" as const,
    readingMode: "paginated" as const,
  };
}

/** The valid v1 envelope: all five record blocks + fixtureIds (D9-04/D9-12). */
export function sampleBundle() {
  return {
    schemaVersion: 1 as const,
    exportedAt: "2026-08-15T12:00:00.000Z",
    appVersion: "0.1.0",
    articles: [sampleArticle()],
    locations: [sampleLocation()],
    highlights: [sampleHighlight()],
    notes: [sampleNote()],
    preferences: samplePreferences(),
    fixtureIds: ["some-fixture"],
  };
}

// ── The contract ─────────────────────────────────────────────────────────────

describe("ExportBundleSchema (D9-04 envelope)", () => {
  it("parses a v1 bundle with all five record blocks and fixtureIds", () => {
    const result = ExportBundleSchema.safeParse(sampleBundle());
    expect(result.success).toBe(true);
  });

  it("v1 regression (12-07): a v1 bundle carries NO books key and hydrates books to undefined", () => {
    const result = ExportBundleSchema.safeParse(sampleBundle());
    expect(result.success).toBe(true);
    if (result.success) {
      expect("books" in result.data).toBe(false);
      expect(result.data.books).toBeUndefined();
    }
  });

  it("parses a v2 bundle with a books array (the 12-07 write shape)", () => {
    const result = ExportBundleSchema.safeParse({
      ...sampleBundle(),
      schemaVersion: 2,
      books: [sampleBook()],
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.schemaVersion).toBe(2);
      expect(result.data.books).toHaveLength(1);
      expect(result.data.books?.[0]?.title).toBe("The Synthetic Book");
    }
  });

  it("parses a v2 bundle with books: [] (writers always emit the field)", () => {
    const result = ExportBundleSchema.safeParse({
      ...sampleBundle(),
      schemaVersion: 2,
      books: [],
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.books).toEqual([]);
    }
  });

  it("tolerates a books-less v2 envelope on read (optional field, version-independent)", () => {
    const result = ExportBundleSchema.safeParse({
      ...sampleBundle(),
      schemaVersion: 2,
    });
    expect(result.success).toBe(true);
  });

  it("v1 and v2 bundle fixtures parse exactly as before (union read — regression)", () => {
    const v1 = ExportBundleSchema.safeParse(sampleBundle());
    expect(v1.success).toBe(true);
    if (v1.success) {
      expect(v1.data.schemaVersion).toBe(1); // a v1 INPUT hydrates as v1
      expect("books" in v1.data).toBe(false);
    }
    const v2 = ExportBundleSchema.safeParse({
      ...sampleBundle(),
      schemaVersion: 2,
      books: [],
    });
    expect(v2.success).toBe(true);
    if (v2.success) {
      expect(v2.data.schemaVersion).toBe(2); // a v2 INPUT hydrates as v2
    }
  });

  it("rejects schemaVersion 10 (forward-compat gate — no silent partial import); v9 parses since issue #236", () => {
    // The union widened to 1|..|9 — the forward-compat gate moved to v10
    // (the 12-07/17-04/20-05/#37/#211/#236 version-bump assertion-update
    // precedent).
    const v9 = ExportBundleSchema.safeParse({
      ...sampleBundle(),
      schemaVersion: 9,
      subscriptions: [],
      starterRemoved: true,
    });
    expect(v9.success).toBe(true);
    const v10 = ExportBundleSchema.safeParse({
      ...sampleBundle(),
      schemaVersion: 10,
    });
    expect(v10.success).toBe(false);
  });

  // ── Spec #68 / issue #77: v12 — the corrections block ──────────────────

  const correctionsRecord = () => ({
    schemaVersion: 1 as const,
    articleId: sampleArticle().id,
    corrections: [
      {
        kind: "hide" as const,
        id: "hide-1",
        createdAt: "2026-11-27T10:00:00.000Z",
        target: {
          quote: { exact: "Share this", prefix: "", suffix: "" },
          kind: "paragraph" as const,
          depth: 0,
        },
      },
    ],
    updatedAt: "2026-11-27T10:00:00.000Z",
  });

  it("parses a v12 bundle with a corrections block, retaining each ordered record", () => {
    const result = ExportBundleSchema.safeParse({
      ...sampleBundle(),
      schemaVersion: 12,
      starterRemoved: true,
      corrections: [correctionsRecord()],
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.schemaVersion).toBe(12);
      expect(result.data.corrections).toEqual([correctionsRecord()]);
    }
  });

  it("an older bundle without a corrections block hydrates it to undefined", () => {
    const v11 = ExportBundleSchema.safeParse({
      ...sampleBundle(),
      schemaVersion: 11,
      starterRemoved: true,
    });
    expect(v11.success).toBe(true);
    if (v11.success) expect(v11.data.corrections).toBeUndefined();
  });

  // Spec #81 / issue #83 — the article schema gains the embed-card kind an
  // older build would reject, so writers emit 13 and older builds give their
  // calm "made by a newer version" refusal instead of a parse failure.
  it("parses a v13 bundle whose article holds an embed card", () => {
    const card = {
      kind: "embed-card",
      embedKind: "video",
      provider: { id: "youtube", name: "YouTube" },
      url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      capture: "not-captured",
    };
    const article = sampleArticle();
    const result = ExportBundleSchema.safeParse({
      ...sampleBundle(),
      schemaVersion: 13,
      starterRemoved: true,
      corrections: [],
      articles: [{ ...article, blocks: [...article.blocks, card] }],
    });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.articles[0]!.blocks.at(-1)).toEqual(card);
  });

  it("rejects a malformed corrections record (CorrectionsRecordSchema composition) and a version past the writers", () => {
    const bad = ExportBundleSchema.safeParse({
      ...sampleBundle(),
      schemaVersion: 12,
      starterRemoved: true,
      corrections: [{ ...correctionsRecord(), corrections: [{ kind: "rewrite" }] }],
    });
    expect(bad.success).toBe(false);
    const newer = ExportBundleSchema.safeParse({
      ...sampleBundle(),
      schemaVersion: BUNDLE_WRITER_VERSION + 1,
      starterRemoved: true,
    });
    expect(newer.success).toBe(false);
  });

  // Issue #144 — records gain an optional textId an older build would strip
  // at parse (breaking its manifest recompute), so writers emit 14 and older
  // builds refuse calmly as "made by a newer version".
  // Issue #169 moved the writer version to 15 (theme families), #171 to 16
  // (named custom themes), #208 to 17 (PDF books, heading renames), #234 to
  // 18 (kept PDFs and the Printed pages choices), #243 to 19 (the Library
  // name), #259 to 20 (completion rows' Mark unread stamp).
  it("writes v21 and keeps a record's textId through the parse", () => {
    expect(BUNDLE_WRITER_VERSION).toBe(21);
    const bundle = sampleBundle();
    const result = ExportBundleSchema.safeParse({
      ...bundle,
      schemaVersion: 14,
      starterRemoved: true,
      corrections: [],
      locations: bundle.locations.map((l) => ({ ...l, textId: "t1-abc" })),
      highlights: bundle.highlights.map((h) => ({ ...h, textId: "t1-abc" })),
    });
    expect(result.success).toBe(true);
    if (result.success) {
      for (const record of [...result.data.locations, ...result.data.highlights]) {
        expect(record.textId).toBe("t1-abc");
      }
    }
  });

  // ── Phase 17 (17-04 Task 1): v3 — overrides ride ArticleSchema ──────────

  it("parses a v3 bundle with an article carrying readerTitle/readerAuthor, retaining both (D17-12 — inside ArticleSchema, no separate block)", () => {
    const result = ExportBundleSchema.safeParse({
      ...sampleBundle(),
      schemaVersion: 3,
      articles: [{ ...sampleArticle(), readerTitle: "My Title", readerAuthor: "My Author" }],
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.schemaVersion).toBe(3);
      expect(result.data.articles[0]?.readerTitle).toBe("My Title");
      expect(result.data.articles[0]?.readerAuthor).toBe("My Author");
    }
  });

  it("rejects a v3 bundle whose article has an empty-string readerTitle (schema min(1) holds at the bundle boundary)", () => {
    const result = ExportBundleSchema.safeParse({
      ...sampleBundle(),
      schemaVersion: 3,
      articles: [{ ...sampleArticle(), readerTitle: "" }],
    });
    expect(result.success).toBe(false);
  });

  it("rejects a malformed book row inside a v2 bundle (BookSchema composition)", () => {
    const result = ExportBundleSchema.safeParse({
      ...sampleBundle(),
      schemaVersion: 2,
      books: [sampleBook({ source: "not-a-source" })],
    });
    expect(result.success).toBe(false);
  });

  it("rejects a bundle missing preferences (D9-12 — always present)", () => {
    const { preferences: _preferences, ...withoutPrefs } = sampleBundle();
    const result = ExportBundleSchema.safeParse(withoutPrefs);
    expect(result.success).toBe(false);
  });

  it("rejects a bundle missing fixtureIds", () => {
    const { fixtureIds: _fixtureIds, ...withoutFixtureIds } = sampleBundle();
    const result = ExportBundleSchema.safeParse(withoutFixtureIds);
    expect(result.success).toBe(false);
  });

  it("rejects a malformed exportedAt (non-datetime string)", () => {
    const result = ExportBundleSchema.safeParse({
      ...sampleBundle(),
      exportedAt: "not-a-datetime",
    });
    expect(result.success).toBe(false);
  });

  it("rejects an article row that violates ArticleSchema", () => {
    const result = ExportBundleSchema.safeParse({
      ...sampleBundle(),
      articles: [{ ...sampleArticle(), id: "NOT_A_VALID_SLUG" }],
    });
    expect(result.success).toBe(false);
  });
});

describe("bundle artifacts", () => {
  it("BUNDLE_FILENAME is the D9-01 locked zip name", () => {
    expect(BUNDLE_FILENAME).toBe("keepbook-bundle-v1.zip");
  });

  it('resolveAppVersion returns a non-empty string ("dev" under vitest — no define)', () => {
    const version = resolveAppVersion();
    expect(typeof version).toBe("string");
    expect(version.length).toBeGreaterThan(0);
    // vitest applies no __APP_VERSION__ define, so the typeof-guard path
    // must yield the diagnostic fallback (D9-04).
    expect(version).toBe("dev");
  });
});
