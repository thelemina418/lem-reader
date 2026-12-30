// The study-and-review spec, batch 4: Settings shows one group at a time beside
// an undimmed page, with search; the look is square; the paged page spends less
// on its insets with a mouse and keeps the tall footer on a phone.
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { prepareFreshPage } from "../portability/_portability";
import { BASE } from "../_base";
import { openSettingsPanel, showSettingsGroup } from "../settings";

test.beforeEach(async ({ page }) => {
  await prepareFreshPage(page);
  await page.goto(`${BASE}/#/article/essay-long-form`);
  await expect(page.locator(".page-indicator")).toBeVisible();
});

test("the panel sits at the side without dimming, searches, and closes by layers", async ({
  page,
}) => {
  const panel = await openSettingsPanel(page);
  const box = (await panel.boundingBox())!;
  const width = await page.evaluate(() => document.documentElement.clientWidth);
  expect(Math.abs(box.x + box.width - width)).toBeLessThan(2);
  expect(await panel.evaluate((el) => getComputedStyle(el, "::backdrop").backgroundColor)).toBe(
    "rgba(0, 0, 0, 0)",
  );

  const search = panel.getByLabel("Search settings");
  await search.fill("margin");
  await expect(panel.getByRole("checkbox", { name: "Show notes in the margin" })).toBeVisible();
  await expect(panel.getByRole("group", { name: "Typeface" })).toBeHidden();
  await search.press("Enter");
  await expect(panel.getByRole("checkbox", { name: "Show notes in the margin" })).toBeFocused();
  const axe = await new AxeBuilder({ page }).include("dialog.settings-panel").analyze();
  expect(axe.violations.filter((v) => ["serious", "critical"].includes(v.impact ?? ""))).toEqual(
    [],
  );

  await search.focus();
  await page.keyboard.press("Escape");
  await expect(panel).toBeVisible();
  await expect(search).toHaveValue("");
  await expect(panel.getByRole("group", { name: "Typeface" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
});

test("nothing on the page or in Settings has a round corner but a slot's circle", async ({
  page,
}) => {
  await openSettingsPanel(page);
  for (const group of ["Text", "Theme", "Pages", "Highlights"] as const) {
    await showSettingsGroup(page, group);
    const round = await page.evaluate(() =>
      Array.from(document.querySelectorAll<HTMLElement>("body *"))
        .filter((el) => el.checkVisibility() && !el.matches("[type=radio], [type=checkbox]"))
        .filter((el) => getComputedStyle(el).borderTopLeftRadius !== "0px")
        .map((el) => `${el.tagName}.${el.className}`),
    );
    expect(round, group).toEqual([]);
  }
});

test("the paged page spends 8px above the text and 32px below; a phone keeps 48px below", async ({
  page,
}) => {
  const insets = () =>
    page.evaluate(() => {
      const main = getComputedStyle(document.querySelector("main#main")!);
      const px = (name: string) =>
        parseFloat(getComputedStyle(document.documentElement).getPropertyValue(name)) || 0;
      return {
        top: parseFloat(main.paddingTop) - px("--ribbon-top"),
        bottom: parseFloat(main.paddingBottom) - px("--ribbon-bottom"),
      };
    });
  expect(await insets()).toEqual({ top: 8, bottom: 32 });
  // The indicator sits inside the footer, under the page.
  const page1 = (await page.locator(".article-body.paginated-surface").boundingBox())!;
  const label = (await page.locator(".page-indicator").boundingBox())!;
  expect(label.y).toBeGreaterThanOrEqual(page1.y + page1.height);
  expect(label.y + label.height).toBeLessThanOrEqual(page.viewportSize()!.height);

  await page.setViewportSize({ width: 390, height: 800 });
  expect(await insets()).toEqual({ top: 8, bottom: 48 });
});
