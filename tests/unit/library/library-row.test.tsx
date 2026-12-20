// tests/unit/library/library-row.test.tsx
// Issue #38 — component coverage for the LibraryRow "{duration} read here"
// meta line. The row is otherwise byte-stable chrome (its structure is
// pinned by the e2e suite); this suite pins ONLY the issue #38 enrichment:
//   1. the label renders as a quiet .meta line when provided;
//   2. it is ABSENT when undefined (under-one-minute suppression — silence
//      is the empty state);
//   3. it carries no interactive elements (no new keyboard stops).
// Issue #41 — plus the transcript-article video-duration line (flow N3):
// rendered from the persisted ingestionMeta.transcript duration, absent for
// every other source, no interactive elements.
// Issue #76 (decision #72) — plus the per-article review entry: at ≥ 1
// highlight the row's ⋯ menu (issue #245) carries a link to
// #/notebook?article=<id> whose name carries the count; 0/undefined
// renders a disabled "No highlights" item.
// Issue #245 — plus the modern cluster: mark-read, the Reading details
// pencil and ⋯ visible; Highlights and Remove inside the menu.
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../../src/ingestion/library/tagsStore", () => ({
  setArticleTags: vi.fn().mockResolvedValue(undefined),
}));

import { LibraryRow } from "../../../src/ingestion/library/LibraryRow";
import { ArticleSchema } from "../../../src/content/schema";
import type { CanonicalArticle } from "../../../src/content/schema";
import { FAKE_HASH, transcriptIngestionMeta } from "../fixtures/transcript-meta";

function makeArticle(transcript?: { durationSeconds: number }): CanonicalArticle {
  return ArticleSchema.parse({
    id: "row-article",
    revision: 1,
    lang: "en",
    provenance: {
      title: "Row Article",
      retrievedAt: "2026-09-01T00:00:00.000Z",
      originalHtmlHash: FAKE_HASH,
    },
    blocks: [{ kind: "paragraph", content: [{ text: "Body text." }] }],
    ...(transcript
      ? {
          ingestionMeta: transcriptIngestionMeta({
            durationSeconds: transcript.durationSeconds,
          }),
        }
      : {}),
  });
}

function renderRow(timeReadLabel?: string, article?: CanonicalArticle) {
  return render(
    <LibraryRow article={article ?? makeArticle()} total={100} timeReadLabel={timeReadLabel} />,
  );
}

describe("LibraryRow — the time-read meta line (issue #38)", () => {
  it("renders the provided label as a quiet .meta line", () => {
    renderRow("5 min read here");
    const line = screen.getByText("5 min read here");
    expect(line).toHaveClass("meta", "library-row-time-read");
  });

  it("renders nothing when the label is undefined (suppressed under one minute)", () => {
    const { container } = renderRow(undefined);
    expect(container.querySelector(".library-row-time-read")).toBeNull();
    expect(screen.queryByText(/read here/)).toBeNull();
  });

  it("the label line carries no interactive elements (no new keyboard stops)", () => {
    renderRow("5 min read here");
    const line = document.querySelector(".library-row-time-read");
    expect(line!.querySelectorAll("a, button, input, select, textarea, [tabindex]")).toHaveLength(
      0,
    );
  });
});

describe("LibraryRow — the video-duration meta line (issue #41, flow N3)", () => {
  it("renders the transcript duration as quiet text beside the source badge", () => {
    renderRow(undefined, makeArticle({ durationSeconds: 735 }));
    const line = screen.getByText("12 min");
    expect(line).toHaveClass("meta", "library-row-duration");
  });

  it("renders nothing for a non-transcript article (silence is the empty state)", () => {
    const { container } = renderRow(undefined);
    expect(container.querySelector(".library-row-duration")).toBeNull();
  });

  it("the duration line carries no interactive elements (no new keyboard stops)", () => {
    renderRow(undefined, makeArticle({ durationSeconds: 735 }));
    const line = document.querySelector(".library-row-duration");
    expect(line!.querySelectorAll("a, button, input, select, textarea, [tabindex]")).toHaveLength(
      0,
    );
  });
});

/** Issue #245 — the row's secondary actions sit behind its ⋯ button. */
async function openMoreActions(user: ReturnType<typeof userEvent.setup>, title = "Row Article") {
  await user.click(screen.getByRole("button", { name: `More actions for ${title}` }));
}

describe("LibraryRow — the per-article review entry (issue #76, in the ⋯ menu since #245)", () => {
  it("renders the highlights link at ≥ 1 with the count in its name", async () => {
    const user = userEvent.setup();
    render(<LibraryRow article={makeArticle()} total={100} highlightCount={3} />);
    await openMoreActions(user);
    const link = screen.getByRole("link", { name: "Review 3 highlights for Row Article" });
    expect(link).toHaveClass("library-row-highlights", "overflow-menu-item");
    expect(link).toHaveTextContent("Review 3 highlights");
    expect(link).toHaveAttribute("href", "#/notebook?article=row-article");
  });

  it("uses the singular label at exactly 1 highlight", async () => {
    const user = userEvent.setup();
    render(<LibraryRow article={makeArticle()} total={100} highlightCount={1} />);
    await openMoreActions(user);
    expect(
      screen.getByRole("link", { name: "Review 1 highlight for Row Article" }),
    ).toBeInTheDocument();
  });

  it("keeps a disabled highlights item at zero", async () => {
    const user = userEvent.setup();
    render(<LibraryRow article={makeArticle()} total={100} highlightCount={0} />);
    await openMoreActions(user);
    expect(screen.getByRole("button", { name: "No highlights for Row Article" })).toBeDisabled();
    expect(screen.queryByRole("link", { name: /Review/ })).toBeNull();
  });

  it("keeps the disabled item when no highlight count is stored yet", async () => {
    const user = userEvent.setup();
    render(<LibraryRow article={makeArticle()} total={100} headingLevel={3} />);
    await openMoreActions(user);
    expect(screen.getByRole("button", { name: "No highlights for Row Article" })).toBeDisabled();
  });

  it("a chapter sub-row's cluster is the ⋯ menu alone (no other actions wired)", () => {
    render(<LibraryRow article={makeArticle()} total={100} headingLevel={3} highlightCount={2} />);
    const cluster = document.querySelector(".library-row-actions");
    expect(cluster).not.toBeNull();
    expect(cluster!.children).toHaveLength(1);
    expect(cluster!.firstElementChild).toHaveClass("library-row-more");
  });
});

describe("LibraryRow — modern row actions (issue #245)", () => {
  function renderFullRow(overrides: { onRemove?: () => void; onEdit?: (o: HTMLElement) => void }) {
    return render(
      <LibraryRow
        article={makeArticle()}
        total={100}
        highlightCount={2}
        onReadingStateChange={vi.fn().mockResolvedValue(undefined)}
        onEdit={overrides.onEdit ?? vi.fn()}
        onRemove={overrides.onRemove ?? vi.fn()}
      />,
    );
  }

  it("shows mark finished, the Reading details pencil and ⋯ — in that order", () => {
    renderFullRow({});
    const cluster = document.querySelector(".library-row-actions")!;
    const names = Array.from(cluster.querySelectorAll(":scope button")).map((button) =>
      button.getAttribute("aria-label"),
    );
    expect(names).toEqual([
      "Mark finished: Row Article",
      "Edit reading details for Row Article",
      "More actions for Row Article",
    ]);
    // Remove and Highlights are not on the row until the menu opens.
    expect(screen.queryByRole("button", { name: /^Remove / })).toBeNull();
  });

  it("the pencil opens Reading details with itself as the opener", async () => {
    const user = userEvent.setup();
    const onEdit = vi.fn();
    renderFullRow({ onEdit });
    const pencil = screen.getByRole("button", { name: "Edit reading details for Row Article" });
    expect(pencil).toHaveAttribute("aria-haspopup", "dialog");
    expect(pencil).toHaveClass("btn-icon", "library-row-edit");
    expect(pencil.querySelector("svg")).not.toBeNull();
    await user.click(pencil);
    expect(onEdit).toHaveBeenCalledWith(pencil);
  });

  it("lists Highlights then Remove, the destructive item last", async () => {
    const user = userEvent.setup();
    renderFullRow({});
    await openMoreActions(user);
    const items = Array.from(document.querySelectorAll(".library-row-more-list > li")).map((li) =>
      li.textContent?.trim(),
    );
    expect(items).toEqual([
      "Review 2 highlights for Row Article",
      "Remove Row Article from library",
    ]);
  });

  it("Remove closes the menu and returns focus to ⋯ before the confirm opens", async () => {
    const user = userEvent.setup();
    const trigger = () => screen.getByRole("button", { name: "More actions for Row Article" });
    let focusedAtRemove: Element | null = null;
    const onRemove = vi.fn(() => {
      focusedAtRemove = document.activeElement;
    });
    renderFullRow({ onRemove });
    await openMoreActions(user);
    expect(trigger()).toHaveAttribute("aria-expanded", "true");
    await user.click(screen.getByRole("button", { name: "Remove Row Article from library" }));
    expect(onRemove).toHaveBeenCalledTimes(1);
    expect(focusedAtRemove).toBe(trigger());
    expect(trigger()).toHaveAttribute("aria-expanded", "false");
  });

  it("leaves Remove out when the row has no remove handler", async () => {
    const user = userEvent.setup();
    render(<LibraryRow article={makeArticle()} total={100} highlightCount={1} />);
    await openMoreActions(user);
    expect(screen.queryByRole("button", { name: /^Remove / })).toBeNull();
  });
});

// Issue #17 — chapter status is corrected only on collection rows. A
// chaptered standalone reading's library state action is the same direct
// whole-reading toggle every other reading has (no Reading status dialog).
describe("LibraryRow — the reading-state action (issue #17)", () => {
  function chapteredArticle(): CanonicalArticle {
    return ArticleSchema.parse({
      id: "chaptered-row",
      revision: 1,
      lang: "en",
      provenance: {
        title: "Chaptered Reading",
        retrievedAt: "2026-09-01T00:00:00.000Z",
        originalHtmlHash: FAKE_HASH,
      },
      blocks: ["One", "Two"].flatMap((title) => [
        { kind: "heading", level: 2, content: [{ text: title }] },
        { kind: "paragraph", content: [{ text: `${title} body.` }] },
      ]),
    });
  }

  it("a chaptered reading toggles whole-reading read directly", () => {
    const onReadingStateChange = vi.fn().mockResolvedValue(undefined);
    render(
      <LibraryRow
        article={chapteredArticle()}
        total={100}
        onReadingStateChange={onReadingStateChange}
      />,
    );
    expect(screen.queryByRole("button", { name: /^Reading status for / })).toBeNull();
    screen.getByRole("button", { name: "Mark finished: Chaptered Reading" }).click();
    expect(onReadingStateChange).toHaveBeenCalledWith(true);
  });
});

describe("LibraryRow — the estimated reading time line (issue #40)", () => {
  it("renders the estimate as a quiet .meta line, worded apart from 'read here'", () => {
    render(
      <LibraryRow
        article={makeArticle()}
        total={100}
        estimatedReadingTime="about 12 min read"
        timeReadLabel="3 min read here"
      />,
    );
    const estimate = screen.getByText("about 12 min read");
    expect(estimate).toHaveClass("meta", "library-row-estimate");
    expect(
      estimate.querySelectorAll("a, button, input, select, textarea, [tabindex]"),
    ).toHaveLength(0);
    expect(screen.getByText("3 min read here")).not.toBe(estimate);
  });

  it("renders nothing when no estimate is given (chapter sub-rows)", () => {
    const { container } = renderRow(undefined);
    expect(container.querySelector(".library-row-estimate")).toBeNull();
  });
});
