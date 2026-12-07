// Issue #144 — a record exported before the textId stamp takes the text
// identity of the article it travelled with, so on a device whose copy of
// that address differs it is never trusted directly.
import { describe, expect, it } from "vitest";
import type { z } from "zod";
import { ArticleSchema, type CanonicalArticle } from "../../../src/content/schema";
import { textIdOf } from "../../../src/content/sameText";
import { ExportBundleSchema, type ExportBundle } from "../../../src/portability/bundle";
import { stampLegacyTextIds } from "../../../src/portability/legacyTextIds";

function article(id: string, revision: number, words: string): CanonicalArticle {
  return ArticleSchema.parse({
    id,
    revision,
    lang: "en",
    provenance: {
      title: id,
      retrievedAt: "2026-12-01T00:00:00.000Z",
      originalHtmlHash: "0".repeat(64),
    },
    blocks: [{ kind: "paragraph", content: [{ text: words }] }],
  });
}

function location(articleId: string, revision: number, textId?: string) {
  return {
    schemaVersion: 1 as const,
    articleId,
    revision,
    graphemeOffset: 4,
    savedAt: "2026-12-01T00:00:00.000Z",
    ...(textId === undefined ? {} : { textId }),
  };
}

function highlight(articleId: string, revision: number) {
  return {
    schemaVersion: 1 as const,
    id: `h-${articleId}-${revision}`,
    articleId,
    revision,
    position: { start: 0, end: 4 },
    quote: { prefix: "", exact: "Some", suffix: "" },
    createdAt: "2026-12-01T00:00:00.000Z",
  };
}

function bundle(parts: Partial<z.input<typeof ExportBundleSchema>>): ExportBundle {
  return ExportBundleSchema.parse({
    schemaVersion: 13,
    exportedAt: "2026-12-01T00:00:00.000Z",
    appVersion: "test",
    articles: [],
    locations: [],
    highlights: [],
    notes: [],
    preferences: {
      schemaVersion: 2,
      font: "serif",
      size: 18,
      measure: 58,
      spacing: "comfortable",
      theme: "paper",
      appearance: "light",
      readingMode: "paginated",
    },
    fixtureIds: [],
    starterRemoved: false,
    ...parts,
  });
}

describe("stampLegacyTextIds", () => {
  const saved = article("post", 2, "Some words as this device saved them.");

  it("stamps a legacy record at its article's revision with that article's textId", () => {
    const out = stampLegacyTextIds(
      bundle({
        articles: [saved],
        locations: [location("post", 2)],
        highlights: [highlight("post", 2)],
      }),
    );
    expect(out.locations[0]!.textId).toBe(textIdOf(saved));
    expect(out.highlights[0]!.textId).toBe(textIdOf(saved));
  });

  it("keeps a record's own textId", () => {
    const out = stampLegacyTextIds(
      bundle({ articles: [saved], locations: [location("post", 2, "t-already")] }),
    );
    expect(out.locations[0]!.textId).toBe("t-already");
  });

  it("leaves a record whose text isn't in the bundle: another revision, or no article", () => {
    const out = stampLegacyTextIds(
      bundle({
        articles: [saved],
        locations: [location("post", 1), location("elsewhere", 1)],
      }),
    );
    expect(out.locations.map((l) => l.textId)).toEqual([undefined, undefined]);
  });
});
