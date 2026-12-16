// tests/unit/readingSessionRecorder.test.ts
// Issue #34 — the reading-session accumulator truth tables (pure domain
// logic, injectable clock — no DOM, no Dexie, no fake timers):
//   - accrual: time between activity pulses credits; begin seeds the idle
//     window so the open itself is the first heartbeat
//   - idle cap: activity-free time beyond IDLE_CAP_MS stops accruing and is
//     never credited retroactively (a parked tab does not inflate the count)
//   - resume: a pulse after an idle gap re-arms the window
//   - offsets: the first pulse confirms startOffset; endOffset tracks the
//     last pulse
//   - dormancy: no pulse AND no credited time (the StrictMode twin-mount
//     signal — decided BEFORE the terminal credit, the endActive ordering
//     contract)
//   - identity + row shape: one stable visit id across every snapshot;
//     activeSeconds floors; schemaVersion literal
import { describe, expect, it } from "vitest";
import {
  ReadingSessionRecorder,
  IDLE_CAP_MS,
  QUIET_CAP_CEILING_MS,
  quietStretchCapMs,
} from "../../src/reader/readingSessionRecorder";
import { READING_PACE_GRAPHEMES_PER_MINUTE } from "../../src/ingestion/library/readingStats";

/** A manually-advanced clock: deterministic truth tables without timers. */
function manualClock(startAt = 0): { now(): number; advance(ms: number): void } {
  let t = startAt;
  return {
    now: () => t,
    advance: (ms: number) => {
      t += ms;
    },
  };
}

function makeRecorder(
  clock: ReturnType<typeof manualClock>,
  overrides: { idleCapMs?: number; uuid?: () => string; visibleGraphemes?: () => number } = {},
): ReadingSessionRecorder {
  const rec = new ReadingSessionRecorder("session-article", {
    now: clock.now,
    idleCapMs: overrides.idleCapMs,
    uuid: overrides.uuid,
    visibleGraphemes: overrides.visibleGraphemes,
  });
  rec.begin({ initialOffset: 0 });
  return rec;
}

describe("ReadingSessionRecorder — accrual (issue #34)", () => {
  it("credits the time between activity pulses", () => {
    const clock = manualClock();
    const rec = makeRecorder(clock);

    clock.advance(10_000);
    rec.activity(100); // pulse at t=10s
    clock.advance(15_000);
    rec.activity(200); // pulse at t=25s
    rec.creditToNow();

    expect(rec.toRecord().activeSeconds).toBe(25);
  });

  it("begin seeds the idle window — silent time right after the open accrues", () => {
    const clock = manualClock();
    const rec = makeRecorder(clock);

    clock.advance(20_000); // no pulse at all — just the seeded window
    rec.creditToNow();

    expect(rec.toRecord().activeSeconds).toBe(20);
  });

  it("idle time past the cap stops accruing (a parked tab does not inflate)", () => {
    const clock = manualClock();
    const rec = makeRecorder(clock);

    clock.advance(30_000);
    rec.activity(50); // last heartbeat at t=30s
    clock.advance(300_000); // parked for 5 minutes
    rec.creditToNow();

    // Credited: 30s before the pulse + the 60s cap window — never the
    // remaining 270s of parking.
    expect(rec.toRecord().activeSeconds).toBe(30 + IDLE_CAP_MS / 1000);
  });

  it("idle time is never credited retroactively — a later flush cannot resurrect it", () => {
    const clock = manualClock();
    const rec = makeRecorder(clock);

    clock.advance(10_000);
    rec.activity(10);
    clock.advance(120_000); // idle past the cap
    rec.creditToNow(); // first flush lands AFTER the parking
    const afterIdle = rec.toRecord().activeSeconds;

    clock.advance(120_000); // still parked
    rec.creditToNow(); // a second flush must add nothing

    expect(afterIdle).toBe(10 + IDLE_CAP_MS / 1000);
    expect(rec.toRecord().activeSeconds).toBe(10 + IDLE_CAP_MS / 1000);
  });

  it("a pulse after an idle gap re-arms the window and accrues again", () => {
    const clock = manualClock();
    const rec = makeRecorder(clock);

    clock.advance(10_000);
    rec.activity(10);
    clock.advance(120_000); // parked past the cap
    rec.activity(20); // the reader returns — heartbeat at t=130s
    clock.advance(30_000);
    rec.activity(30);
    rec.creditToNow();

    expect(rec.toRecord().activeSeconds).toBe(10 + IDLE_CAP_MS / 1000 + 30);
  });

  it("activeSeconds floors fractional credit", () => {
    const clock = manualClock();
    const rec = makeRecorder(clock);

    clock.advance(1_499);
    rec.creditToNow();

    expect(rec.toRecord().activeSeconds).toBe(1);
  });
});

describe("ReadingSessionRecorder — offsets (issue #34)", () => {
  it("the first pulse confirms startOffset, superseding the begin seed", () => {
    const clock = manualClock();
    const rec = new ReadingSessionRecorder("session-article", { now: clock.now });
    rec.begin({ initialOffset: 0 });

    clock.advance(5_000);
    rec.activity(4_210); // a restore jump lands the reader at 4210

    expect(rec.toRecord().startOffset).toBe(4_210);
  });

  it("startOffset stays at the first pulse while endOffset tracks the last", () => {
    const clock = manualClock();
    const rec = makeRecorder(clock);

    rec.activity(100);
    clock.advance(1_000);
    rec.activity(500);
    clock.advance(1_000);
    rec.activity(900);

    const record = rec.toRecord();
    expect(record.startOffset).toBe(100);
    expect(record.endOffset).toBe(900);
  });

  it("a pulseless visit keeps the begin offsets", () => {
    const clock = manualClock();
    const rec = new ReadingSessionRecorder("session-article", { now: clock.now });
    rec.begin({ initialOffset: 320 });

    clock.advance(2_000);
    rec.creditToNow();

    const record = rec.toRecord();
    expect(record.startOffset).toBe(320);
    expect(record.endOffset).toBe(320);
  });
});

describe("ReadingSessionRecorder — dormancy + write discipline (issue #34)", () => {
  it("a pulseless, uncredited session is dormant; the terminal credit ordering keeps it so", () => {
    const clock = manualClock();
    const rec = makeRecorder(clock);

    // The endActive ordering contract: dormancy is decided BEFORE the
    // terminal creditToNow — the seeded idle window would otherwise credit
    // a sub-tick sliver and flip the flag (breaking the StrictMode
    // twin-mount coalescing).
    clock.advance(5);
    expect(rec.isDormant()).toBe(true);

    // After a credit the recorder honestly reports non-dormancy (credited
    // time exists) — which is exactly why endActive checks first.
    rec.creditToNow();
    expect(rec.isDormant()).toBe(false);
    expect(rec.toRecord().activeSeconds).toBe(0);
  });

  it("any pulse ends dormancy; credited time ends dormancy", () => {
    const clock = manualClock();
    const pulsed = makeRecorder(clock);
    pulsed.activity(0);
    expect(pulsed.isDormant()).toBe(false);

    const clock2 = manualClock();
    const ticked = makeRecorder(clock2);
    clock2.advance(15_000);
    ticked.creditToNow(); // a ticker flush landed real credit
    expect(ticked.isDormant()).toBe(false);
  });

  it("the visit id is stable across every snapshot (the upsert key)", () => {
    const clock = manualClock();
    const ids: string[] = [];
    let n = 0;
    const rec = makeRecorder(clock, { uuid: () => `visit-${(n += 1)}` });
    ids.push(rec.id, rec.toRecord().id);
    clock.advance(1_000);
    rec.activity(5);
    ids.push(rec.toRecord().id);

    expect(ids).toEqual(["visit-1", "visit-1", "visit-1"]);
  });

  it("dirty tracks writes: begin is dirty, markWritten cleans, pulses re-dirty", () => {
    const clock = manualClock();
    const rec = makeRecorder(clock);

    expect(rec.dirtySinceWrite()).toBe(true);
    rec.markWritten();
    expect(rec.dirtySinceWrite()).toBe(false);

    // The parked-tab write-churn shape: the cap window after the last
    // heartbeat credits ONCE (the flush that lands the capped totals), and
    // every later idle flush adds nothing — no dirty, no write.
    clock.advance(10_000);
    rec.activity(7);
    rec.markWritten();
    clock.advance(60_000); // idle past the cap
    rec.creditToNow();
    expect(rec.dirtySinceWrite()).toBe(true); // capped totals land once
    rec.markWritten();
    clock.advance(600_000); // still parked
    rec.creditToNow();
    expect(rec.dirtySinceWrite()).toBe(false); // no write churn
    clock.advance(1_000);
    rec.activity(9);
    expect(rec.dirtySinceWrite()).toBe(true);
  });

  it("the record snapshot carries the schemaVersion literal and ISO timestamps", () => {
    const clock = manualClock(1_758_000_000_000);
    const rec = makeRecorder(clock);
    clock.advance(1_000);
    rec.activity(3);
    const record = rec.toRecord();

    expect(record.schemaVersion).toBe(1);
    expect(record.articleId).toBe("session-article");
    expect(record.startedAt).toBe("2025-09-16T05:20:00.000Z");
    expect(new Date(record.endedAt).getTime()).toBeGreaterThan(
      new Date(record.startedAt).getTime(),
    );
    expect(record.activeSeconds).toBe(1);
  });
});

describe("ReadingSessionRecorder — not in front (issue #210)", () => {
  it("pause stops crediting immediately — not a cap-length later", () => {
    const clock = manualClock();
    const rec = makeRecorder(clock);

    clock.advance(10_000);
    rec.activity(10);
    clock.advance(5_000);
    rec.pause(); // hidden / blur at t=15s
    clock.advance(50_000); // well inside the old 60s cap
    rec.creditToNow();

    expect(rec.toRecord().activeSeconds).toBe(15);
  });

  it("the return pulse resumes accrual without crediting the away gap (no double credit)", () => {
    const clock = manualClock();
    const rec = makeRecorder(clock);

    clock.advance(10_000);
    rec.pause();
    clock.advance(40_000);
    rec.creditToNow(); // a flush tick while away adds nothing
    expect(rec.toRecord().activeSeconds).toBe(10);
    rec.activity(20); // return (visible / focus) at t=50s
    rec.activity(20); // a second pulse at the same instant adds nothing
    clock.advance(20_000);
    rec.creditToNow();
    rec.creditToNow(); // repeated flushes never re-credit

    expect(rec.toRecord().activeSeconds).toBe(10 + 20);
  });

  it("a pause is not a pulse — a paused-at-open visit stays dormant", () => {
    const clock = manualClock();
    const rec = makeRecorder(clock);

    rec.pause();
    clock.advance(30_000);
    rec.creditToNow();

    expect(rec.isDormant()).toBe(true);
    expect(rec.toRecord().activeSeconds).toBe(0);
  });
});

describe("ReadingSessionRecorder — quiet-stretch cap scales with visible text (issue #210)", () => {
  it("quietStretchCapMs uses the Estimated reading time pace, floored and ceilinged", () => {
    // Two minutes of text at the shared pace.
    expect(quietStretchCapMs(2 * READING_PACE_GRAPHEMES_PER_MINUTE)).toBe(120_000);
    expect(quietStretchCapMs(100)).toBe(IDLE_CAP_MS); // a sparse page: the floor
    expect(quietStretchCapMs(0)).toBe(IDLE_CAP_MS);
    expect(quietStretchCapMs(Number.NaN)).toBe(IDLE_CAP_MS);
    expect(quietStretchCapMs(1_000_000)).toBe(QUIET_CAP_CEILING_MS);
  });

  it("a dense page counts a quiet stretch as long as its text should take", () => {
    const clock = manualClock();
    const rec = makeRecorder(clock, {
      visibleGraphemes: () => 3 * READING_PACE_GRAPHEMES_PER_MINUTE, // 3 minutes of text
    });

    clock.advance(10_000);
    rec.activity(10);
    clock.advance(150_000); // a careful 2.5-minute read, no input
    rec.creditToNow();
    expect(rec.toRecord().activeSeconds).toBe(10 + 150);

    clock.advance(600_000); // then left open
    rec.creditToNow();
    expect(rec.toRecord().activeSeconds).toBe(10 + 180);
  });

  it("a sparse page keeps the 60s floor", () => {
    const clock = manualClock();
    const rec = makeRecorder(clock, { visibleGraphemes: () => 200 });

    clock.advance(300_000);
    rec.creditToNow();

    expect(rec.toRecord().activeSeconds).toBe(IDLE_CAP_MS / 1000);
  });

  it("the visible-text measure is not read inside the floor (the per-scroll path stays cheap)", () => {
    const clock = manualClock();
    let reads = 0;
    const rec = makeRecorder(clock, {
      visibleGraphemes: () => {
        reads += 1;
        return 10_000;
      },
    });

    for (let i = 0; i < 20; i += 1) {
      clock.advance(1_000);
      rec.activity(i);
    }
    rec.creditToNow();
    expect(reads).toBe(0);

    clock.advance(IDLE_CAP_MS + 1);
    rec.creditToNow();
    expect(reads).toBe(1);
  });

  it("a ceiling bounds even a very dense view", () => {
    const clock = manualClock();
    const rec = makeRecorder(clock, { visibleGraphemes: () => 10_000_000 });

    clock.advance(3_600_000); // an hour parked
    rec.creditToNow();

    expect(rec.toRecord().activeSeconds).toBe(QUIET_CAP_CEILING_MS / 1000);
  });
});

describe("ReadingSessionRecorder — read-aloud keeps crediting (issue #210)", () => {
  it("listening credits every moment regardless of input", () => {
    const clock = manualClock();
    const rec = makeRecorder(clock);

    clock.advance(10_000);
    rec.setListening(true);
    clock.advance(300_000); // five minutes of listening, no input
    rec.creditToNow();
    expect(rec.toRecord().activeSeconds).toBe(10 + 300);

    clock.advance(30_000);
    rec.creditToNow();
    rec.creditToNow(); // repeated flushes never re-credit
    expect(rec.toRecord().activeSeconds).toBe(10 + 330);
  });

  it("the end of listening re-arms the quiet window from that moment", () => {
    const clock = manualClock();
    const rec = makeRecorder(clock);

    rec.setListening(true);
    clock.advance(120_000);
    rec.setListening(false); // voice stops at t=120s
    clock.advance(300_000); // parked afterwards
    rec.creditToNow();

    expect(rec.toRecord().activeSeconds).toBe(120 + IDLE_CAP_MS / 1000);
  });

  it("a hide during listening pauses, and the voice stopping keeps it paused", () => {
    const clock = manualClock();
    const rec = makeRecorder(clock);

    rec.setListening(true);
    clock.advance(40_000);
    rec.pause(); // tab hidden
    rec.setListening(false); // the hide stops the voice
    clock.advance(100_000);
    rec.creditToNow();
    expect(rec.toRecord().activeSeconds).toBe(40);

    rec.activity(5); // return
    clock.advance(5_000);
    rec.creditToNow();
    expect(rec.toRecord().activeSeconds).toBe(45);
  });

  it("starting to listen is not an input pulse — dormancy is unchanged", () => {
    const clock = manualClock();
    const rec = makeRecorder(clock);

    rec.setListening(true);

    expect(rec.isDormant()).toBe(true);
  });
});
