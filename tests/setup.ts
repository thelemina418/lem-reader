import "@testing-library/jest-dom/vitest";
import { configure } from "@testing-library/dom";

// Issue #135 — the one place Testing Library's async wait (`findBy*`,
// `waitFor`) is raised from its 1,000 ms default. On the shared box at load
// 20–25, jsdom renders that settle in tens of ms on a quiet box took >1 s and
// failed on budget alone. Waits that deliberately prove immediacy keep their
// own, lower `{ timeout }`; ones that need longer keep a higher one (e.g.
// tests/unit/annotations/highlight-controls.test.tsx's file-level 5 s).
configure({ asyncUtilTimeout: 3_000 });

// Model a supported browser for fake-speech component tests. Browser-policy
// tests override this getter explicitly; jsdom supplies no actual audio.
Object.defineProperty(navigator, "userAgent", {
  configurable: true,
  get: () => "Mozilla/5.0 Chrome/157.0.0.0 Safari/537.36",
});

// jsdom does NOT implement IntersectionObserver (used by SectionAnnouncer in
// Plan 02-03). Polyfill a minimal stub so component tests that render
// ArticleView (which mounts SectionAnnouncer) don't crash. The stub records
// observed elements but never fires callbacks — the actual scroll-spy
// behavior is proven by tests/e2e/section-announce.spec.ts in real browsers
// (Pitfall 2 — jsdom is not authoritative for layout/intersection).
if (typeof globalThis.IntersectionObserver === "undefined") {
  class IntersectionObserverStub {
    readonly root: Element | Document | null = null;
    readonly rootMargin: string = "";
    readonly thresholds: ReadonlyArray<number> = [];
    private elements: Set<Element> = new Set();
    observe(el: Element) {
      this.elements.add(el);
    }
    unobserve(el: Element) {
      this.elements.delete(el);
    }
    disconnect() {
      this.elements.clear();
    }
    takeRecords(): IntersectionObserverEntry[] {
      return [];
    }
  }
  globalThis.IntersectionObserver =
    IntersectionObserverStub as unknown as typeof IntersectionObserver;
}

// jsdom does NOT implement requestAnimationFrame either in some versions.
// Polyfill to ensure SectionAnnouncer's rAF-throttled scroll handler works.
if (typeof globalThis.requestAnimationFrame === "undefined") {
  globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
    return setTimeout(() => cb(Date.now()), 16) as unknown as number;
  }) as typeof requestAnimationFrame;
  globalThis.cancelAnimationFrame = ((id: number) => {
    clearTimeout(id as unknown as ReturnType<typeof setTimeout>);
  }) as typeof cancelAnimationFrame;
}

// jsdom does NOT implement ResizeObserver (introduced in Phase 3 by
// src/measurement/triggers.ts). Polyfill a minimal stub so component tests
// that render ArticleView (which mounts useMeasurement → TriggerCoalescer)
// don't crash. The stub records observed elements but never fires callbacks
// — the actual measurement behavior is proven by tests/e2e/measurement/*
// in real browsers (Pitfall 2 — jsdom is not authoritative for layout).
if (typeof globalThis.ResizeObserver === "undefined") {
  class ResizeObserverStub {
    private elements: Set<Element> = new Set();
    observe(el: Element) {
      this.elements.add(el);
    }
    unobserve(el: Element) {
      this.elements.delete(el);
    }
    disconnect() {
      this.elements.clear();
    }
  }
  globalThis.ResizeObserver = ResizeObserverStub as unknown as typeof ResizeObserver;
}

// Semantic popover visibility only; native top-layer placement and modal
// containment are verified in Playwright, never inferred from this stub.
// Node-only suites share this setup but have no DOM to polyfill.
if (
  typeof HTMLElement !== "undefined" &&
  typeof HTMLElement.prototype.showPopover === "undefined"
) {
  HTMLElement.prototype.showPopover = function () {
    this.style.display = "block";
  };
  HTMLElement.prototype.hidePopover = function () {
    this.style.removeProperty("display");
  };
}

// jsdom's document.fonts implementation is a stub FontFaceSet whose
// `loadingdone` event never fires. Phase 3's TriggerCoalescer registers a
// listener via addEventListener — defend against the event target not
// existing by leaving the registration in place (the stub accepts the call
// silently; real browsers deliver the event). No polyfill needed beyond
// jsdom's default FontFaceSet; this comment documents the contract.

// The library snapshot and the Notebook's classification are kept for the
// page session (a later surface starts from them). Each test is its own
// session: forget both after every test so no test starts from another's
// library.
import { afterEach } from "vitest";
import { forgetSession } from "../src/ui/sessionMemory";
afterEach(() => forgetSession());
