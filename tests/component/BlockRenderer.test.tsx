// tests/component/BlockRenderer.test.tsx
// Per-kind native-element assertions for the recursive semantic renderer
// (DOC-02 reading order, DOC-06 unsupported disclosure). Queries use role /
// visible text / container.querySelector only — RTL convention. jsdom is NOT
// authoritative for layout, but native-element tag assertions ARE valid here
// (the renderer's contract is "emit native element X for block kind Y").
import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { UnsupportedNoticeActionsContext } from "../../src/content/render/UnsupportedNoticeActionsContext";
import { BlockView, ArticleBody } from "../../src/content/render/BlockRenderer";
import { InertInteractionContext } from "../../src/content/render/InlineRenderer";
import type { Block, CanonicalArticle } from "../../src/content/types";
import { articleGraphemeIndex } from "../../src/content/normalizeText";
import { deriveWorkStructure } from "../../src/content/structure";

// ── Minimal block builders (typed against the frozen schema from Plan 01) ───

const heading = (level: 1 | 2 | 3 | 4 | 5 | 6, text: string): Block => ({
  kind: "heading",
  level,
  content: [{ text, marks: [] }],
});

const paragraph = (text: string): Block => ({
  kind: "paragraph",
  content: [{ text, marks: [] }],
});

const blockquote = (children: Block[]): Block => ({
  kind: "blockquote",
  children,
});

const bulletedList = (items: string[]): Block => ({
  kind: "bulleted-list",
  items: items.map((text) => ({ content: [paragraph(text)] })),
});

const numberedList = (items: string[], start = 1): Block => ({
  kind: "numbered-list",
  start,
  items: items.map((text) => ({ content: [paragraph(text)] })),
});

const figure = (alt: string, src: string, caption?: string): Block => ({
  kind: "figure",
  alt,
  src,
  caption: caption ? [{ text: caption, marks: [] }] : [],
});

const codeBlock = (source: string, language?: string): Block => ({
  kind: "code-block",
  source,
  ...(language ? { language } : {}),
});

const footnoteRef = (n: number, marker: string): Block => ({
  kind: "footnote-reference",
  footnoteId: `fn-${n}`,
  marker,
});

const unsupported = (plainDescription: string, originalKind = "embedded-video"): Block => ({
  kind: "unsupported",
  originalKind,
  plainDescription,
});

const article = (
  blocks: Block[],
  footnotes: CanonicalArticle["footnotes"] = [],
): CanonicalArticle => ({
  id: "test-article",
  revision: 1,
  lang: "en",
  provenance: {
    sourceUrl: "https://example.com/test",
    title: "Test Article",
    retrievedAt: "2026-07-28T00:00:00Z",
    originalHtmlHash: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  },
  blocks,
  footnotes,
});

describe("ArticleBody scrolling assignment bounds", () => {
  it("includes footnotes only in the final chapter and keeps canonical highlights", () => {
    const work = article(
      [heading(2, "First"), paragraph("First body."), heading(2, "Last"), paragraph("Last body.")],
      [{ id: "fn-1", content: [{ text: "Footnote body.", marks: [] }] }],
    );
    const chapters = deriveWorkStructure(work)!.destinations.filter((d) => d.kind === "chapter");
    const { rerender } = render(<ArticleBody article={work} contentRange={chapters[0]} />);
    expect(screen.queryByRole("heading", { name: "Last" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Footnotes" })).toBeNull();
    const start = articleGraphemeIndex(work).blockStartOffsets[3]!;
    rerender(
      <ArticleBody
        article={work}
        contentRange={chapters[1]}
        highlights={[
          {
            id: "assigned-highlight",
            position: { start, end: start + 4 },
            hasNote: false,
            status: "confident",
          },
        ]}
      />,
    );
    expect(screen.queryByRole("heading", { name: "First" })).toBeNull();
    expect(screen.getByRole("region", { name: "Footnotes" })).toHaveTextContent("Footnote body.");
    expect(
      document.querySelector('mark[data-highlight-id="assigned-highlight"]'),
    ).toHaveTextContent("Last");
  });

  it("clips intra-block bounds without rebasing highlights or source offsets", () => {
    const work = article([paragraph("Before"), paragraph("alpha beta gamma")]);
    const start = articleGraphemeIndex(work).blockStartOffsets[1]! + 6;
    const { container } = render(
      <ArticleBody
        article={work}
        contentRange={{
          id: "ch-1.6",
          kind: "chapter",
          title: "Excerpt",
          titleSource: "heading",
          startBlock: 1,
          endBlock: 2,
          startGrapheme: 6,
          endGrapheme: 10,
          startOffset: start,
          endOffset: start + 4,
        }}
        highlights={[
          {
            id: "clipped-highlight",
            position: { start, end: start + 4 },
            hasNote: false,
            status: "confident",
          },
        ]}
      />,
    );
    expect(container.textContent).toBe("beta");
    expect(container.querySelector('[data-block-index="1"]')).toHaveAttribute(
      "data-source-start",
      String(start),
    );
    expect(
      container.querySelector('mark[data-highlight-id="clipped-highlight"]'),
    ).toHaveTextContent("beta");
  });
});

// ── Tests ───────────────────────────────────────────────────────────────────

describe("BlockView — per-kind native element (DOC-02)", () => {
  it("renders a level-1 heading as <h1>", () => {
    const { container } = render(<BlockView block={heading(1, "Title")} />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Title");
    expect(container.querySelector("h1")).not.toBeNull();
  });

  it("renders a level-3 heading as <h3>", () => {
    const { container } = render(<BlockView block={heading(3, "Subsection")} />);
    expect(screen.getByRole("heading", { level: 3 })).toHaveTextContent("Subsection");
    expect(container.querySelector("h3")).not.toBeNull();
  });

  it("renders a paragraph as <p>", () => {
    const { container } = render(<BlockView block={paragraph("Body text.")} />);
    expect(container.querySelector("p")).not.toBeNull();
    expect(container.querySelector("p")).toHaveTextContent("Body text.");
  });

  it("renders a blockquote as <blockquote>", () => {
    const { container } = render(<BlockView block={blockquote([paragraph("Quoted.")])} />);
    const bq = container.querySelector("blockquote");
    expect(bq).not.toBeNull();
    expect(bq?.querySelector("p")).toHaveTextContent("Quoted.");
  });

  it("renders a bulleted-list as <ul> with <li> children", () => {
    const { container } = render(<BlockView block={bulletedList(["one", "two"])} />);
    const ul = container.querySelector("ul");
    expect(ul).not.toBeNull();
    const items = ul?.querySelectorAll("li");
    expect(items?.length).toBe(2);
    expect(ul).toHaveTextContent("one");
    expect(ul).toHaveTextContent("two");
  });

  it("renders a numbered-list as <ol> with a matching start attribute", () => {
    const { container } = render(<BlockView block={numberedList(["a", "b"], 3)} />);
    const ol = container.querySelector("ol");
    expect(ol).not.toBeNull();
    expect(ol?.getAttribute("start")).toBe("3");
    expect(ol?.querySelectorAll("li").length).toBe(2);
  });

  // Phase 20 (20-04, UI-SPEC §Regression Targets deliberate change #1):
  // a legacy remote-src figure renders the PLACEHOLDER — never a live
  // remote <img> fetch (IMG-03 by construction; D20-14 one surface).
  it("renders a legacy remote-src figure as the placeholder with visible alt + figcaption (no img element)", () => {
    const { container } = render(
      <BlockView block={figure("alt text", "https://example.com/i.png", "A caption")} />,
    );
    const fig = container.querySelector("figure");
    expect(fig).not.toBeNull();
    // NO img is emitted for a non-asset src — the render branch is gated on
    // the resolved object URL only.
    expect(fig?.querySelector("img")).toBeNull();
    const placeholder = fig?.querySelector(".figure-placeholder");
    expect(placeholder).not.toBeNull();
    // Alt text is the VISIBLE recoverable content in placeholder states
    // (D20-06); the glyph is aria-hidden decoration.
    expect(placeholder).toHaveTextContent("alt text");
    expect(placeholder?.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    expect(fig?.querySelector("figcaption")).toHaveTextContent("A caption");
  });

  it("renders the Image unavailable. note when a placeholder figure has empty alt", () => {
    const { container } = render(<BlockView block={figure("", "https://example.com/i.png")} />);
    const placeholder = container.querySelector(".figure-placeholder");
    expect(placeholder).not.toBeNull();
    // Verbatim UI-SPEC copy — the note NEVER replaces non-empty alt.
    expect(placeholder).toHaveTextContent("Image unavailable.");
  });

  it("renders a figure without a figcaption when caption is empty", () => {
    const { container } = render(<BlockView block={figure("alt", "https://example.com/i.png")} />);
    expect(container.querySelector("figure")).not.toBeNull();
    expect(container.querySelector("figcaption")).toBeNull();
  });

  it("renders a code-block as <pre><code> with verbatim source (Pitfall 6)", () => {
    const source = 'const x = "hi";\nconsole.log(x);';
    const { container } = render(<BlockView block={codeBlock(source, "ts")} />);
    const code = container.querySelector("pre > code");
    expect(code).not.toBeNull();
    // Read raw textContent — toHaveTextContent normalizes whitespace and would
    // hide verbatim-preservation regressions (Pitfall 2 / D-05 code-block rule).
    expect(code?.textContent).toBe(source);
  });

  it("renders a footnote-reference as <sup><a id=fn-ref-N href=#fn-N> (Pitfall 4 fix)", () => {
    const { container } = render(<BlockView block={footnoteRef(1, "[1]")} />);
    const anchor = container.querySelector("sup > a");
    expect(anchor).not.toBeNull();
    expect(anchor?.getAttribute("id")).toBe("fn-ref-1");
    expect(anchor?.getAttribute("href")).toBe("#fn-1");
    expect(anchor).toHaveTextContent("[1]");
  });

  it("renders an unsupported block as an inline <details> disclosure (DOC-06)", () => {
    render(<BlockView block={unsupported("An embedded video near the third section")} />);
    // <details> exposes the implicit "group" role.
    expect(screen.getByRole("group")).not.toBeNull();
    expect(
      screen.getByText(/Some content from the original article isn't supported yet/),
    ).not.toBeNull();
    expect(screen.getByText("An embedded video near the third section")).not.toBeNull();
  });
});

describe("Hide this notice (#124)", () => {
  const notice = unsupported("An embedded video near the third section");

  it("offers Hide beside the collapsed notice while reading, and hides that block", async () => {
    const hide = vi.fn();
    render(
      <UnsupportedNoticeActionsContext.Provider value={{ canHide: () => true, hide }}>
        <BlockView block={notice} />
      </UnsupportedNoticeActionsContext.Provider>,
    );
    const group = screen.getByRole("group");
    // Never expanded: the control sits outside the <details>, not in <summary>.
    expect(group).not.toHaveAttribute("open");
    const button = screen.getByRole("button", { name: "Hide this notice" });
    expect(button).toHaveTextContent("Hide");
    expect(group.contains(button)).toBe(false);
    button.focus();
    await userEvent.keyboard("{Enter}");
    expect(hide).toHaveBeenCalledWith(notice);
  });

  it("offers nothing when the hide isn't available, outside reading, or in the Correction view", () => {
    const { unmount } = render(
      <UnsupportedNoticeActionsContext.Provider value={{ canHide: () => false, hide: vi.fn() }}>
        <BlockView block={notice} />
      </UnsupportedNoticeActionsContext.Provider>,
    );
    expect(screen.queryByRole("button", { name: "Hide this notice", hidden: true })).toBeNull();
    unmount();
    const outside = render(<BlockView block={notice} />);
    expect(screen.queryByRole("button", { name: "Hide this notice", hidden: true })).toBeNull();
    outside.unmount();
    render(
      <InertInteractionContext.Provider value={true}>
        <UnsupportedNoticeActionsContext.Provider value={{ canHide: () => true, hide: vi.fn() }}>
          <BlockView block={notice} />
        </UnsupportedNoticeActionsContext.Provider>
      </InertInteractionContext.Provider>,
    );
    expect(screen.queryByRole("button", { name: "Hide this notice", hidden: true })).toBeNull();
  });

  it("never offers it on prose", () => {
    render(
      <UnsupportedNoticeActionsContext.Provider value={{ canHide: () => true, hide: vi.fn() }}>
        <BlockView block={paragraph("Ordinary prose.")} />
      </UnsupportedNoticeActionsContext.Provider>,
    );
    expect(screen.queryByRole("button", { hidden: true })).toBeNull();
  });
});

describe("ArticleBody — footnotes region + reading order (DOC-02)", () => {
  it("renders a Footnotes region when the article has footnotes", () => {
    render(
      <ArticleBody
        article={article(
          [paragraph("Body.")],
          [{ id: "fn-1", content: [{ text: "A footnote body.", marks: [] }] }],
        )}
      />,
    );
    const region = screen.getByRole("region", { name: "Footnotes" });
    expect(region).not.toBeNull();
    const li = region.querySelector("ol > li#fn-1");
    expect(li).not.toBeNull();
    expect(li).toHaveTextContent("A footnote body.");
  });

  it("renders a back-link anchor to the reference inside each footnote <li> (Gap 3)", () => {
    const { container } = render(
      <ArticleBody
        article={article(
          [paragraph("Body."), { kind: "footnote-reference", footnoteId: "fn-1", marker: "1" }],
          [{ id: "fn-1", content: [{ text: "A footnote body.", marks: [] }] }],
        )}
      />,
    );
    // (Issue #60: only a note something references gets a return.)
    // The new back-link lives inside the footnote <li> and targets the
    // reference anchor's id (rendered by the footnote-reference BlockView),
    // with an accessible name describing its purpose.
    const back = container.querySelector('li#fn-1 a[href="#fn-ref-1"]');
    expect(back).not.toBeNull();
    expect(back?.getAttribute("aria-label")).toContain("Return to reference");
    // Visible glyph is the Unicode return arrow (single-char text node).
    expect(back?.textContent).toBe("\u21A9");
  });

  it("does NOT render a Footnotes region when the article has no footnotes", () => {
    render(<ArticleBody article={article([paragraph("Body.")])} />);
    expect(screen.queryByRole("region", { name: "Footnotes" })).toBeNull();
  });

  it("renders blocks in array order (DOM reading order == document order)", () => {
    const { container } = render(
      <ArticleBody
        article={article([
          heading(2, "First"),
          paragraph("Second"),
          blockquote([paragraph("Third")]),
        ])}
      />,
    );
    // The first three block-level children of the rendered fragment, in DOM
    // order, should be h2, p, blockquote.
    const topLevel = Array.from(container.children);
    expect(topLevel[0]?.tagName.toLowerCase()).toBe("h2");
    expect(topLevel[1]?.tagName.toLowerCase()).toBe("p");
    expect(topLevel[2]?.tagName.toLowerCase()).toBe("blockquote");
  });

  // Plan 04-06 Task 1: ArticleBody emits data-block-index on each top-level
  // block (1:1 with article.blocks) so the measurement phase + pagination
  // engine share a guaranteed block↔element mapping that container blocks
  // (blockquote/lists) cannot break. Container interiors (recursive BlockView
  // children) MUST NOT carry the attribute — only the top-level ArticleBody
  // map does. See 04-05-SUMMARY.md §Blocking Finding for the double-count
  // this attribute eliminates.
  it("emits data-block-index on each top-level block; container interiors do NOT carry it", () => {
    const { container } = render(
      <ArticleBody
        article={article([
          paragraph("Top-level paragraph."),
          blockquote([paragraph("Quoted one."), paragraph("Quoted two.")]),
          bulletedList(["first item", "second item"]),
        ])}
      />,
    );
    // Exactly 3 [data-block-index] elements — one per article.blocks entry.
    const indexed = Array.from(container.querySelectorAll("[data-block-index]"));
    expect(indexed).toHaveLength(3);
    // Indices are "0", "1", "2" in document order.
    expect(indexed[0]?.getAttribute("data-block-index")).toBe("0");
    expect(indexed[1]?.getAttribute("data-block-index")).toBe("1");
    expect(indexed[2]?.getAttribute("data-block-index")).toBe("2");
    // The indexed elements are the top-level tags (p, blockquote, ul).
    expect(indexed[0]?.tagName.toLowerCase()).toBe("p");
    expect(indexed[1]?.tagName.toLowerCase()).toBe("blockquote");
    expect(indexed[2]?.tagName.toLowerCase()).toBe("ul");

    // Container interiors MUST NOT carry data-block-index. The blockquote's
    // two child paragraphs and the ul's two <li> children (each wrapping a
    // <p>) are NOT article.blocks entries — tagging them would re-introduce
    // the double-count the attribute exists to eliminate.
    const blockquoteInnerPs = container.querySelectorAll("blockquote [data-block-index]");
    expect(blockquoteInnerPs).toHaveLength(0);
    const listInner = container.querySelectorAll("ul [data-block-index]");
    expect(listInner).toHaveLength(0);

    // The footnotes <section> is NOT an article.blocks entry either; verified
    // separately below with a footnote-bearing article.
  });

  it("does NOT emit data-block-index on the footnotes section", () => {
    const { container } = render(
      <ArticleBody
        article={article(
          [paragraph("Body.")],
          [{ id: "fn-1", content: [{ text: "Footnote body.", marks: [] }] }],
        )}
      />,
    );
    // Only the paragraph carries data-block-index — the footnotes <section>
    // and its <li> entries do NOT (they are not article.blocks).
    const indexed = container.querySelectorAll("[data-block-index]");
    expect(indexed).toHaveLength(1);
    expect(indexed[0]?.getAttribute("data-block-index")).toBe("0");
    const footnotesSection = container.querySelector('section[aria-label="Footnotes"]');
    expect(footnotesSection).not.toBeNull();
    expect(footnotesSection?.hasAttribute("data-block-index")).toBe(false);
  });
});

// ── Embed card (spec #81 / #83) ──────────────────────────────────────────────

describe("BlockView — embed card (spec #81)", () => {
  const youtube: Block = {
    kind: "embed-card",
    embedKind: "video",
    provider: { id: "youtube", name: "YouTube" },
    url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=130s",
    capture: "not-captured",
  };
  const unknown: Block = {
    kind: "embed-card",
    embedKind: "other",
    provider: { id: "unknown", name: "media.example.org" },
    url: "https://media.example.org/clip.mp4",
    capture: "not-captured",
  };

  it("renders a labelled group named for the provider and what it is", () => {
    render(<BlockView block={youtube} />);
    expect(screen.getByRole("group", { name: "YouTube video" })).toBeInTheDocument();
    render(<BlockView block={unknown} />);
    expect(
      screen.getByRole("group", { name: "Embedded content from media.example.org" }),
    ).toBeInTheDocument();
  });

  it("shows the not-captured notice inside the group", () => {
    render(<BlockView block={youtube} />);
    const group = screen.getByRole("group", { name: "YouTube video" });
    expect(group).toHaveTextContent("YouTube video — not captured. Open the original.");
  });

  it("offers an open-original link to a new tab with no opener or referrer", () => {
    render(<BlockView block={youtube} />);
    const link = screen.getByRole("link", { name: "Watch on YouTube (opens in a new tab)" });
    expect(link).toHaveAttribute("href", "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=130s");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link.getAttribute("rel")?.split(" ")).toEqual(
      expect.arrayContaining(["noopener", "noreferrer"]),
    );
    expect(link).toHaveAttribute("referrerpolicy", "no-referrer");
    render(<BlockView block={unknown} />);
    expect(
      screen.getByRole("link", { name: "Open on media.example.org (opens in a new tab)" }),
    ).toBeInTheDocument();
  });

  it("places no remote resource in the DOM — only the open-original href", () => {
    const { container } = render(<BlockView block={youtube} />);
    expect(container.querySelector("iframe, img, video, audio, object, embed, script")).toBeNull();
    const urls = [...container.querySelectorAll("[src], [href], [srcset], [poster], [data]")];
    expect(urls.map((el) => el.getAttribute("href"))).toEqual([
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=130s",
    ]);
  });

  it("in the Correction view, the open link is inert text (no href, no tab stop)", () => {
    const { container } = render(
      <InertInteractionContext.Provider value={true}>
        <BlockView block={youtube} />
      </InertInteractionContext.Provider>,
    );
    expect(screen.queryByRole("link")).toBeNull();
    expect(container.querySelector(".inert-link")).toHaveTextContent("Watch on YouTube");
  });

  it("looks unlike the author's figures and quotations", () => {
    const { container } = render(<BlockView block={youtube} />);
    expect(container.querySelector("figure, blockquote")).toBeNull();
  });
});

describe("BlockView — post card (spec #81, issue #84)", () => {
  const post: Block = {
    kind: "embed-card",
    embedKind: "post",
    provider: { id: "bluesky", name: "Bluesky" },
    url: "https://bsky.app/profile/did:plc:abc/post/3kgk",
    author: { name: "Rowan Vale", handle: "@rowan.example" },
    text: [
      [{ text: "First thought.", marks: [] }],
      [
        { text: "Read ", marks: [] },
        { text: "the essay", marks: [{ type: "link", href: "https://example.org/essay" }] },
      ],
    ],
    capture: "from-markup",
  };

  it("names the group for the provider, kind and author", () => {
    render(<BlockView block={post} />);
    expect(screen.getByRole("group", { name: "Bluesky post by Rowan Vale" })).toBeInTheDocument();
  });

  it("shows the author line, the post's text as paragraphs with its links, and the open link", () => {
    render(<BlockView block={post} />);
    const group = screen.getByRole("group", { name: "Bluesky post by Rowan Vale" });
    expect(group).toHaveTextContent("Rowan Vale @rowan.example");
    expect(within(group).getByText("First thought.").tagName).toBe("P");
    expect(within(group).getByRole("link", { name: "the essay" })).toHaveAttribute(
      "href",
      "https://example.org/essay",
    );
    expect(
      within(group).getByRole("link", { name: "Open on Bluesky (opens in a new tab)" }),
    ).toHaveAttribute("href", "https://bsky.app/profile/did:plc:abc/post/3kgk");
    expect(group).not.toHaveTextContent("not captured");
  });
});

describe("BlockView — captured post card (spec #81, issue #87)", () => {
  const captured: Block = {
    kind: "embed-card",
    embedKind: "post",
    provider: { id: "mastodon", name: "Mastodon" },
    url: "https://social.example.net/@alice/113487587468289536",
    author: { name: "Alice Example", handle: "@alice@social.example.net" },
    text: [[{ text: "Captured post words.", marks: [] }]],
    publishedAt: "2024-11-13T12:00:00.000Z",
    mediaNotShown: true,
    capture: "captured",
  };

  it("shows when the post was published, in the reader's locale, on the author line", () => {
    render(<BlockView block={captured} />);
    const group = screen.getByRole("group", { name: "Mastodon post by Alice Example" });
    const time = group.querySelector("time");
    expect(time).toHaveAttribute("datetime", "2024-11-13T12:00:00.000Z");
    // jsdom's navigator.language is en-US.
    expect(time).toHaveTextContent("Nov 13, 2024");
    expect(time?.closest("[data-embed-card-text]")).toBeNull();
    expect(group).toHaveTextContent("Alice Example @alice@social.example.net");
  });

  it("shows the media-not-shown notice", () => {
    render(<BlockView block={captured} />);
    expect(screen.getByText("Post includes media — open the original.")).toBeInTheDocument();
  });
});
