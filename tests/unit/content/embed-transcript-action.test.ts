// tests/unit/content/embed-transcript-action.test.ts
// Issue #88 — "Add transcript to library" on a YouTube embed card. The
// policy module is the test surface: which cards offer the action, how the
// library snapshot answers "already in your library" before any request,
// and how addToLibrary's outcome becomes the status-region outcome. The
// Playwright spec (tests/e2e/embed-transcript-action.spec.ts) owns the
// reader wiring and copy in the page.
import { describe, expect, it, vi, beforeEach } from "vitest";

vi.mock("../../../src/ingestion/addToLibrary", () => ({
  addToLibrary: vi.fn(),
}));

import { addToLibrary } from "../../../src/ingestion/addToLibrary";
import {
  addCardTranscript,
  libraryArticleIdForVideo,
  transcriptVideoIdForCard,
} from "../../../src/content/embedTranscriptAction";
import type { EmbedCard } from "../../../src/content/embedCard";
import type { CanonicalArticle } from "../../../src/content/schema";
import { IngestionFailureReasonEnum } from "../../../src/ingestion/types";

const addToLibraryMock = vi.mocked(addToLibrary);

beforeEach(() => {
  addToLibraryMock.mockReset();
});

function card(overrides: Partial<EmbedCard>): EmbedCard {
  return {
    kind: "embed-card",
    embedKind: "video",
    provider: { id: "youtube", name: "YouTube" },
    url: "https://www.youtube.com/watch?v=aqz-KE-bpKQ&t=130s",
    capture: "not-captured",
    ...overrides,
  };
}

function libraryArticle(id: string, sourceUrl?: string, aliases?: string[]): CanonicalArticle {
  return {
    id,
    provenance: {
      ...(sourceUrl !== undefined ? { sourceUrl } : {}),
      ...(aliases !== undefined ? { sourceAliases: aliases } : {}),
      title: id,
    },
  } as unknown as CanonicalArticle;
}

describe("transcriptVideoIdForCard — only YouTube cards offer the action", () => {
  it("a YouTube card yields the video id from its canonical watch URL", () => {
    expect(transcriptVideoIdForCard(card({}))).toBe("aqz-KE-bpKQ");
  });

  it("a Vimeo video card offers nothing", () => {
    expect(
      transcriptVideoIdForCard(
        card({ provider: { id: "vimeo", name: "Vimeo" }, url: "https://vimeo.com/76979871" }),
      ),
    ).toBeNull();
  });

  it("a card naming YouTube whose URL carries no valid id offers nothing", () => {
    expect(
      transcriptVideoIdForCard(card({ url: "https://www.youtube.com/@somechannel" })),
    ).toBeNull();
  });
});

describe("libraryArticleIdForVideo — the pre-press already-in-library check", () => {
  it("matches an article ingested from any address of the same video", () => {
    const articles = [
      libraryArticle("other", "https://example.com/a"),
      libraryArticle("yt-abc", "https://www.youtube.com/watch?v=aqz-KE-bpKQ"),
    ];
    expect(libraryArticleIdForVideo(articles, "aqz-KE-bpKQ")).toBe("yt-abc");
  });

  it("matches through a remembered source alias", () => {
    const articles = [
      libraryArticle("yt-abc", "https://example.com/elsewhere", ["https://youtu.be/aqz-KE-bpKQ"]),
    ];
    expect(libraryArticleIdForVideo(articles, "aqz-KE-bpKQ")).toBe("yt-abc");
  });

  it("is undefined when no article is that video", () => {
    const articles = [
      libraryArticle("yt-other", "https://www.youtube.com/watch?v=dQw4w9WgXcQ"),
      libraryArticle("pasted"),
    ];
    expect(libraryArticleIdForVideo(articles, "aqz-KE-bpKQ")).toBeUndefined();
  });
});

describe("addCardTranscript — addToLibrary's outcome as the action's outcome", () => {
  it("adds the video at the card's canonical watch URL and reports the new article", async () => {
    addToLibraryMock.mockResolvedValue({
      outcome: "saved-article",
      articleId: "yt-abc",
      title: "Big Buck Bunny",
      sourceUrl: "https://www.youtube.com/watch?v=aqz-KE-bpKQ",
      warnings: [],
    });
    const outcome = await addCardTranscript(card({}));
    expect(addToLibraryMock).toHaveBeenCalledWith({
      kind: "url",
      url: "https://www.youtube.com/watch?v=aqz-KE-bpKQ&t=130s",
    });
    expect(outcome).toEqual({ outcome: "added", articleId: "yt-abc" });
  });

  it("a duplicate refusal is already-in-library with the existing id", async () => {
    addToLibraryMock.mockResolvedValue({
      outcome: "refused",
      reason: "already-in-library",
      existingArticleId: "yt-abc",
    });
    expect(await addCardTranscript(card({}))).toEqual({
      outcome: "already-in-library",
      articleId: "yt-abc",
    });
  });

  it("no captions is a calm failure with the catalog copy", async () => {
    addToLibraryMock.mockResolvedValue({ outcome: "refused", reason: "youtube-no-captions" });
    expect(await addCardTranscript(card({}))).toEqual({
      outcome: "failed",
      message: "This video has no captions, so there is no transcript to read.",
    });
  });

  it("an unreachable network is a calm failure about the video, not a page", async () => {
    addToLibraryMock.mockResolvedValue({ outcome: "refused", reason: "fetch-failed" });
    expect(await addCardTranscript(card({}))).toEqual({
      outcome: "failed",
      message:
        "Couldn't reach YouTube for this video's transcript. Nothing was changed — try again later.",
    });
  });

  it.each(IngestionFailureReasonEnum.options.filter((r) => r !== "already-in-library"))(
    "a %s refusal never talks about a page or an article",
    async (reason) => {
      addToLibraryMock.mockResolvedValue({ outcome: "refused", reason });
      const outcome = await addCardTranscript(card({}));
      expect(outcome.outcome).toBe("failed");
      expect(outcome.outcome === "failed" && outcome.message).not.toMatch(/\b(page|article)\b/i);
    },
  );

  it("a failed library save names the browser's storage", async () => {
    addToLibraryMock.mockResolvedValue({ outcome: "failed", cause: "storage" });
    expect(await addCardTranscript(card({}))).toEqual({
      outcome: "failed",
      message:
        "Keepbook couldn't save this in this browser's storage, so nothing was added. Freeing up space or using another browser may help.",
    });
  });

  it("a thrown request failure is a calm failure, never a throw", async () => {
    addToLibraryMock.mockRejectedValue(new Error("boom"));
    expect(await addCardTranscript(card({}))).toEqual({
      outcome: "failed",
      message: "Couldn't add the transcript. Nothing was changed — try again later.",
    });
  });
});
