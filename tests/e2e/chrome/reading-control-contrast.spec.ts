import { showSettingsGroup, showCorrectionButton } from "../settings";
// tests/e2e/chrome/reading-control-contrast.spec.ts
// Issue #192 — the reading-control contrast contract, proven in the real
// browser (jsdom owns no layout/color truth — the theme-appearance.spec
// discipline). The unit layer (tests/unit/settings/readingControlContrast.test.ts)
// polices the palette pairs + the rule source; THIS spec closes the loop:
//
//   RC-01 — the highlight-count badge and the mode toggle RESOLVE to the
//           board-voice tokens in every preset room (computed styles) when
//           the reader bar sits on a band, the toggle's pressed state is the
//           lit brass, and the flip to scrolling keeps the state
//           multi-encoded (aria-pressed + label, never color alone). On the
//           page (the default look) they resolve to the paper voice instead
//           — ink-soft at rest, ink on hover, the accent pressed, the paper
//           focus ring — each ≥ 3:1 on the page's ground in every room.
//   RC-02 — keyboard operation + the visible :focus-visible ring (a real
//           Tab-originated focus — the a11y.spec discipline).
//   RC-03 — reflow: both controls hold their boxes inside the band at the
//           360×640 narrow-phone reference cell (the CSS-pixel-zoom proxy —
//           browser zoom scales the same layout; WCAG 1.4.10).
//
// Badge truth rides the REAL persistence seam: a Dexie-seeded article +
// highlight (the portability helpers — makeArticle/confidentHighlightOn/
// highlightRow/seedRows), the same seam the forced-colors review-panel cell
// proves addressable by URL.
import { test, expect, type Page } from "@playwright/test";
import {
  wipeDatabase,
  openArticle,
  drawerTrigger,
  modeToggle,
  BASE,
} from "../annotations/_fixtures";
import {
  makeArticle,
  confidentHighlightOn,
  highlightRow,
  seedRows,
} from "../portability/_portability";
import { LIBRARY_HEADING } from "../_library";
import { gotoThenReload } from "../_navigation";

const PARAGRAPH =
  "The lighthouse keeper kept a double ledger: one column for the ships that passed, one for the birds, and the trustees never quite worked out which column the weather belonged to.";

/** A y-coordinate safely below the 48px band — the pointer parking spot when
 * a resting (unhovered) control color must be observed. */
const headerClearY = 200;

/** The eight static palettes a (theme, Light/Dark) pick reaches (#169,
 * #170);
 * :root rides the same literals as the default Reading Room Light. Computed colors as rgb() — the
 * serialized form getComputedStyle returns in every engine. */
const ROOMS = [
  {
    name: "Reading Room Light",
    theme: "Reading Room",
    appearance: "Light",
    literal: "light",
    boardSoft: "rgb(185, 198, 189)", // #b9c6bd
    boardText: "rgb(242, 244, 241)", // #f2f4f1
    brassBright: "rgb(201, 162, 78)", // #c9a24e
  },
  {
    name: "Paper Light",
    theme: "Paper",
    appearance: "Light",
    literal: "sepia",
    boardSoft: "rgb(194, 203, 191)", // #c2cbbf
    boardText: "rgb(242, 244, 241)", // #f2f4f1
    brassBright: "rgb(184, 147, 63)", // #b8933f
  },
  {
    name: "Reading Room Dark",
    theme: "Reading Room",
    appearance: "Dark",
    literal: "dark",
    boardSoft: "rgb(159, 176, 162)", // #9fb0a2
    boardText: "rgb(238, 241, 236)", // #eef1ec
    brassBright: "rgb(217, 180, 94)", // #d9b45e
  },
  {
    name: "Marxism Light",
    theme: "Marxism",
    appearance: "Light",
    literal: "marxism-light",
    boardSoft: "rgb(207, 165, 162)", // #cfa5a2
    boardText: "rgb(248, 239, 236)", // #f8efec
    brassBright: "rgb(208, 128, 120)", // #d08078
  },
  {
    name: "Marxism Dark",
    theme: "Marxism",
    appearance: "Dark",
    literal: "marxism-dark",
    boardSoft: "rgb(230, 195, 191)", // #e6c3bf
    boardText: "rgb(248, 239, 236)", // #f8efec
    brassBright: "rgb(232, 164, 155)", // #e8a49b
  },
  {
    name: "Paper Dark",
    theme: "Paper",
    appearance: "Dark",
    literal: "paper-dark",
    boardSoft: "rgb(185, 191, 168)", // #b9bfa8
    boardText: "rgb(241, 236, 224)", // #f1ece0
    brassBright: "rgb(220, 184, 102)", // #dcb866
  },
  {
    name: "High Contrast Light",
    theme: "High Contrast",
    appearance: "Light",
    literal: "high-contrast-light",
    boardSoft: "rgb(211, 221, 214)", // #d3ddd6
    boardText: "rgb(255, 255, 255)", // #ffffff
    brassBright: "rgb(224, 189, 106)", // #e0bd6a
  },
  {
    name: "High Contrast Dark",
    theme: "High Contrast",
    appearance: "Dark",
    literal: "high-contrast-dark",
    boardSoft: "rgb(195, 206, 198)", // #c3cec6
    boardText: "rgb(255, 255, 255)", // #ffffff
    brassBright: "rgb(236, 201, 118)", // #ecc976
  },
] as const;

/** Re-mount the wiped DB, then seed one article + one highlight through the
 * real store (the 10-03 fix: the app must re-declare the schema after the
 * wipe before raw rows can be written). */
async function seedLedger(page: Page, literal: string): Promise<string> {
  await gotoThenReload(page, `${BASE}/#/`);
  await expect(page.getByRole("heading", { name: LIBRARY_HEADING })).toBeVisible();
  const id = `rc-${literal}`;
  const article = makeArticle({
    id,
    title: "Ledger of the Reading Room",
    paragraphs: [PARAGRAPH],
  });
  const anchor = confidentHighlightOn(article);
  await seedRows(page, {
    articles: [article],
    highlights: [highlightRow(id, anchor, `hl-${id}`)],
  });
  return id;
}

/** Pick a preset room (and the reader bar's look) through the real settings
 * path on the article page. */
async function pickRoom(
  page: Page,
  room: (typeof ROOMS)[number],
  look: "On a bar" | "On the page" = "On a bar",
): Promise<void> {
  await page.getByRole("button", { name: "Reading settings" }).click();
  await showSettingsGroup(page, "Theme");
  await expect(page.locator("dialog.settings-panel")).toBeVisible();
  const panel = page.locator("dialog.settings-panel");
  await panel
    .getByRole("group", { name: /^Theme/ })
    .getByRole("radio", { name: room.theme, exact: true })
    .click();
  await panel
    .getByRole("group", { name: /^Light or dark/ })
    .getByRole("radio", { name: room.appearance, exact: true })
    .click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", room.literal);
  await showSettingsGroup(page, "Pages");
  await panel
    .getByRole("group", { name: /^Reader bar/ })
    .getByRole("radio", { name: look, exact: true })
    .check();
  await page.keyboard.press("Escape"); // close the panel; the dialog never carries state
}

test.describe("reading-control contrast (issue #192)", () => {
  test.beforeEach(async ({ page }) => {
    await wipeDatabase(page);
  });

  for (const room of ROOMS) {
    test(`RC-01 ${room.name} (${room.literal}): on a band, badge + toggle resolve to the board voice`, async ({
      page,
    }) => {
      const id = await seedLedger(page, room.literal);
      await openArticle(page, id);
      await showCorrectionButton(page); // the focus walk starts on it
      await pickRoom(page, room);

      // The count badge renders (one seeded highlight) as a lit plate:
      // --lit-text (byte-equal to the band text in every room) on --lit —
      // ≥ 4.5:1 in every room (unit-policied pair), at a legible 12px.
      const badge = page.locator(".annotations-trigger-badge");
      await expect(badge).toBeVisible();
      await expect(badge).toHaveCSS("color", room.boardText);
      await expect(badge).toHaveCSS("font-size", "12px");

      // Paginated default → the pressed toggle carries the LIT brass.
      const toggle = modeToggle(page);
      await expect(toggle).toHaveAttribute("aria-pressed", "true");
      await expect(toggle).toHaveCSS("color", room.brassBright);

      // Flip to scrolling: the resting board-soft voice, state multi-encoded
      // (aria-pressed + the glyph swap — never color alone). The click
      // leaves the pointer over the button, so move it aside before the
      // resting-color assert, then hover to prove the brightened voice.
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-pressed", "false");
      await page.mouse.move(0, headerClearY);
      await expect(toggle).toHaveCSS("color", room.boardSoft);
      await toggle.hover();
      await expect(toggle).toHaveCSS("color", room.boardText);

      // Design critique P2 — keyboard focus on the band draws the LIT metal
      // (--brass-bright, ≥ 3:1 on the band in every room), never the paper
      // ring. A real Tab from the adjacent trigger lands :focus-visible.
      if (test.info().project.name !== "webkit") {
        await page.getByRole("button", { name: "Full page", exact: true }).focus();
        await page.keyboard.press("Tab");
        await expect(toggle).toBeFocused();
        await expect(toggle).toHaveCSS("outline-color", room.brassBright);
      }
    });

    test(`RC-01 ${room.name} (${room.literal}): on the page, the toggle speaks the paper voice`, async ({
      page,
    }) => {
      const id = await seedLedger(page, room.literal);
      await openArticle(page, id);
      await showCorrectionButton(page); // the focus walk starts on it
      await pickRoom(page, room, "On the page");
      await expect(page.locator(".reader-bar")).toHaveAttribute("data-look", "page");

      // The room's paper tokens, resolved by the engine (the presets'
      // literals live in app.css; the contract is the voice, not the hex).
      const paper = await page.evaluate(() => {
        const resolve = (prop: string, token: string) => {
          const probe = document.createElement("div");
          probe.style.setProperty(prop, `var(${token})`);
          document.body.append(probe);
          const value = getComputedStyle(probe).getPropertyValue(prop);
          probe.remove();
          return value;
        };
        return {
          surface: resolve("background-color", "--surface"),
          ink: resolve("color", "--ink"),
          inkSoft: resolve("color", "--ink-soft"),
          accent: resolve("color", "--accent"),
          ring: resolve("color", "--focus-ring"),
        };
      });
      const luminance = (rgb: string) => {
        const [r, g, b] = rgb
          .match(/\d+(\.\d+)?/g)!
          .slice(0, 3)
          .map(Number)
          .map((c) => {
            const v = c / 255;
            return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
          });
        return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
      };
      const contrast = (a: string, b: string) => {
        const hi = Math.max(luminance(a), luminance(b));
        const lo = Math.min(luminance(a), luminance(b));
        return (hi + 0.05) / (lo + 0.05);
      };
      await expect(page.locator(".reader-bar")).toHaveCSS("background-color", paper.surface);
      for (const [label, color] of [
        ["ink-soft", paper.inkSoft],
        ["accent", paper.accent],
        ["focus ring", paper.ring],
      ] as const) {
        expect(contrast(color, paper.surface), `${label} on the page`).toBeGreaterThanOrEqual(3);
      }

      // Paginated default → the pressed toggle carries the accent.
      const toggle = modeToggle(page);
      await expect(toggle).toHaveAttribute("aria-pressed", "true");
      await expect(toggle).toHaveCSS("color", paper.accent);
      // Scrolling: ink-soft at rest, ink on hover.
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-pressed", "false");
      await page.mouse.move(0, headerClearY);
      await expect(toggle).toHaveCSS("color", paper.inkSoft);
      await toggle.hover();
      await expect(toggle).toHaveCSS("color", paper.ink);

      // Focus on the page draws the paper ring, not the board's lit metal.
      if (test.info().project.name !== "webkit") {
        await page.getByRole("button", { name: "Full page", exact: true }).focus();
        await page.keyboard.press("Tab");
        await expect(toggle).toBeFocused();
        await expect(toggle).toHaveCSS("outline-color", paper.ring);
      }
    });
  }

  test("RC-02 keyboard operation + visible focus ring on the mode toggle", async ({ page }) => {
    const id = await seedLedger(page, "light");
    await openArticle(page, id);
    await showCorrectionButton(page); // the focus walk starts on it
    const toggle = modeToggle(page);

    // Keyboard operation on ALL engines: focus + Enter flips the mode.
    await toggle.focus();
    await expect(toggle).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(toggle).toHaveAttribute("aria-pressed", "false");

    // The visible ring: focus the adjacent trigger, ONE real Tab must land on
    // the toggle, and the Tab-originated focus matches :focus-visible — the
    // computed 2px token ring (chromium + firefox; webkit's sequential-nav
    // divergence is the established a11y.spec tabOrder precedent — its
    // keyboard-operation claim is the focus+Enter path above).
    if (test.info().project.name !== "webkit") {
      // Spec #68 (#70) put the Correction view toggle before the mode toggle;
      // #195's Full page button now sits between them, so it is the adjacent
      // trigger.
      await page.getByRole("button", { name: "Full page", exact: true }).focus();
      await page.keyboard.press("Tab");
      await expect(toggle).toBeFocused();
      const ring = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        if (!el) return { style: "none", width: "0px" };
        const cs = getComputedStyle(el);
        return { style: cs.outlineStyle, width: cs.outlineWidth };
      });
      expect(ring.style, "the focused toggle lost its :focus-visible ring").not.toBe("none");
      expect(parseFloat(ring.width)).toBeGreaterThanOrEqual(2);
    }
  });

  test("RC-03 reflow: controls stay inside the band at the 360×640 reference cell", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 640 });
    const id = await seedLedger(page, "light");
    await openArticle(page, id);

    // Issue #212 — the reading tools live in the reader bar.
    const header = (await page.locator(".reader-bar").boundingBox())!;
    const toggle = (await modeToggle(page).boundingBox())!;
    const trigger = (await drawerTrigger(page).boundingBox())!;
    const badge = (await page.locator(".annotations-trigger-badge").boundingBox())!;

    // The band's 48px row is load-bearing geometry (the paginated budget) —
    // the controls must sit inside it, not clip or obscure their neighbors
    // (WCAG 1.4.10 reflow at the narrow cell; browser zoom scales the same
    // CSS-pixel layout).
    const inside = (
      box: { x: number; y: number; width: number; height: number },
      label: string,
    ) => {
      expect(box.x, `${label}: clipped at the band's inline start`).toBeGreaterThanOrEqual(
        header.x - 0.5,
      );
      expect(box.y, `${label}: clipped at the band's block start`).toBeGreaterThanOrEqual(
        header.y - 0.5,
      );
      expect(box.x + box.width, `${label}: overflows the band's inline end`).toBeLessThanOrEqual(
        header.x + header.width + 0.5,
      );
      expect(box.y + box.height, `${label}: overflows the band's block end`).toBeLessThanOrEqual(
        header.y + header.height + 0.5,
      );
    };
    inside(toggle, "mode toggle");
    inside(trigger, "annotations trigger");
    // The badge is a superscript INSIDE the 44px trigger — never outside it.
    inside(badge, "count badge");
    expect(badge.x).toBeGreaterThanOrEqual(trigger.x);
    expect(badge.x + badge.width).toBeLessThanOrEqual(trigger.x + trigger.width + 0.5);

    // The touch target survives the narrow cell (A11Y-07).
    expect(Math.min(toggle.width, toggle.height)).toBeGreaterThanOrEqual(44);
    expect(Math.min(trigger.width, trigger.height)).toBeGreaterThanOrEqual(44);
  });
});
