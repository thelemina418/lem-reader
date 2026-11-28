// tests/component/embed-card-thumbnail.test.tsx
// Spec #81 / issue #86 — a captured card's stored thumbnail renders as a
// still image from the local asset (an object URL, never a remote URL),
// inside a box whose size comes from the stored dimensions, so the layout is
// the same before and after the image loads. jsdom is not authoritative for
// layout: these cells pin the DOM contract; geometry truth is Playwright's.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

vi.mock("../../src/persistence/assetsStore", () => ({ bulkGetAssets: vi.fn() }));

import { AssetProvider } from "../../src/content/assets/AssetProvider";
import { BlockView } from "../../src/content/render/BlockRenderer";
import type { Block, CanonicalArticle } from "../../src/content/types";

// A figure-heavy registry sample, so resolution never touches Dexie.
const ASSET = "asset:img-357de6805bda";
const ORIGINAL = "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg";

beforeEach(() => {
  let seq = 0;
  Object.defineProperty(URL, "createObjectURL", {
    value: vi.fn(() => `blob:mock-${(seq += 1)}`),
    configurable: true,
  });
  Object.defineProperty(URL, "revokeObjectURL", { value: vi.fn(), configurable: true });
});

afterEach(() => {
  delete (URL as { createObjectURL?: unknown }).createObjectURL;
  delete (URL as { revokeObjectURL?: unknown }).revokeObjectURL;
});

type Card = Extract<Block, { kind: "embed-card" }>;

const card = (overrides: Partial<Card> = {}): Card => ({
  kind: "embed-card",
  embedKind: "video",
  provider: { id: "youtube", name: "YouTube" },
  url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
  capture: "captured",
  title: [{ text: "Never Gonna Give You Up", marks: [] }],
  author: { name: "Rick Astley" },
  thumbnail: { src: ASSET, originalSrc: ORIGINAL, alt: "", width: 480, height: 360 },
  ...overrides,
});

const article = (blocks: Block[]): CanonicalArticle => ({
  id: "figure-heavy",
  revision: 1,
  lang: "en",
  provenance: {
    title: "t",
    retrievedAt: "2026-08-31T00:00:00.000Z",
    originalHtmlHash: "0".repeat(64),
  },
  blocks,
  footnotes: [],
});

function renderInProvider(block: Card) {
  return render(
    <AssetProvider article={article([block])}>
      <BlockView block={block} />
    </AssetProvider>,
  );
}

describe("embed card thumbnail (issue #86)", () => {
  it("renders the stored thumbnail from a local object URL, never the remote address", async () => {
    const { container } = renderInProvider(card());
    const group = screen.getByRole("group", { name: "YouTube video by Rick Astley" });
    await waitFor(() => expect(group.querySelector("img")).not.toBeNull());
    const img = group.querySelector("img")!;
    expect(img.getAttribute("src")).toMatch(/^blob:/);
    expect(img).toHaveAttribute("width", "480");
    expect(img).toHaveAttribute("height", "360");
    expect(container.innerHTML).not.toContain("i.ytimg.com");
    // Only the open-original link carries a remote URL.
    const remote = [...container.querySelectorAll("[src], [href], [srcset]")]
      .map((el) => el.getAttribute("src") ?? el.getAttribute("href") ?? "")
      .filter((u) => /^https?:/.test(u));
    expect(remote).toEqual(["https://www.youtube.com/watch?v=dQw4w9WgXcQ"]);
  });

  it("reserves the thumbnail's box from the stored dimensions before the image resolves", () => {
    // Outside a provider the asset never resolves — the box is still there.
    const { container } = render(<BlockView block={card()} />);
    const box = container.querySelector(".embed-card-thumbnail") as HTMLElement | null;
    expect(box).not.toBeNull();
    expect(box!.style.aspectRatio).toBe("480 / 360");
    expect(container.querySelector("img")).toBeNull();
  });

  it("is decorative when the title already says what the video is", async () => {
    renderInProvider(card());
    await waitFor(() => expect(document.querySelector(".embed-card img")).not.toBeNull());
    expect(document.querySelector(".embed-card img")).toHaveAttribute("alt", "");
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("carries a meaningful alt when there is no title", async () => {
    const alt = "Thumbnail for a YouTube video by Rick Astley";
    const { title: _t, ...untitled } = card({
      thumbnail: { src: ASSET, alt, width: 480, height: 360 },
    });
    renderInProvider(untitled);
    expect(await screen.findByRole("img", { name: alt })).toBeInTheDocument();
  });

  it("a card with no stored thumbnail shows no image and no reserved box", () => {
    const { thumbnail: _omit, ...bare } = card();
    const { container } = renderInProvider(bare);
    expect(container.querySelector(".embed-card-thumbnail, img")).toBeNull();
  });

  it("has no play overlay: the thumbnail is the only thing in its box", async () => {
    const { container } = renderInProvider(card());
    await waitFor(() => expect(container.querySelector(".embed-card img")).not.toBeNull());
    const box = container.querySelector(".embed-card-thumbnail")!;
    expect(box.children).toHaveLength(1);
    expect(box.textContent).toBe("");
  });
});
