// src/reader/prefetch/preparedChapters.ts
// Issue #205 — the chapters prepared around the one being read: at most the
// previous, current and next chapter of a book. An entry holds the chapter as
// stored (article + corrections, so an open needs no database read) and,
// when it was prepared offscreen, the measured view of its first pages —
// valid only for the exact text (revision + corrections fingerprint) and the
// exact layout inputs (typography + viewport) it was measured under.
//
// Pure data: no DOM, no React. The hook (useChapterPrefetch) owns one
// instance per reader and decides when to fill and empty it.
import type { CanonicalArticle, Correction } from "../../content/schema";
import type { MeasurementResult } from "../../measurement/types";
import type { ReaderSettings } from "../../content/schema";
import type { PageState } from "../PaginatedSurface";

/** At most previous, current and next. */
export const PREPARED_CHAPTER_LIMIT = 3;
/** The next chapter is prepared once the reader is on the last three pages. */
export const PREPARE_WITHIN_LAST_PAGES = 3;

export interface PreparedChapter {
  readonly original: CanonicalArticle;
  readonly corrections: readonly Correction[];
  /** The measured first scope, when prepared offscreen. */
  readonly layout?: PreparedLayout;
}

export interface PreparedLayout {
  readonly view: MeasurementResult;
  /** Text identity the view was measured over. */
  readonly revision: number;
  readonly fingerprint: string;
  /** layoutKey() of the inputs it was measured under. */
  readonly key: string;
}

/**
 * The typography and viewport inputs a prepared layout depends on. Any
 * change (a setting, a resize, a rotation) yields a different key, so a view
 * measured under the old inputs is never used.
 */
export function layoutKey(
  settings: Pick<ReaderSettings, "font" | "size" | "measure" | "spacing">,
  viewport: { width: number; height: number },
): string {
  return [
    settings.font,
    settings.size,
    settings.measure,
    settings.spacing,
    `${viewport.width}x${viewport.height}`,
  ].join("|");
}

/** True on the last PREPARE_WITHIN_LAST_PAGES pages of the chapter. A
 * surface that splits the chapter into scopes says whether this is its last
 * scope; a single-scope surface leaves it undefined (it is). */
export function nearChapterEnd(state: PageState | null): boolean {
  if (state === null || state.total < 1) return false;
  if (state.inLastScope === false) return false;
  return state.total - state.page < PREPARE_WITHIN_LAST_PAGES;
}

export class PreparedChapters {
  private readonly entries = new Map<string, PreparedChapter>();

  get(id: string): PreparedChapter | undefined {
    return this.entries.get(id);
  }

  has(id: string): boolean {
    return this.entries.has(id);
  }

  ids(): string[] {
    return [...this.entries.keys()];
  }

  /** Store the chapter's data. A layout already measured for the same text
   * is kept; new text drops it. */
  put(original: CanonicalArticle, corrections: readonly Correction[]): void {
    const previous = this.entries.get(original.id);
    const sameText =
      previous !== undefined &&
      previous.original === original &&
      previous.corrections === corrections;
    this.entries.set(original.id, {
      original,
      corrections,
      ...(sameText && previous.layout ? { layout: previous.layout } : {}),
    });
    this.trim();
  }

  /** Attach a measured view to a stored chapter (ignored if it is gone). */
  setLayout(id: string, layout: PreparedLayout): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    this.entries.set(id, { ...entry, layout });
  }

  /** The prepared view, only when it matches this text and these inputs. */
  layoutFor(
    id: string,
    revision: number,
    fingerprint: string | undefined,
    key: string,
  ): MeasurementResult | null {
    const layout = this.entries.get(id)?.layout;
    if (!layout) return null;
    if (layout.revision !== revision || layout.fingerprint !== (fingerprint ?? "")) return null;
    if (layout.key !== key) return null;
    return layout.view;
  }

  /** Typography or viewport changed: every measured view is stale. The
   * chapters' data stays. */
  dropLayouts(): void {
    for (const [id, entry] of this.entries) {
      if (entry.layout)
        this.entries.set(id, { original: entry.original, corrections: entry.corrections });
    }
  }

  delete(id: string): void {
    this.entries.delete(id);
  }

  /** Keep only the given chapters (previous / current / next). */
  retain(ids: readonly (string | undefined)[]): void {
    const keep = new Set(ids.filter((id): id is string => id !== undefined));
    for (const id of [...this.entries.keys()]) if (!keep.has(id)) this.entries.delete(id);
  }

  clear(): void {
    this.entries.clear();
  }

  /** Oldest entries go first if more than the limit were stored. */
  private trim(): void {
    while (this.entries.size > PREPARED_CHAPTER_LIMIT) {
      const oldest = this.entries.keys().next().value as string;
      this.entries.delete(oldest);
    }
  }
}

/**
 * Run `task` when the browser is idle (requestIdleCallback), or after a short
 * timeout where it is unavailable (WebKit). Returns a cancel function.
 */
export function whenIdle(task: () => void, timeoutMs = 1000): () => void {
  const w = window as Window &
    Partial<Pick<typeof globalThis, "requestIdleCallback" | "cancelIdleCallback">>;
  if (typeof w.requestIdleCallback === "function" && typeof w.cancelIdleCallback === "function") {
    const handle = w.requestIdleCallback(() => task(), { timeout: timeoutMs });
    return () => w.cancelIdleCallback!(handle);
  }
  const handle = window.setTimeout(task, 50);
  return () => window.clearTimeout(handle);
}
