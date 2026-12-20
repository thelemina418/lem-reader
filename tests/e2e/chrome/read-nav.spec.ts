// tests/e2e/chrome/read-nav.spec.ts
// Issue #82 (decision #68) — the shell header's third nav destination:
// Read. One link, one derivation: the header consumes the FIRST entry of
// the SAME shared resume-target derivation the Continue-Reading rail
// renders (deriveResumeTargets — rail and nav cannot disagree).
//
// Requirements owned by this file:
//   - READNAV-01 — appears only with an unfinished target (hidden
//     entirely otherwise — never disabled, no library fallback); the
//     fresh-library baseline lives in shell-nav.spec.ts (1).
//   - READNAV-02 — visible label "Read", accessible name "Continue
//     reading" (the rail's vocabulary), plain native href pushing
//     history.
//   - READNAV-03 — using Read from the Library resumes the SAME article
//     at the SAME offset (the mode-agnostic offset restore).
//   - READNAV-04 — aria-current="page" ONLY while the open article IS
//     the target; reading any other article drops it.
//   - READNAV-05 — marking the target read rolls the pointer to the
//     next unfinished target; finishing the last hides the link.
//   - READNAV-06 — the pointer survives reload (Dexie-backed, no session
//     state).
//   - READNAV-07 — row budget: the 48px header stays one row (no wrap,
//     no overflow, no group overlap) at 320–810px on Library AND Reader
//     with the destination links live (the wordmark collapse + the Reader
//     staged collapse — moved 460px → 639px by the mobile reader-band
//     reorganization, so the links leave flow below 640px in the Reader —
//     absorb the tight bands; the sweep also pins that polarity).
//   - READNAV-08 — keyboard reachability + visible focus (the global
//     :focus-visible ring) on the new link.
//
// Harness reuse (REUSE-DO-NOT-FORK): BASE + wipeDatabase + FIXTURES from
// ../annotations/_fixtures; the raw-IDB location seed + the seeded
// scrolling-mode settings put clone progress-recent.spec.ts /
// persistence.spec.ts (the established deterministic-seed disciplines).
// essay-long-form is the restore fixture (long-form prose supports
// meaningful scroll deltas).
import { test, expect, type Page } from "@playwright/test";
import { wipeDatabase } from "../annotations/_fixtures";
import { ArticleSchema } from "../../../src/content/schema";
import type { CanonicalArticle } from "../../../src/content/schema";
import { normalizeText, graphemeClusters } from "../../../src/content/normalizeText";
import { BASE } from "../_base";
// Issue #185 round 6 — observable restore readiness for the READNAV-03
// "let the 30% restore settle" sites (was a guessed 1500ms sleep each).
import { restoredScrollY } from "../location-readiness";
import { LIBRARY_HEADING } from "../_library";

/**
 * Node-built schema-valid standalones seeded as ARTICLE ROWS (the
 * progress-recent.spec.ts makeStandalone discipline): a wiped DB lists
 * only the starter fixture, and the resume-target derivation reads the
 * snapshot's standalone partition — so the rail/nav fixtures must be real
 * listed rows, not merely addressable regression fixtures.
 */
function makeStandalone(id: string, title: string, paragraphs: string[]): CanonicalArticle {
  return ArticleSchema.parse({
    id,
    revision: 1,
    lang: "en",
    provenance: {
      title,
      retrievedAt: "2026-01-01T00:00:00.000Z",
      originalHtmlHash: `sha256:${"3".repeat(64)}`,
    },
    blocks: paragraphs.map((text) => ({
      kind: "paragraph",
      content: [{ text, marks: [] }],
    })),
  });
}

const sentence =
  "The morning inventory listed rope, lantern oil, and one borrowed chronometer whose owner everyone had politely forgotten about until the ferry arrived. ";

/** The resume workhorse — twelve long paragraphs so a 30% grapheme offset
 * maps to a deep, unambiguous scroll position in scrolling mode. */
const ARTICLE_A = makeStandalone("read-nav-essay", "The Long Resume Essay", [
  sentence.repeat(4),
  sentence.repeat(4),
  sentence.repeat(4),
  sentence.repeat(4),
  sentence.repeat(4),
  sentence.repeat(4),
  sentence.repeat(4),
  sentence.repeat(4),
  sentence.repeat(4),
  sentence.repeat(4),
  sentence.repeat(4),
  sentence.repeat(4),
]);
/** The "next unfinished" roll target — a second standalone row. */
const ARTICLE_B = makeStandalone("read-nav-second", "A Shorter Second Piece", [
  sentence.repeat(3),
  sentence.repeat(3),
  sentence.repeat(3),
]);

/** Grapheme totals feed the seed offsets (the progress-recent discipline:
 * the SAME normalizeText/graphemeClusters helpers the app derives with). */
const TOTAL_A = graphemeClusters(normalizeText(ARTICLE_A), ARTICLE_A.lang).length;
const TOTAL_B = graphemeClusters(normalizeText(ARTICLE_B), ARTICLE_B.lang).length;
const A_ID = ARTICLE_A.id;
const B_ID = ARTICLE_B.id;

/** The shell Primary nav (the a11y landmark contract — shell-nav precedent). */
function primaryNav(page: Page) {
  return page.getByRole("navigation", { name: "Primary" });
}

/** The Read destination link — its accessible name is the aria-label
 * "Continue reading" (decision #68), never the visible text alone. */
function readLink(page: Page) {
  return primaryNav(page).getByRole("link", { name: "Continue reading" });
}

/** Seed one LocationRecord row via raw IndexedDB (the progress-recent
 * clone: the compound [articleId+revision] key is constructed by Dexie
 * from the row's fields). MUST run after the app has booted once so the
 * store exists, and BEFORE the reload that re-runs the snapshot load. */
async function seedLocation(
  page: Page,
  articleId: string,
  graphemeOffset: number,
  savedAt: string,
): Promise<void> {
  await page.evaluate(
    async ({ articleId, graphemeOffset, savedAt }) => {
      const location = {
        schemaVersion: 1 as const,
        articleId,
        revision: 1,
        graphemeOffset,
        savedAt,
      };
      await new Promise<void>((resolve, reject) => {
        const req = indexedDB.open("lem-reader");
        req.onsuccess = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains("location")) {
            resolve();
            return;
          }
          const tx = db.transaction("location", "readwrite");
          tx.objectStore("location").put(location);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        };
        req.onerror = () => reject(req.error);
      });
    },
    { articleId, graphemeOffset, savedAt },
  );
}

/** Seed readingMode "scrolling" (the persistence.spec.ts clone — after
 * the settings store exists; a reload hydrates it). */
async function seedScrollingMode(page: Page): Promise<void> {
  await page.evaluate(() => {
    return new Promise<void>((resolve) => {
      const req = indexedDB.open("lem-reader");
      req.onsuccess = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains("settings")) {
          resolve();
          return;
        }
        const tx = db.transaction("settings", "readwrite");
        tx.objectStore("settings").put({
          key: "reader-prefs",
          value: {
            schemaVersion: 2,
            font: "serif",
            size: 18,
            measure: 64,
            spacing: "comfortable",
            theme: "sepia",
            readingMode: "scrolling",
          },
        });
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      };
      req.onerror = () => resolve();
    });
  });
}

/** Seed article rows via raw IndexedDB (the progress-recent clone). MUST
 * run before the reload so the composite library lists the rows. */
async function seedArticleRows(page: Page, articles: CanonicalArticle[]): Promise<void> {
  await page.evaluate(async (rows) => {
    await new Promise<void>((resolve, reject) => {
      const req = indexedDB.open("lem-reader");
      req.onsuccess = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains("articles")) {
          resolve();
          return;
        }
        const tx = db.transaction("articles", "readwrite");
        for (const row of rows) tx.objectStore("articles").put(row);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      };
      req.onerror = () => reject(req.error);
    });
  }, articles);
}

/** Boot the app once AFTER the wipe (a REAL reload — the post-wipe goto
 * alone is a same-document hash navigation, so Dexie would never reopen
 * and the stores would not exist for the raw seeds), seed the standalone
 * rows + their locations, then land on the Library with another FULL
 * reload so both AppInner's and LibraryView's snapshot loads re-run
 * against the seeds (the openLibrary discipline — the load effect runs
 * once per mount). */
async function openLibraryWith(
  page: Page,
  seeds: Array<{ article: CanonicalArticle; total: number; ratio: number; savedAt: string }>,
): Promise<void> {
  await page.goto(`${BASE}/#/`);
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible();
  await seedArticleRows(
    page,
    seeds.map((seed) => seed.article),
  );
  for (const seed of seeds) {
    await seedLocation(page, seed.article.id, Math.floor(seed.total * seed.ratio), seed.savedAt);
  }
  await page.goto(`${BASE}/#/`);
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible();
}

/** The library row for a fixture id, found by its launch link (title text
 * can drift; the href is the byte-stable anchor). */
function libraryRowFor(page: Page, articleId: string) {
  return page
    .locator(".library-list > li")
    .filter({ has: page.locator(`a[href="#/article/${articleId}"]`) });
}

/** Header single-row geometry probe (the shell-nav (5) evaluate style —
 * layout truth is not role-queryable). */
function rowGeometry(page: Page) {
  return page.evaluate(() => {
    const header = document.querySelector<HTMLElement>(".app-header");
    const start = document.querySelector<HTMLElement>(".header-start");
    // Issue #212 — the Reader's band has no inline-end controls (its tools
    // live in the reader bar); the row's end stands in for them.
    const controls = document.querySelector<HTMLElement>(".header-controls");
    if (!header || !start) return null;
    const bar = document.querySelector<HTMLElement>(".reader-bar");
    return {
      scrollHeight: header.scrollHeight,
      clientHeight: header.clientHeight,
      scrollWidth: header.scrollWidth,
      clientWidth: header.clientWidth,
      startRight: start.getBoundingClientRect().right,
      controlsLeft: (controls ?? header).getBoundingClientRect()[controls ? "left" : "right"],
      barScrollWidth: bar?.scrollWidth ?? 0,
      barClientWidth: bar?.clientWidth ?? 0,
      barHeight: bar?.getBoundingClientRect().height ?? 0,
    };
  });
}

/** Issue #19 — the narrow-width destination disclosure in the Primary nav. */
function primaryMenuButton(page: Page) {
  return page.getByRole("navigation", { name: "Primary" }).getByRole("button", { name: "Menu" });
}

/** The widths of the 320–810 acceptance sweep (#82): the tightest bands
 * on both sides of the ≤639px collapses (the wordmark clip and, since
 * issue #19, the narrow Menu). 639/640 straddle the wordmark clip; since
 * #167 799 is the last width with the Menu and 800 the first where the
 * destination links sit inline and the row must still hold. */
const SWEEP_WIDTHS = [320, 375, 420, 421, 450, 461, 480, 639, 640, 799, 800, 810] as const;

test.describe("Read nav (#82 — the shell Read destination over the shared resume-target derivation)", () => {
  test.beforeEach(async ({ page }) => {
    await wipeDatabase(page);
  });

  // READNAV-01/02 — a partial read creates the target; the link labels
  // itself "Continue reading" for AT while showing "Read", and carries a
  // plain native href (pushes history; no interception).
  test("appears after a partial read; labels + native href (READNAV-01/02)", async ({ page }) => {
    await openLibraryWith(page, [
      { article: ARTICLE_A, total: TOTAL_A, ratio: 0.3, savedAt: "2026-01-03T00:00:00.000Z" },
    ]);
    const read = readLink(page);
    await expect(read).toBeVisible();
    await expect(read).toHaveAttribute("href", `#/article/${A_ID}`);
    await expect(read).toHaveAttribute("aria-label", "Continue reading");
    await expect(read).toHaveText("Read");
    // Off the Reader the link never claims aria-current (D15-09 family).
    expect(await read.getAttribute("aria-current")).toBeNull();
  });

  // READNAV-03 — activation from the Library opens the target article and
  // the offset restore lands deep in the prose (scrolling mode; the
  // persistence.spec restore assertion shape). The destination navigation
  // pushes history: Back returns to the Library (native href semantics).
  test("using Read from the Library resumes the same article, mid-prose (READNAV-03)", async ({
    page,
  }) => {
    // Boot once AFTER the wipe (real reload — Dexie recreates the
    // schema), seed scrolling mode + the article row + a 30% location,
    // then reload into the Library.
    await page.goto(`${BASE}/#/`);
    await page.reload();
    await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible();
    await seedScrollingMode(page);
    await seedArticleRows(page, [ARTICLE_A]);
    await seedLocation(page, A_ID, Math.floor(TOTAL_A * 0.3), "2026-01-03T00:00:00.000Z");
    await page.goto(`${BASE}/#/`);
    await page.reload();
    await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible();

    await readLink(page).click();
    await expect(page).toHaveURL(new RegExp(`#/article/${A_ID}$`));
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    // Restore is block-level (rAF + async loadLocation + scrollIntoView);
    // a 30% offset on a long-form essay must land WELL below the fold —
    // landing at top would mean the resume pointer is decorative. The
    // restore landing is observed (issue #185 round 6 — was a guessed
    // 1500ms settle): the poll waits for the viewport to stop moving
    // above 0, so the assertion reads the landed offset, not a guess.
    const scrollY = await restoredScrollY(page);
    expect(scrollY, "expected the offset restore to land mid-prose").toBeGreaterThan(300);
  });

  // READNAV-04 — aria-current="page" ONLY while the open article IS the
  // target. Reading the non-target leaves the pointer on the most recent
  // unfinished article (parking does not save a location).
  test("aria-current rides the target only (READNAV-04)", async ({ page }) => {
    await openLibraryWith(page, [
      // B read earlier; A most recent — A is the target.
      { article: ARTICLE_B, total: TOTAL_B, ratio: 0.2, savedAt: "2026-01-02T00:00:00.000Z" },
      { article: ARTICLE_A, total: TOTAL_A, ratio: 0.3, savedAt: "2026-01-03T00:00:00.000Z" },
    ]);
    const read = readLink(page);
    await expect(read).toBeVisible();
    await expect(read).toHaveAttribute("href", `#/article/${A_ID}`);

    // Reading the NON-target article: Read stays visible, points at A,
    // and does NOT claim aria-current.
    await page.goto(`${BASE}/#/article/${B_ID}`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(read).toBeVisible();
    await expect(read).toHaveAttribute("href", `#/article/${A_ID}`);
    expect(await read.getAttribute("aria-current")).toBeNull();

    // Reading the TARGET article: aria-current="page" (and only Read —
    // the Reader destination carries no Library/Highlights current).
    await page.goto(`${BASE}/#/article/${A_ID}`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(read).toHaveAttribute("aria-current", "page");
    expect(
      await primaryNav(page).getByRole("link", { name: "Library" }).getAttribute("aria-current"),
    ).toBeNull();
  });

  // READNAV-05 — finishing the target rolls the pointer to the next
  // unfinished target (same derivation, next entry); finishing the last
  // one hides the link entirely (spare chrome).
  test("mark read rolls the target to the next unfinished; the last finish hides Read (READNAV-05)", async ({
    page,
  }) => {
    await openLibraryWith(page, [
      { article: ARTICLE_B, total: TOTAL_B, ratio: 0.2, savedAt: "2026-01-02T00:00:00.000Z" },
      { article: ARTICLE_A, total: TOTAL_A, ratio: 0.3, savedAt: "2026-01-03T00:00:00.000Z" },
    ]);
    const read = readLink(page);
    await expect(read).toHaveAttribute("href", `#/article/${A_ID}`);

    // Mark the target (A) read via its library row action; the row leaving
    // the Unfinished landing proves the invalidation reload has landed (the
    // ordering gate for the pointer assertion below).
    const rowA = libraryRowFor(page, A_ID);
    await rowA.getByRole("button", { name: /^Mark finished:/ }).click();
    await expect(rowA).toHaveCount(0);

    // The SAME derivation now yields B — no reload needed (the snapshot
    // broadcast re-runs AppInner's derivation).
    await expect(read).toHaveAttribute("href", `#/article/${B_ID}`);

    // Finishing the last unfinished article leaves no target: Read is
    // hidden ENTIRELY (count 0 — never a disabled shell).
    const rowB = libraryRowFor(page, B_ID);
    await rowB.getByRole("button", { name: /^Mark finished:/ }).click();
    await expect(rowB).toHaveCount(0);
    await expect(readLink(page)).toHaveCount(0);
  });

  // READNAV-06 — the pointer is Dexie-backed state, not session state:
  // reloads and destination hops keep it correct.
  test("the target survives reload and destination hops (READNAV-06)", async ({ page }) => {
    await openLibraryWith(page, [
      { article: ARTICLE_A, total: TOTAL_A, ratio: 0.3, savedAt: "2026-01-03T00:00:00.000Z" },
    ]);
    const read = readLink(page);
    await expect(read).toHaveAttribute("href", `#/article/${A_ID}`);

    await page.reload();
    await expect(read).toHaveAttribute("href", `#/article/${A_ID}`);

    await page.goto(`${BASE}/#/notebook`);
    await expect(page.getByRole("heading", { level: 1, name: "Notebook" })).toBeVisible();
    await expect(read).toHaveAttribute("href", `#/article/${A_ID}`);
  });

  // READNAV-07 — the 320–810 row budget with the third link live (the
  // #82 acceptance: "check 320–810px"). Both surfaces, every sweep width:
  // the 48px row neither wraps nor overflows and the two flex groups
  // never overlap (the strengthened 15-04 assertions, swept).
  test("row budget holds 320–810px on Library and Reader with Read live (READNAV-07)", async ({
    page,
  }) => {
    await openLibraryWith(page, [
      { article: ARTICLE_A, total: TOTAL_A, ratio: 0.3, savedAt: "2026-01-03T00:00:00.000Z" },
    ]);

    for (const width of SWEEP_WIDTHS) {
      await page.setViewportSize({ width, height: 640 });
      const libGeom = await rowGeometry(page);
      expect(libGeom, `library header mounted at ${width}px`).not.toBeNull();
      expect(libGeom!.scrollHeight, `library: no wrap at ${width}px`).toBeLessThanOrEqual(
        libGeom!.clientHeight + 1,
      );
      expect(
        libGeom!.scrollWidth,
        `library: no horizontal overflow at ${width}px`,
      ).toBeLessThanOrEqual(libGeom!.clientWidth + 1);
      expect(
        libGeom!.startRight,
        `library: groups never overlap at ${width}px`,
      ).toBeLessThanOrEqual(libGeom!.controlsLeft + 0.5);
    }

    // The Reader: its band holds the brand and the nav (issue #212 moved the tools to the reader bar);
    // reading the TARGET also puts the link at weight 600 (aria-current)
    // — the widest cell of the sweep.
    await page.goto(`${BASE}/#/article/${A_ID}`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(readLink(page)).toHaveAttribute("aria-current", "page");

    for (const width of SWEEP_WIDTHS) {
      await page.setViewportSize({ width, height: 640 });
      const geom = await rowGeometry(page);
      expect(geom, `reader header mounted at ${width}px`).not.toBeNull();
      expect(geom!.scrollHeight, `reader: no wrap at ${width}px`).toBeLessThanOrEqual(
        geom!.clientHeight + 1,
      );
      expect(geom!.scrollWidth, `reader: no horizontal overflow at ${width}px`).toBeLessThanOrEqual(
        geom!.clientWidth + 1,
      );
      expect(geom!.startRight, `reader: groups never overlap at ${width}px`).toBeLessThanOrEqual(
        geom!.controlsLeft + 0.5,
      );
      // Issue #212 — the reader bar holds its tools in one 48px row too.
      expect(geom!.barHeight, `reader bar: one 48px row at ${width}px`).toBe(48);
      expect(geom!.barScrollWidth, `reader bar: no overflow at ${width}px`).toBeLessThanOrEqual(
        geom!.barClientWidth + 1,
      );
    }

    // The narrow-menu polarity (issue #19, threshold raised by #167): below
    // 800px the destinations sit behind the Menu disclosure; at 800px+ the
    // Menu button is gone and the links sit inline. The reader-band
    // critique keeps "you are here" in the folded band: the CURRENT
    // destination (Read — the open article is the target) stays visible as
    // the lit board beside the Menu; the others wait in the panel.
    const menu = primaryMenuButton(page);
    const libraryLink = primaryNav(page).getByRole("link", { name: "Library", exact: true });
    for (const width of [320, 461, 639, 640, 799] as const) {
      await page.setViewportSize({ width, height: 640 });
      await expect(menu, `reader: Menu shown at ${width}px`).toBeVisible();
      await expect(readLink(page), `reader: the lit board stays at ${width}px`).toBeVisible();
      await expect(libraryLink, `reader: other links behind the Menu at ${width}px`).toBeHidden();
    }
    for (const width of [800, 810] as const) {
      await page.setViewportSize({ width, height: 640 });
      await expect(menu, `reader: no Menu at ${width}px`).toBeHidden();
      await expect(readLink(page), `reader: links inline at ${width}px`).toBeVisible();
    }
  });

  // READNAV-08 — keyboard reachability + the visible global focus ring.
  // chromium + firefox follow DOM order in sequential navigation (the
  // shell-nav Tab-walk precedent); webkit degrades to programmatic
  // focusability + Enter activation (the 09-06 engine-honest gate).
  test("Read is keyboard reachable with a visible focus ring (READNAV-08)", async ({ page }) => {
    test.setTimeout(60_000);
    await openLibraryWith(page, [
      { article: ARTICLE_A, total: TOTAL_A, ratio: 0.3, savedAt: "2026-01-03T00:00:00.000Z" },
    ]);
    // The first width where the destinations sit inline (#167).
    await page.setViewportSize({ width: 800, height: 640 });

    const isWebKit = test.info().project.name === "webkit";
    if (!isWebKit) {
      // Bounded walk: skip link → brand → Library → Highlights → Read.
      let landed = false;
      for (let i = 0; i < 8 && !landed; i++) {
        await page.keyboard.press("Tab");
        await page.waitForTimeout(60);
        landed = await page.evaluate(() => {
          const el = document.activeElement;
          return (
            el instanceof HTMLAnchorElement && el.getAttribute("aria-label") === "Continue reading"
          );
        });
      }
      expect(landed, "Tab must reach the Read destination").toBe(true);
      // The visible focus cue: the global 2px :focus-visible ring.
      const outline = await page.evaluate(() => {
        const el = document.activeElement;
        if (!(el instanceof HTMLElement)) return null;
        const style = getComputedStyle(el);
        return { width: style.outlineWidth, style: style.outlineStyle };
      });
      expect(outline).not.toBeNull();
      expect(outline!.style).not.toBe("none");
      expect(parseInt(outline!.width, 10)).toBeGreaterThanOrEqual(2);
      // Activation resumes the target (native href — pushes history).
      await page.keyboard.press("Enter");
    } else {
      const read = readLink(page);
      await read.focus();
      await expect(read).toBeFocused();
      await page.keyboard.press("Enter");
    }
    await expect(page).toHaveURL(new RegExp(`#/article/${A_ID}$`));
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  });
});

// ── Issue #102 — Read-nav staleness: in-reader progress writes must roll
// the shell live. The reader's landed location writes fire the ONE
// invalidateLibrarySnapshot() broadcast (useScrollSave's flush — the
// singular saveLocation call-site family), so AppInner's deferred snapshot
// re-derives and the header Read destination appears / rolls / hides
// WITHOUT a page reload. These cells drive progress through the REAL app
// save path — open → read (real scroll) → return; finish → roll → hide —
// the seed-before-load shortcuts in the describe above don't count for
// this flow (that gap is exactly why the suite missed the bug). A window
// marker planted after the last reload proves the whole flow ran in ONE
// document lifetime.
test.describe("Read nav live roll (#102 — in-reader writes invalidate the shell snapshot)", () => {
  test.beforeEach(async ({ page }) => {
    await wipeDatabase(page);
  });

  /** Plant the no-reload marker AFTER the last real reload of a cell. Any
   * document reload wipes it — the live-roll proof. */
  async function plantNoReloadMarker(page: Page): Promise<void> {
    await page.evaluate(() => {
      (window as unknown as Record<string, unknown>).__readNavNoReload = "live";
    });
  }

  /** The marker must still be set — the flow never reloaded the document. */
  async function expectNoReload(page: Page, where: string): Promise<void> {
    const marker = await page.evaluate(
      () => (window as unknown as Record<string, unknown>).__readNavNoReload,
    );
    expect(marker, `${where}: the document must not have reloaded`).toBe("live");
  }

  /** The view-switcher link with its ready-gated count in the name. */
  function switcherLink(page: Page, name: string) {
    return page.getByRole("navigation", { name: "Library views" }).getByRole("link", { name });
  }

  /** The rail card link for an article id (the Continue-Reading strip). */
  function railCardFor(page: Page, articleId: string) {
    return page.locator(`.continue-reading .library-card-link[href="#/article/${articleId}"]`);
  }

  test("in-reader progress makes Read appear live; back on Library it is there with no reload", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    // Boot once AFTER the wipe (real reload — Dexie recreates the schema),
    // seed scrolling mode + the article row — NO location seed: the
    // progress must come from the REAL in-reader save path.
    await page.goto(`${BASE}/#/`);
    await page.reload();
    await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible();
    await seedScrollingMode(page);
    await seedArticleRows(page, [ARTICLE_A]);
    await page.goto(`${BASE}/#/`);
    await page.reload();
    await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible();

    // Baseline (the issue repro, step 3's nav shape): nothing opened →
    // the shell nav is Library/Highlights only.
    await expect(readLink(page)).toHaveCount(0);
    // Marker goes in AFTER the last reload — everything below must stay
    // in this document.
    await plantNoReloadMarker(page);

    // Open through the REAL app path (the row's launch link), then read:
    // real scrolls through the reader's own scroll listener. The second
    // scroll (the cell-2 readToBottom discipline) defeats the mount race
    // where a lone scrollTo fires before the hook's passive effect has
    // registered — a real reader's continuous scrolling always lands
    // post-registration, and latest-wins coalesces the pair into ONE
    // debounced write.
    await libraryRowFor(page, A_ID).locator(`a[href="#/article/${A_ID}"]`).click();
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await page.evaluate(() => window.scrollTo(0, 600));
    await page.waitForTimeout(250);
    await page.evaluate(() => window.scrollTo(0, 600));

    // The debounced location write lands (~1200ms), fires the ONE
    // invalidation, the shell re-derives — the Read destination appears
    // LIVE on the Reader, no reload.
    await expect(readLink(page)).toBeVisible({ timeout: 15_000 });
    await expect(readLink(page)).toHaveAttribute("href", `#/article/${A_ID}`);

    // Return to the Library via the hash nav (the repro's flow — no
    // reload, no seeded shortcut).
    await primaryNav(page).getByRole("link", { name: "Library" }).click();
    await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible();
    await expectNoReload(page, "back on Library");

    // The shell Read destination persisted the journey: present, pointing
    // at the article the READER advanced — and the library surfaces agree
    // (switcher count + the rail entry, the repro's step-3 observations).
    // Issue #240 — In progress is no longer a view: the rail is the
    // in-progress surface, and the switcher agrees the article is not
    // finished.
    await expect(readLink(page)).toBeVisible();
    await expect(readLink(page)).toHaveAttribute("href", `#/article/${A_ID}`);
    await expect(switcherLink(page, "Finished (0)")).toBeVisible();
    await expect(railCardFor(page, A_ID)).toBeVisible();
  });

  test("finishing in-reader rolls Read to the next unfinished live, then hides on the last finish", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    // Two in-progress seeds (the READNAV-05 shape): A most recent → the
    // target; B older → the roll destination. Both rows seeded before the
    // reload; every PROGRESS move below happens in-reader.
    await page.goto(`${BASE}/#/`);
    await page.reload();
    await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible();
    await seedScrollingMode(page);
    await seedArticleRows(page, [ARTICLE_B, ARTICLE_A]);
    await seedLocation(page, B_ID, Math.floor(TOTAL_B * 0.2), "2026-01-02T00:00:00.000Z");
    await seedLocation(page, A_ID, Math.floor(TOTAL_A * 0.3), "2026-01-03T00:00:00.000Z");
    await page.goto(`${BASE}/#/`);
    await page.reload();
    await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible();

    await expect(readLink(page)).toHaveAttribute("href", `#/article/${A_ID}`);

    // Open the target through the REAL link, let the 30% restore settle
    // (the READNAV-03 discipline), then read to the absolute bottom — the
    // reader's scroll-bottom end-pin save.
    await readLink(page).click();
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await plantNoReloadMarker(page);
    // Observable 30% restore settle (issue #185 round 6 — was a guessed
    // 1500ms sleep; the READNAV-03 discipline above).
    await restoredScrollY(page);
    const readToBottom = async () => {
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await page.waitForTimeout(250);
      // Re-assert the bottom so the LAST scheduled save is the end-pin
      // (latest-wins over any restore-straggler scroll events).
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    };
    await readToBottom();

    // The end-pin write lands (~1200ms), the broadcast re-derives: A is
    // finished, the SAME derivation rolls the pointer to B — live, on the
    // Reader, no reload.
    await expect(readLink(page)).toHaveAttribute("href", `#/article/${B_ID}`, {
      timeout: 15_000,
    });
    await expectNoReload(page, "rolled to B");

    // Finish B the same way — the last finish must HIDE the link live
    // (the old behavior kept it until a reload).
    await readLink(page).click();
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    // Observable 20% restore settle (issue #185 round 6 — was a guessed
    // 1500ms sleep).
    await restoredScrollY(page);
    await readToBottom();
    await expect(readLink(page)).toHaveCount(0, { timeout: 15_000 });
    await expectNoReload(page, "hidden after the last finish");

    // Back on the Library the derivation agrees: nothing unfinished.
    await primaryNav(page).getByRole("link", { name: "Library" }).click();
    await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible();
    await expect(readLink(page)).toHaveCount(0);
    await expect(switcherLink(page, "Finished (2)")).toBeVisible();
    await expectNoReload(page, "library agrees");
  });
});
