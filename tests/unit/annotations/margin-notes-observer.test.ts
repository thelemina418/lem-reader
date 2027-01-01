// tests/unit/annotations/margin-notes-observer.test.ts
// Issue #177 — margin notes re-place on mutations that can move the reading
// surface, but never for the selection toolbar mounting, unmounting, or
// changing inside: starting a new selection while one is up unmounts it, and
// re-placing then cost notes × marks getClientRects plus forced layouts.
// Real MutationObserver records (jsdom), so the filter sees what the browser
// delivers.
import { afterEach, describe, expect, it } from "vitest";
import { mutationsMayMoveText } from "../../../src/reader/annotations/MarginNotes";

async function recordsFor(root: HTMLElement, mutate: () => void): Promise<MutationRecord[]> {
  const records: MutationRecord[] = [];
  const observer = new MutationObserver((batch) => records.push(...batch));
  observer.observe(root, { childList: true, subtree: true, characterData: true });
  mutate();
  await Promise.resolve();
  records.push(...observer.takeRecords());
  observer.disconnect();
  return records;
}

function mainWithToolbar(): { main: HTMLElement; article: HTMLElement; toolbar: HTMLElement } {
  const main = document.createElement("main");
  const article = document.createElement("article");
  article.innerHTML = "<p>Some passage text.</p>";
  const toolbar = document.createElement("div");
  toolbar.className = "selection-toolbar";
  toolbar.innerHTML = '<button type="button">Highlight + note</button><span>Hint</span>';
  main.append(article, toolbar);
  document.body.append(main);
  return { main, article, toolbar };
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("mutationsMayMoveText (issue #177)", () => {
  it("ignores the selection toolbar unmounting", async () => {
    const { main, toolbar } = mainWithToolbar();
    const records = await recordsFor(main, () => toolbar.remove());
    expect(records.length).toBeGreaterThan(0);
    expect(mutationsMayMoveText(records)).toBe(false);
  });

  it("ignores the selection toolbar mounting and changing inside", async () => {
    const { main, toolbar } = mainWithToolbar();
    toolbar.remove();
    const mounted = await recordsFor(main, () => main.append(toolbar));
    expect(mutationsMayMoveText(mounted)).toBe(false);
    const inside = await recordsFor(main, () => {
      toolbar.querySelector("span")!.firstChild!.textContent = "Another hint";
      toolbar.append(document.createElement("p"));
    });
    expect(inside.length).toBeGreaterThan(0);
    expect(mutationsMayMoveText(inside)).toBe(false);
  });

  it("still re-places for changes to the reading surface", async () => {
    const { main, article } = mainWithToolbar();
    const text = await recordsFor(main, () => {
      article.querySelector("p")!.firstChild!.textContent = "Changed passage.";
    });
    expect(mutationsMayMoveText(text)).toBe(true);
    const page = await recordsFor(main, () => article.append(document.createElement("p")));
    expect(mutationsMayMoveText(page)).toBe(true);
  });

  it("re-places when a toolbar change shares a batch with a surface change", async () => {
    const { main, article, toolbar } = mainWithToolbar();
    const records = await recordsFor(main, () => {
      toolbar.remove();
      article.append(document.createElement("p"));
    });
    expect(mutationsMayMoveText(records)).toBe(true);
  });
});
