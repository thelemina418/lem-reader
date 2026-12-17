// tests/unit/reader/blockStepping.test.ts
// Issue #211 — the Block stepping model (CONTEXT.md "Block stepping"): the
// stop list and each stop's exact text range, hidden blocks skipped, the
// rendered-page alignment (split blocks and continuations), and stepping
// across a page edge (a split block's rest is a landing — issue #218). Layout truth (focus, scrolling, the marker) lives in
// tests/e2e/reader/block-stepping.spec.ts.
// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { Block, CanonicalArticle } from "../../../src/content/types";
import { ArticleSchema } from "../../../src/content/schema";
import { articleGraphemeIndex } from "../../../src/content/normalizeText";
import { applyCorrections, blockCorrection } from "../../../src/content/corrections/engine";
import {
  landingIndex,
  renderedStops,
  steppableStops,
  stepOutcome,
  stopAtOffset,
  stopModel,
  type BlockStop,
  type RenderedStop,
} from "../../../src/reader/blockStepping";

const run = (text: string) => ({ text, marks: [] });
const p = (text: string): Block => ({ kind: "paragraph", content: [run(text)] });
const h = (text: string): Block => ({ kind: "heading", level: 2, content: [run(text)] });

const makeArticle = (blocks: Block[]): CanonicalArticle =>
  ArticleSchema.parse({
    id: "stepping-article",
    revision: 1,
    lang: "en",
    provenance: {
      sourceUrl: "https://example.com/stepping",
      title: "Stepping",
      retrievedAt: "2026-12-15T00:00:00Z",
      originalHtmlHash: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    },
    blocks,
    footnotes: [],
  });

const textOf = (article: CanonicalArticle, stop: BlockStop) =>
  articleGraphemeIndex(article).clusters.slice(stop.start, stop.end).join("");

const rich = () =>
  makeArticle([
    h("Harbour"),
    p("The ferry leaves at dawn."),
    {
      kind: "blockquote",
      children: [p("First quoted line."), p("Second quoted line.")],
    },
    {
      kind: "bulleted-list",
      items: [
        { content: [p("Rope")] },
        { content: [p("Lantern"), p("with oil")] },
        {
          content: [
            p("Charts"),
            { kind: "numbered-list", start: 1, items: [{ content: [p("North")] }] },
          ],
        },
      ],
    },
    { kind: "code-block", source: "tie(knot)" },
    { kind: "figure", alt: "A gull", caption: [run("Gull over the pier")] },
    { kind: "figure", alt: "No caption here", caption: [] },
    { kind: "unsupported", originalKind: "video", plainDescription: "A video." },
    p("The far shore."),
  ]);

describe("the stop list", () => {
  it("stops at every text block, list item, quotation paragraph, code block and caption", () => {
    const article = rich();
    const { stops } = stopModel(article);
    expect(stops.map((s) => textOf(article, s))).toEqual([
      "Harbour",
      "The ferry leaves at dawn.",
      "First quoted line.",
      "Second quoted line.",
      "Rope",
      // A list item is one stop over its whole text.
      "Lantern\nwith oil",
      // An item holding a nested list stops at its own text, then each
      // nested item.
      "Charts",
      "North",
      "tie(knot)",
      // A captioned figure stops at its caption (never the alt).
      "Gull over the pier",
      // The uncaptioned figure and the unsupported notice are no stops.
      "The far shore.",
    ]);
    expect(stops.find((s) => textOf(article, s) === "tie(knot)")?.spoken).toBe(false);
    expect(new Set(stops.map((s) => s.key)).size).toBe(stops.length);
  });

  it("finds the stop at a spoken offset (or the next one after a gap)", () => {
    const article = rich();
    const model = stopModel(article);
    const ferry = model.stops[1]!;
    expect(stopAtOffset(model, ferry.start + 3)?.key).toBe(ferry.key);
    // The separator just past a stop belongs to the next stop.
    expect(stopAtOffset(model, ferry.end)?.key).toBe(model.stops[2]!.key);
    expect(stopAtOffset(model, 10_000)).toBeNull();
  });

  it("skips hidden blocks: a hidden paragraph is no stop", () => {
    const original = makeArticle([p("Keep one."), p("Hide me."), p("Keep two.")]);
    const result = applyCorrections(original, []);
    const hide = blockCorrection("hide", result, result.view.blocks[1]!, {
      id: "c-1",
      createdAt: "2026-12-15T10:00:00.000Z",
    })!;
    const reading = applyCorrections(original, [hide]).article;
    expect(stopModel(reading).stops.map((s) => textOf(reading, s))).toEqual([
      "Keep one.",
      "Keep two.",
    ]);
  });
});

describe("the rendered surface", () => {
  it("aligns rendered leaves with stops, scrolling (whole blocks)", () => {
    const article = rich();
    const root = document.createElement("article");
    root.innerHTML = `
      <div class="article-body-measurement"><p data-block-index="1">The ferry leaves at dawn.</p></div>
      <h2 data-block-index="0">Harbour</h2>
      <p data-block-index="1">The ferry leaves at dawn.</p>
      <blockquote data-block-index="2"><p>First quoted line.</p><p>Second quoted line.</p></blockquote>
      <ul data-block-index="3">
        <li><p>Rope</p></li>
        <li><p>Lantern</p><p>with oil</p></li>
        <li><p>Charts</p><ol start="1"><li><p>North</p></li></ol></li>
      </ul>
      <pre data-block-index="4"><code>tie(knot)</code></pre>
      <figure data-block-index="5"><img alt="A gull"><figcaption>Gull over the pier</figcaption></figure>
      <figure data-block-index="6"><img alt="No caption here"></figure>
      <div data-block-index="7" class="disclosure"><details><summary>x</summary></details></div>
      <p data-block-index="8">The far shore.</p>`;
    const rendered = renderedStops(root, stopModel(article));
    // The measurement body's duplicate is never a stop.
    expect(rendered.map((r) => r.el.textContent)).toEqual([
      "Harbour",
      "The ferry leaves at dawn.",
      "First quoted line.",
      "Second quoted line.",
      "Rope",
      "Lanternwith oil",
      "Charts",
      "North",
      "tie(knot)",
      "Gull over the pier",
      "The far shore.",
    ]);
    expect(rendered.map((r) => r.stop.key)).toEqual(stopModel(article).stops.map((s) => s.key));
    expect(rendered.some((r) => r.continuation)).toBe(false);
    expect(rendered[5]!.el.tagName).toBe("LI");
  });

  it("marks the head of a split block as a continuation in pages", () => {
    const article = makeArticle([
      p("Alpha paragraph that runs long."),
      {
        kind: "bulleted-list",
        items: [{ content: [p("One")] }, { content: [p("Two")] }, { content: [p("Three")] }],
      },
    ]);
    const model = stopModel(article);
    // Page 2 starts mid-paragraph, then the whole list.
    const page2 = document.createElement("section");
    page2.className = "page-fragment";
    page2.innerHTML = `
      <p data-block-index="0" data-block-grapheme-start="6">paragraph that runs long.</p>
      <ul data-block-index="1" data-block-grapheme-start="0"><li><p>One</p></li><li><p>Two</p></li><li><p>Three</p></li></ul>`;
    const r2 = renderedStops(page2, model);
    expect(r2.map((r) => [r.stop.key, r.continuation])).toEqual([
      ["0.0", true],
      ["1.0", false],
      ["1.1", false],
      ["1.2", false],
    ]);
    // A list split mid-item ("Two" started on the previous page): the
    // fragment renders items Two (continued) and Three.
    const page3 = document.createElement("section");
    page3.innerHTML = `<ul data-block-index="1" data-block-grapheme-start="5"><li><p>o</p></li><li><p>Three</p></li></ul>`;
    const r3 = renderedStops(page3, model);
    expect(r3.map((r) => [r.stop.key, r.continuation])).toEqual([
      ["1.1", true],
      ["1.2", false],
    ]);
    // A list split exactly between items: no continuation.
    const page4 = document.createElement("section");
    page4.innerHTML = `<ul data-block-index="1" data-block-grapheme-start="8"><li><p>Three</p></li></ul>`;
    expect(renderedStops(page4, model).map((r) => [r.stop.key, r.continuation])).toEqual([
      ["1.2", false],
    ]);
  });
});

describe("stepping and page-edge crossing", () => {
  const fake = (key: string, opts: { continuation?: boolean; spoken?: boolean } = {}) =>
    ({
      stop: { key, blockIndex: 0, leaf: 0, spoken: opts.spoken ?? true, start: 0, end: 1 },
      el: document.createElement("p"),
      continuation: opts.continuation ?? false,
    }) satisfies RenderedStop;

  it("moves within the page, and past its edges asks for a page turn", () => {
    const page = [fake("a"), fake("b"), fake("c")];
    expect(stepOutcome(page, "a", 1, true)).toEqual({ kind: "move", index: 1 });
    expect(stepOutcome(page, "b", -1, true)).toEqual({ kind: "move", index: 0 });
    expect(stepOutcome(page, "c", 1, true)).toEqual({ kind: "turn", direction: 1 });
    expect(stepOutcome(page, "a", -1, true)).toEqual({ kind: "turn", direction: -1 });
    // Scrolling has no page edge: the reading's ends stay put.
    expect(stepOutcome(page, "c", 1, false)).toEqual({ kind: "stay" });
    expect(stepOutcome(page, "a", -1, false)).toEqual({ kind: "stay" });
    // A current block that is not among the stops is the caller's pick-up.
    expect(stepOutcome(page, "zz", 1, true)).toEqual({ kind: "stay" });
  });

  it("lands forward on the rest of the stop just left, then on the first stop that starts", () => {
    // Issue #218: the new page opens with the continuation of the stop just
    // left — the same stop (same key), shown on this page too.
    const next = steppableStops([fake("p", { continuation: true }), fake("q"), fake("r")], {
      paginated: true,
      spokenOnly: false,
    });
    expect(next.map((r) => [r.stop.key, r.continuation])).toEqual([
      ["p", true],
      ["q", false],
      ["r", false],
    ]);
    const landed = landingIndex(next, 1)!;
    expect(next[landed]!.stop.key).toBe("p");
    expect(next[landed]!.continuation).toBe(true);
    // The next step moves on to the first stop that starts on this page.
    expect(stepOutcome(next, "p", 1, true)).toEqual({ kind: "move", index: 1 });
    expect(next[1]!.stop.key).toBe("q");
  });

  it("a backward step from the rest turns back and lands on the previous page's last stop", () => {
    const here = steppableStops([fake("p", { continuation: true }), fake("q")], {
      paginated: true,
      spokenOnly: false,
    });
    expect(stepOutcome(here, "p", -1, true)).toEqual({ kind: "turn", direction: -1 });
    // The previous page ends with the start of that same stop.
    const previous = steppableStops([fake("n"), fake("o"), fake("p")], {
      paginated: true,
      spokenOnly: false,
    });
    const landed = previous[landingIndex(previous, -1)!]!;
    expect([landed.stop.key, landed.continuation]).toEqual(["p", false]);
    expect(landingIndex([], 1)).toBeNull();
  });

  it("while read-aloud is on, the rest of a split stop is passed over", () => {
    const next = steppableStops([fake("p", { continuation: true }), fake("q"), fake("r")], {
      paginated: true,
      spokenOnly: true,
    });
    expect(next.map((r) => r.stop.key)).toEqual(["q", "r"]);
    expect(next[landingIndex(next, 1)!]!.stop.key).toBe("q");
    // Unless the page holds nothing else: stepping never strands.
    const only = steppableStops([fake("p", { continuation: true })], {
      paginated: true,
      spokenOnly: true,
    });
    expect(only.map((r) => r.stop.key)).toEqual(["p"]);
  });

  it("a page holding only a continuation offers it, so stepping never strands", () => {
    const only = steppableStops([fake("p", { continuation: true })], {
      paginated: true,
      spokenOnly: false,
    });
    expect(only.map((r) => r.stop.key)).toEqual(["p"]);
    expect(stepOutcome(only, "p", 1, true)).toEqual({ kind: "turn", direction: 1 });
  });

  it("scrolling keeps every rendered stop; read-aloud passes over code", () => {
    const all = [fake("a"), fake("code", { spoken: false }), fake("b")];
    expect(
      steppableStops(all, { paginated: false, spokenOnly: false }).map((r) => r.stop.key),
    ).toEqual(["a", "code", "b"]);
    expect(
      steppableStops(all, { paginated: false, spokenOnly: true }).map((r) => r.stop.key),
    ).toEqual(["a", "b"]);
  });
});
