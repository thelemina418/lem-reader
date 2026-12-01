// Issue #102 — the Annotations list renders from a deferred (time-sliced)
// update: a filter, sort or search change commits the controls first and
// the rows a moment later, with the list marked aria-busy in between. A
// control change in a spec is a discrete event, so by the time the action
// resolves the list is either already caught up or marked busy; waiting
// for "not busy" and THEN reading once asserts what the panel says is
// settled — an order or count that is wrong once the list claims to be
// settled fails, instead of being retried until it happens to match.
import { expect, type Page } from "@playwright/test";

export async function reviewListSettled(page: Page): Promise<void> {
  await expect(page.locator(".review-list")).not.toHaveAttribute("aria-busy", "true");
}
