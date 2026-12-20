// tests/unit/reader/readingModeSwitch.test.ts
// Issue #257 — the Reading mode switch's offset ↔ DOM search. jsdom has no
// layout, so this pins only the structural half: an offset finds its text
// position (marks, chrome, measurement body and paginated slices
// included), offsets off the surface clamp to its edge, and a selection
// round-trips with its direction. Line heights are Playwright's
// (tests/e2e/pagination/reading-mode-switch.spec.ts).
import { beforeEach, describe, expect, it } from "vitest";
import { ArticleSchema } from "../../../src/content/schema";
import type { CanonicalArticle } from "../../../src/content/types";
import { domPointToGlobalOffset } from "../../../src/annotations/capture";
import {
  captureCarriedSelection,
  restoreCarriedSelection,
  surfacePointAt,
} from "../../../src/reader/readingModeSwitch";

const article: CanonicalArticle = ArticleSchema.parse({
  id: "mode-switch-test",
  revision: 1,
  lang: "en",
  provenance: {
    sourceUrl: "https://example.com/mode-switch",
    title: "Mode switch",
    retrievedAt: "2026-01-01T00:00:00Z",
    originalHtmlHash: "sha256:mode-switch",
  },
  blocks: [
    { kind: "paragraph", content: [{ text: "First paragraph here." }] },
    { kind: "paragraph", content: [{ text: "Second one, longer text." }] },
  ],
});
// normalizeText: "First paragraph here.\nSecond one, longer text."
const SECOND_START = "First paragraph here.".length + 1; // 22

function block(index: number, html: string, sliceStart?: number): HTMLElement {
  const el = document.createElement("p");
  el.setAttribute("data-block-index", String(index));
  if (sliceStart !== undefined) el.setAttribute("data-block-grapheme-start", String(sliceStart));
  el.innerHTML = html;
  return el;
}

function mount(...children: HTMLElement[]): HTMLElement {
  const root = document.createElement("article");
  for (const child of children) root.appendChild(child);
  document.body.appendChild(root);
  return root;
}

beforeEach(() => {
  window.getSelection()?.removeAllRanges();
  document.body.innerHTML = "";
});

describe("surfacePointAt", () => {
  it("finds the text position holding an offset, across marks and blocks", () => {
    const root = mount(
      block(0, "First <mark>paragraph</mark> here."),
      block(1, "Second one, longer text."),
    );
    for (const offset of [0, 3, 6, 10, 15, 21, SECOND_START, SECOND_START + 7]) {
      const point = surfacePointAt(article, root, offset)!;
      expect(point.globalOffset).toBe(offset);
      expect(domPointToGlobalOffset(article, root, point.node, point.offset)).toBe(offset);
    }
  });

  it("never lands in the hidden measurement body", () => {
    const measurement = document.createElement("div");
    measurement.className = "article-body-measurement";
    measurement.appendChild(block(1, "Second one, longer text."));
    const root = mount(block(0, "First paragraph here."), measurement);
    const point = surfacePointAt(article, root, SECOND_START + 3)!;
    expect(measurement.contains(point.node)).toBe(false);
    // The live surface ends with block 0: the offset clamps to its end.
    expect(point.globalOffset).toBe(21);
  });

  it("clamps offsets outside a page's slice to the page's edges", () => {
    // A page showing "longer text." — the tail slice of block 1.
    const sliceStart = "Second one, ".length;
    const root = mount(block(1, "longer text.", sliceStart));
    expect(surfacePointAt(article, root, 2)!.globalOffset).toBe(SECOND_START + sliceStart);
    expect(surfacePointAt(article, root, SECOND_START + sliceStart + 3)!.globalOffset).toBe(
      SECOND_START + sliceStart + 3,
    );
    expect(surfacePointAt(article, root, 10_000)!.globalOffset).toBe(
      SECOND_START + "Second one, longer text.".length,
    );
  });

  it("returns null when the surface renders no reader text", () => {
    const root = mount();
    root.appendChild(document.createTextNode("chrome only"));
    expect(surfacePointAt(article, root, 3)).toBeNull();
  });
});

describe("captureCarriedSelection / restoreCarriedSelection", () => {
  it("carries a backwards selection across a re-render, direction kept", () => {
    const first = mount(block(0, "First paragraph here."), block(1, "Second one, longer text."));
    const second = first.querySelector('[data-block-index="1"]')!.firstChild as Text;
    const opening = first.querySelector('[data-block-index="0"]')!.firstChild as Text;
    // Anchor in block 1, focus back in block 0 (a backwards drag).
    window.getSelection()!.setBaseAndExtent(second, 6, opening, 6);
    const carried = captureCarriedSelection(article, first)!;
    expect(carried).toEqual({ anchor: SECOND_START + 6, focus: 6 });

    // The other layout: the same text, split differently.
    document.body.innerHTML = "";
    window.getSelection()!.removeAllRanges();
    const other = mount(
      block(0, "First <em>paragraph</em> here."),
      block(1, "Second one, longer text."),
    );
    expect(restoreCarriedSelection(article, other, carried)).toEqual(carried);
    const selection = window.getSelection()!;
    expect(selection.toString().replace(/\s+/g, " ")).toBe("paragraph here.Second");
    expect(
      domPointToGlobalOffset(article, other, selection.anchorNode!, selection.anchorOffset),
    ).toBe(SECOND_START + 6);
    expect(
      domPointToGlobalOffset(article, other, selection.focusNode!, selection.focusOffset),
    ).toBe(6);
  });

  it("carries nothing for a collapsed selection or one outside the surface", () => {
    const root = mount(block(0, "First paragraph here."));
    const text = root.firstChild!.firstChild as Text;
    window.getSelection()!.setBaseAndExtent(text, 3, text, 3);
    expect(captureCarriedSelection(article, root)).toBeNull();
    const outside = document.createElement("p");
    outside.textContent = "Chrome text";
    document.body.appendChild(outside);
    window.getSelection()!.setBaseAndExtent(outside.firstChild!, 0, outside.firstChild!, 5);
    expect(captureCarriedSelection(article, root)).toBeNull();
  });
});
