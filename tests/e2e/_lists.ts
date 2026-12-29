// tests/e2e/_lists.ts
// Issue #246 — shared browser helpers for lists (the reader-facing name for
// collections; the stored `collections` table keeps its name, ADR 0020's
// stored-identifier discipline). Lists live in the library shell: a strip of
// chips under the masthead, and an in-place list view at `#/lists/<id>`.
import { expect, type Locator, type Page } from "@playwright/test";
import { BASE } from "./_base";
import { gotoThenReload } from "./_navigation";
import { seedStoreRows } from "./library/seedStoreRows";

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The lists strip (hidden while the library has no lists). */
export function listsStrip(page: Page): Locator {
  return page.getByRole("navigation", { name: "Lists" });
}

/** One list's chip. Its accessible name is the list name followed by the
 * visually hidden reading count ("Winter plan, 2 readings"). */
export function listChip(page: Page, name: string): Locator {
  return listsStrip(page).getByRole("link", {
    name: new RegExp(`^${escapeRegExp(name)},\\s+\\d+ readings?$`),
  });
}

/** The in-place list view's heading (an h2 under the library's h1). */
export function listHeading(page: Page, name: string): Locator {
  return page.getByRole("heading", { level: 2, name, exact: true });
}

/** Seed one empty list row straight into the stored `collections` table,
 * reload so the library snapshot re-derives, and land in its in-place view.
 * Creation through the interface is proven by its own specs; this helper
 * keeps setup legs off the UI path. Returns the list id. */
export async function createList(page: Page, name: string): Promise<string> {
  const id = `list-${Math.random().toString(36).slice(2, 10)}`;
  // Monotonic stamps keep the strip's oldest-first chip order equal to the
  // order of calls within a test.
  const stamp = new Date(Date.now()).toISOString();
  await seedStoreRows(page, "collections", [
    { schemaVersion: 1, id, name, entries: [], createdAt: stamp, updatedAt: stamp },
  ]);
  await gotoThenReload(page, `${BASE}/#/lists/${id}`);
  await expect(listHeading(page, name)).toBeVisible();
  // Small gap so the next list's createdAt sorts strictly after this one.
  await page.waitForTimeout(5);
  return id;
}

/** Open a list from the strip and wait for its in-place view. Navigates to
 * the library first when the strip is not on screen (e.g. from the reader). */
export async function openList(page: Page, name: string): Promise<void> {
  const chip = listChip(page, name);
  if (!(await chip.isVisible())) {
    await page.goto(`${BASE}/#/`);
  }
  await chip.click();
  await expect(page).toHaveURL(/#\/lists\/[a-z0-9-]+$/);
  await expect(listHeading(page, name)).toBeVisible();
  await expect(chip).toHaveAttribute("aria-current", "page");
}

/** Add readings to the list on screen through the Add readings dialog. */
export async function addReadingsToOpenList(page: Page, titles: string[]): Promise<void> {
  await page.getByRole("button", { name: "Add readings" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  for (const title of titles) {
    await page.fill("#add-reading-search", title);
    await dialog.getByRole("button", { name: `Add ${title}` }).click();
  }
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(dialog).not.toBeVisible();
}

/** Deep-link into a list by id. The library loads its snapshot once per
 * visit, so a list seeded while the library was already on screen is not
 * in it yet — the honest "This list doesn't exist." state — and a reload
 * picks it up. Arrivals from the reader mount the library fresh. */
export async function gotoList(page: Page, id: string, name: string): Promise<void> {
  await page.goto(`${BASE}/#/lists/${id}`);
  const heading = listHeading(page, name);
  const missing = page.getByRole("heading", { level: 2, name: "This list doesn't exist." });
  await expect(heading.or(missing)).toBeVisible();
  if (await missing.isVisible()) await page.reload();
  await expect(heading).toBeVisible();
}

/** The open list's ⋯ button ("List actions for <name>") — Import into
 * list… and Delete list live behind it (issue #246). */
export function listActionsButton(page: Page, name: string): Locator {
  return page.getByRole("button", { name: `List actions for ${name}`, exact: true });
}

/** Open the list's ⋯ menu and press one of its items ("Delete list",
 * "Import into list…"). The menu's choose() returns focus to the ⋯ button
 * before the item's dialog opens. */
export async function chooseListAction(page: Page, name: string, item: string): Promise<void> {
  await listActionsButton(page, name).click();
  await page.getByRole("button", { name: item, exact: true }).click();
}

/** One entry row of the open list, found by its reading's title. */
export function entryRow(page: Page, title: string): Locator {
  return page.locator(".collection-entry", { hasText: title });
}

/** One entry's ⋯ button ("More actions for <title>"). */
export function entryActionsButton(page: Page, title: string): Locator {
  return entryRow(page, title).getByRole("button", {
    name: `More actions for ${title}`,
    exact: true,
  });
}

/** Open an entry's ⋯ menu and return its open panel. Item names start with
 * the visible words and carry the title and position: "Move up: <title>,
 * position 2 of 2", "Move down: …", "Remove from list: <title>". A move the
 * boundary rules out is absent from the panel. */
export async function openEntryActions(page: Page, title: string): Promise<Locator> {
  await entryActionsButton(page, title).click();
  const panel = entryRow(page, title).locator(".overflow-menu-list");
  await expect(panel).toBeVisible();
  return panel;
}

/** Open an entry's ⋯ menu and press one item by its accessible name. */
export async function chooseEntryAction(
  page: Page,
  title: string,
  item: string | RegExp,
): Promise<void> {
  const panel = await openEntryActions(page, title);
  await panel.getByRole("button", { name: item }).click();
}
