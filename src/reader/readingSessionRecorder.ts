// src/reader/readingSessionRecorder.ts
// Issue #34 — the reading-session accumulator: pure domain logic behind the
// useReadingSession hook. ONE recorder instance per visit; it turns a stream
// of activity pulses into { startOffset, endOffset, activeSeconds } for the
// append-only ReadingSessionRecord (decision #24).
//
// Accrual model (idle-capped active time — CONTEXT.md "Time read"):
//   - `begin` seeds the activity clock — the open itself is the first
//     heartbeat, so the first idleCapMs of a visit accrue unconditionally
//     (a reader who silently reads a short article is not punished for
//     generating no events).
//   - Every `activity` pulse credits elapsed time up to NOW bounded by the
//     PREVIOUS pulse's quiet-stretch cap, then re-arms the cap. Time beyond
//     the cap (a parked tab) is skipped forward — never credited
//     retroactively.
//   - Issue #210 — the cap scales with the text in view: a quiet stretch
//     counts no longer than the visible text should take to read at the
//     Estimated reading time pace, never less than idleCapMs (the floor) and
//     never more than QUIET_CAP_CEILING_MS. The visible-text provider is
//     consulted only once a stretch outlives the floor, so pulses inside the
//     floor (every scroll event) do no layout work.
//   - Issue #210 — `pause` stops crediting the moment the reading leaves
//     the front (hidden document, window blur); the next pulse resumes.
//     `setListening(true)` credits every moment regardless of input while
//     read-aloud plays (listening is reading — ADR 0001).
//     The identical model runs in both reading modes because the mode layer
//     (the hook) supplies the pulses: scroll in scrolling mode, page turns
//     via onAnchorChange in paginated mode.
//   - `creditToNow` is the same credit step without a pulse — the flush
//     ticker and the terminal flush call it so persisted totals stay fresh.
//
// Flush discipline lives in the hook; the recorder is read-only truth: it
// builds the row snapshot (`toRecord`), reports whether anything changed
// since the last write (`dirtySinceWrite`), and reports dormancy
// (`isDormant` — no pulse AND no credited time) so the hook can coalesce
// React StrictMode's twin mount/unmount into ONE visit instead of two rows.
//
// PURE domain logic — no DOM, no React, no Dexie. `now` and `uuid` are
// injectable so truth-table tests are deterministic without fake timers.
import type { ReadingSessionRecord } from "../content/schema";
import { READING_PACE_GRAPHEMES_PER_MINUTE } from "../ingestion/library/readingStats";

/** Idle cap floor (ms): a quiet stretch always counts at least this long,
 * and activity-free time beyond the (scaled) cap stops accruing — a parked
 * tab never inflates activeSeconds (issue #34 AC 2). */
export const IDLE_CAP_MS = 60_000;

/** Issue #210 — the ceiling on a quiet stretch however much text is in view:
 * a page that "should take" longer than this is still parked past it. */
export const QUIET_CAP_CEILING_MS = 10 * 60_000;

/**
 * quietStretchCapMs — how long a quiet stretch may count with `graphemes`
 * of text in view: their reading time at the Estimated reading time pace
 * (READING_PACE_GRAPHEMES_PER_MINUTE — the one shared pace), clamped to
 * [floorMs, QUIET_CAP_CEILING_MS]. Non-finite or negative input reads as no
 * text (the floor).
 */
export function quietStretchCapMs(graphemes: number, floorMs: number = IDLE_CAP_MS): number {
  const g = Number.isFinite(graphemes) && graphemes > 0 ? graphemes : 0;
  const readMs = (g * 60_000) / READING_PACE_GRAPHEMES_PER_MINUTE;
  return Math.min(Math.max(readMs, floorMs), Math.max(floorMs, QUIET_CAP_CEILING_MS));
}

export interface ReadingSessionRecorderDeps {
  /** Injectable clock (ms epoch). Defaults to Date.now. */
  now?: () => number;
  /** Idle-cap floor override (tests). Defaults to IDLE_CAP_MS. */
  idleCapMs?: number;
  /** Issue #210 — the grapheme count of the text currently in view (the
   * visible page / the blocks intersecting the viewport). Read only when a
   * quiet stretch outlives the floor. Absent: the cap stays at the floor. */
  visibleGraphemes?: () => number;
  /** Injectable per-visit identity. Defaults to crypto.randomUUID with a
   * Math.random fallback for non-secure contexts. */
  uuid?: () => string;
}

export interface ReadingSessionBeginInput {
  /** The canonical offset the visit opens at (0 on a fresh open; the hook
   * reads the live anchor). The FIRST activity pulse supersedes it — the
   * honest "where the visit started" is the first position actually seen
   * (e.g. a restore jump lands before the first pulse). */
  initialOffset: number;
}

function defaultUuid(): string {
  const c = globalThis.crypto as Crypto | undefined;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  // Non-secure-context fallback — collision risk is negligible for a
  // single-user local library.
  return `session-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * ReadingSessionRecorder — one visit's accrual state. The hook owns the
 * lifecycle: begin on article-ready, activity pulses from reader input,
 * creditToNow + toRecord at flush points, end via the hook (dormant sessions
 * are stashed by the hook for the rebegin guard — never flushed as rows).
 */
export class ReadingSessionRecorder {
  readonly articleId: string;
  private readonly now: () => number;
  private readonly idleCapMs: number;
  private readonly uuid: () => string;
  private readonly visibleGraphemes: (() => number) | undefined;
  private readonly visitId: string;

  private startedAtMs = 0;
  private lastActivityAtMs: number | null = null;
  private creditedUntilMs = 0;
  private creditedMs = 0;
  private startOffset = 0;
  private startOffsetConfirmed = false;
  private lastOffset = 0;
  private activityCount = 0;
  private dirty = true;
  /** Issue #210 — the reading is not in front: nothing credits until a pulse. */
  private paused = false;
  /** Issue #210 — read-aloud is playing: every moment credits. */
  private listening = false;

  constructor(articleId: string, deps: ReadingSessionRecorderDeps = {}) {
    this.articleId = articleId;
    this.now = deps.now ?? Date.now;
    this.idleCapMs = deps.idleCapMs ?? IDLE_CAP_MS;
    this.uuid = deps.uuid ?? defaultUuid;
    this.visibleGraphemes = deps.visibleGraphemes;
    // The visit identity is generated ONCE per recorder — every row
    // snapshot of this visit carries the same primary key (the append-only
    // upsert discipline: one row per visit, refined in place).
    this.visitId = this.uuid();
  }

  /** Begin the visit. Seeds the idle window (the open is a heartbeat). */
  begin(input: ReadingSessionBeginInput): void {
    const t = this.now();
    this.startedAtMs = t;
    this.lastActivityAtMs = t;
    this.creditedUntilMs = t;
    this.startOffset = Math.max(0, Math.floor(input.initialOffset) || 0);
    this.startOffsetConfirmed = false; // the first pulse supersedes this seed
    this.lastOffset = this.startOffset;
    this.activityCount = 0;
    this.paused = false;
    this.listening = false;
    this.dirty = true;
  }

  /** The per-visit identity stamped into every row snapshot. */
  get id(): string {
    return this.visitId;
  }

  /**
   * One reader-input pulse (scroll, page turn, pointer/key presence,
   * visibility-visible). Credits elapsed time bounded by the PREVIOUS
   * pulse's idle cap, then re-arms the window. `offset` (canonical D-05)
   * updates the end position and — on the first pulse — the start position.
   */
  activity(offset?: number): void {
    this.creditToNow();
    // A pulse is the reader in front again (issue #210): resume. The paused
    // gap was already skipped forward by creditToNow — never credited.
    this.paused = false;
    const t = this.now();
    this.lastActivityAtMs = t;
    this.creditedUntilMs = Math.max(this.creditedUntilMs, t);
    this.activityCount += 1;
    this.dirty = true;
    if (offset !== undefined && Number.isFinite(offset) && offset >= 0) {
      const o = Math.floor(offset);
      this.lastOffset = o;
      if (!this.startOffsetConfirmed) {
        this.startOffset = o;
        this.startOffsetConfirmed = true;
      }
    }
  }

  /**
   * Credit accrued time up to NOW without re-arming the idle window (the
   * flush ticker / terminal flush). Bounded by the idle cap exactly like the
   * pulse path; the uncredited idle tail is skipped forward so a later
   * flush can never retroactively count it.
   */
  creditToNow(): void {
    if (this.lastActivityAtMs === null) return;
    const t = this.now();
    let bound: number;
    if (this.paused) {
      bound = this.creditedUntilMs; // not in front — nothing accrues
    } else if (this.listening) {
      bound = t; // read-aloud plays — every moment is reading
    } else {
      const quietMs = t - this.lastActivityAtMs;
      // Inside the floor the cap cannot bind — skip the provider (it reads
      // layout) so the per-scroll pulse path stays cheap.
      const capMs =
        quietMs <= this.idleCapMs || !this.visibleGraphemes
          ? this.idleCapMs
          : quietStretchCapMs(this.visibleGraphemes(), this.idleCapMs);
      bound = Math.min(t, this.lastActivityAtMs + capMs);
    }
    if (bound > this.creditedUntilMs) {
      this.creditedMs += bound - this.creditedUntilMs;
      this.dirty = true;
    }
    this.creditedUntilMs = Math.max(this.creditedUntilMs, t);
  }

  /**
   * Issue #210 — the reading left the front (document hidden, window blur):
   * credit up to this moment, then nothing until the next pulse. Not a
   * pulse itself — a pause never makes a dormant visit non-dormant.
   */
  pause(): void {
    this.creditToNow();
    this.paused = true;
  }

  /**
   * Issue #210 — read-aloud started (true) or stopped (false). While
   * listening every moment credits regardless of input; the switch itself
   * credits the stretch before it under the old rule, and re-arms the quiet
   * window at the switch (the end of listening is the last sign of reading).
   * A stop while paused stays paused (the hide that stopped the voice wins).
   * Not counted as an input pulse, so it never breaks dormant coalescing.
   */
  setListening(listening: boolean): void {
    if (listening === this.listening) return;
    this.creditToNow();
    this.listening = listening;
    if (listening) this.paused = false;
    if (!this.paused) {
      const t = this.now();
      this.lastActivityAtMs = t;
      this.creditedUntilMs = Math.max(this.creditedUntilMs, t);
    }
    this.dirty = true;
  }

  /**
   * Dormant = the visit produced no reader-input pulse AND no credited
   * time. The hook stashes dormant sessions instead of flushing them and
   * revives the stash when the same article reopens within the rebegin
   * guard — a StrictMode twin mount (or a bounce-remount) is ONE visit,
   * not two rows.
   */
  isDormant(): boolean {
    return this.activityCount === 0 && this.creditedMs === 0;
  }

  /** True if credit/activity changed since the last markWritten — the flush
   * ticker skips no-op writes (idle tabs write nothing). */
  dirtySinceWrite(): boolean {
    return this.dirty;
  }

  /** Called by the flusher after a successful put (the dirty reset). */
  markWritten(): void {
    this.dirty = false;
  }

  /**
   * Snapshot the current row (creditToNow first if you need fresh totals —
   * the flusher does). endedAt is the snapshot moment: the row is upserted
   * per flush, so endedAt reads "last flushed moment of the visit".
   */
  toRecord(): ReadingSessionRecord {
    const endedMs = this.now();
    return {
      schemaVersion: 1,
      id: this.visitId,
      articleId: this.articleId,
      startedAt: new Date(this.startedAtMs).toISOString(),
      endedAt: new Date(endedMs).toISOString(),
      startOffset: this.startOffset,
      endOffset: this.lastOffset,
      activeSeconds: Math.floor(this.creditedMs / 1000),
    };
  }
}
