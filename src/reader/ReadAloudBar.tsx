// src/reader/ReadAloudBar.tsx
// Issue #40 — the minimal speakable path's transport bar: a fixed compact
// bar at the bottom of the reader with Play / Pause / Stop as REAL buttons.
// Issue #90 — the bar QUIETS when idle; the reader-band critique finished
// the thought: a stopped reader sees NO bar at all. The read-aloud ENTRY is
// the band's "Read aloud" tool (Header — a real, always reachable button
// with aria-pressed), so nothing floats over the page: the idle button used
// to cover prose in scrolling mode and spend the bottom band on every
// paginated page. The transport (primary Pause/Play/Retry, skips, jump,
// Stop, follow level, speed, voice) mounts only while a session exists, and
// the entry button the reader pressed stays mounted in the band (no focus
// movement on play). When the session ends with focus inside the bar, the
// route's onSessionEndFocus returns focus to the band entry — never <body>.
//
// Expanded-band reservation: the fixed bar paints over article text wherever
// the reader scrolls or paginates content under it. While a session exists
// this component publishes the rendered pill height as the --readaloud-h
// custom property on <body> (ResizeObserver — wrap-count aware), and app.css
// spends that height so text never hides: scrolling mode pads the bottom of
// the scroll flow; paginated mode shrinks the page surface so the engine
// repaginates the band away. Idle clears the property (no bar is mounted).
//
// Acceptance contract:
//   - The primary button's NAME carries the state as visible text —
//     "Pause" while playing, "Play" while paused, "Retry" when failed
//     — never color (native button text = the accessible name; no
//     aria-label duplication).
//   - While a session exists, the follow level is visible as TEXT on the bar
//     in plain reader language (one of "Highlights each word/sentence/
//     passage" / "Shows progress only") — the floor ("Shows progress only")
//     shows until the session's probe resolves, and the floor RETURNS at
//     every session end, so the text is never stale (issue #43, O1) — and
//     the configured speed is editable BESIDE it. Idle shows neither: the
//     collapse is the point (issue #90); fuller choices stay in Reading
//     settings. State, never icon/color-only.
//   - Issue #165 — the speed is EDITABLE directly on the bar: a native
//     <select> over the RATE_STEPS ladder (aria-label "Read-aloud speed";
//     keyboard/SR operable for free), writing through onRateChange → the
//     settings store + the live-session retune seam. The voice — and any
//     less frequent choice — is ONE action away: the "Voice" button opens
//     the anchored ReadAloudVoicePopover (the same probed filtered list
//     Reading settings shows). Both apply immediately at the current
//     passage; while paused a change preserves the paused state (the
//     engine defers to resume).
//   - Issue #42: while a session exists (playing/paused) the bar also offers
//     "Jump to spoken position" — a focus-free orientation affordance for
//     when manual navigation left the spoken passage out of view. The
//     spoken-word MARK itself is synthetic + aria-hidden and lives in the
//     article renderers, never on this bar.
//   - Issue #43 (O3): while a session exists the bar offers "Skip sentence
//     backward", "Skip sentence forward", and "Skip paragraph forward" —
//     speech audibly jumps and the marker hops; successful skips stay silent
//     (no per-hop chatter — any announcement rides the ONE polite region).
//   - Issue #166: the bar exposes the seek control — a native range slider
//     over ARTICLE position (a percent of the article's text; no duration is
//     implied, the platform provides no reliable audio time), keyboard
//     operable, its aria-valuetext carrying the article-position feedback —
//     plus "Previous passage" / "Next passage" (the utterance-sized step
//     either direction, the same skip discipline as #43). Seeking while
//     paused stays paused; seeking during playback continues speech from the
//     picked position; percent 100 finishes through the ONE completion seam.
//   - Issue #167 — a DETECTED failure keeps the bar open (never a silent
//     collapse): the state lands on "failed", the primary's name becomes
//     "Retry", the calm explanation is VISIBLE text on the bar (and announced
//     through the ONE polite region), and the voice picker + speed stay
//     reachable — a voice change writes settings that Retry reads fresh.
//     The playback-only controls (seek slider, skips, passage steps, jump,
//     follow text) retire while failed: no dead controls. The reading
//     position is never rewound by a failure — Retry resumes from the
//     preserved listened offset (the hook owns that seam).
//   - Exactly ONE polite role="status" region owns the transport
//     announcements (this component's visually-hidden region; annotation and
//     export regions stay separate — the D9-06 pattern).
//   - No focus movement on play; no global hotkeys; no click-word-to-start.
//     The only start is the band's entry button. All controls are native buttons,
//     so Tab order cycles through the bar and back into the page without
//     trapping (O1).
//
// Styling follows the .mark-read-close quiet-button register (tokens only,
// zero motion properties — trivially reduced-motion safe; :focus-visible
// inherits the global ring). Fixed positioning keeps the bar out of the
// paginated grid flow so mounting it can never change .page-viewport
// geometry; while a session exists the measured --readaloud-h property
// (above) is what lets app.css give the band its space honestly.

import { useEffect, useRef, useState } from "react";
import type { FollowLevel, TransportState } from "../readaloud/types";
import { RATE_STEPS, formatRate } from "../settings/tokens";
// Issue #98 (decision #96) — the ONE polite status-region primitive.
import { StatusRegion } from "../ui/StatusRegion";
// Issue #165 — the anchored Voice popover (the voice one action away).
import { ReadAloudVoicePopover } from "./ReadAloudVoicePopover";

interface ReadAloudBarProps {
  state: TransportState;
  /** A whole-book session between chapters: Pause/Stop stay available,
   * but utterance-only controls retire until the arriving engine starts. */
  continuationPending?: boolean;
  /**
   * The current follow level — the floor ("progress-only") until the
   * session's probe resolves; the hook resets it at every session end.
   * The hook owns the floor and never supplies null.
   */
  followLevel: FollowLevel;
  /**
   * Issue #167 — the detected failure's reader-facing copy (non-null only
   * while the state is "failed"). Rendered as VISIBLE calm text on the bar
   * next to Retry and voice selection; the ONE polite region announces the
   * same line.
   */
  failure?: string | null;
  /** Copy for the ONE polite transport status region. */
  announcement: string | null;
  /**
   * Issue #42 — a transient route-level notice (e.g. the "jumped to spoken
   * position" confirmation) shown through the SAME polite region. The notice
   * is the feedback for the reader's LAST action, so it takes precedence
   * while fresh; the route clears it when the transport next announces.
   */
  notice?: string | null;
  /** The configured read-aloud rate — the speed select's live value
   * (issue #165; editable on the bar while a session exists). */
  rate: number;
  /** The currently stored read-aloud voice URI (undefined = system
   * default) — the Voice popover's live value (issue #165). */
  voice?: string;
  /**
   * Issue #165 — a speed pick from the bar's select (a RATE_STEPS value).
   * The caller persists it AND the live session re-tunes (the hook's
   * settings-change seam). Rendered only while a session exists.
   */
  onRateChange?: (rate: number) => void;
  /**
   * Issue #165 — a voice pick from the Voice popover ("" = system
   * default). The caller persists it AND the live session re-tunes.
   */
  onVoiceChange?: (voiceURI: string) => void;
  /** Primary press: Play when stopped/paused, Pause when playing. */
  onPrimary: () => void;
  onStop: () => void;
  /**
   * The session ended (Stop, completion, refusal) while focus was inside the
   * bar: the bar unmounts, so the route returns focus to the band's Read
   * aloud entry instead of letting it fall to <body>.
   */
  onSessionEndFocus?: () => void;
  /**
   * Issue #166 — the seek control's wiring. `progress` is the hook's display
   * mirror of the listened position (null until the session's first progress
   * event); `totalGraphemes` is the article's canonical grapheme total;
   * `onSeek` receives the picked PERCENT (0–100 — the route owns the
   * percent→canonical-offset mapping and the at-end→finish routing). The
   * slider renders only while a session exists AND all three are provided.
   */
  progress?: number | null;
  totalGraphemes?: number;
  onSeek?: (percent: number) => void;
  /**
   * Issue #42 — "Jump to spoken position": restores the reader's view to
   * the currently-spoken passage (auto page-turn / follow-scroll undo)
   * WITHOUT moving focus. Rendered only while a session exists (playing or
   * paused) and a jump handler is provided.
   */
  onJumpToSpoken?: () => void;
  /**
   * Issue #43 (O3) — the skip controls. Rendered only while a session
   * exists (playing or paused); while paused the skip resumes the session
   * and jumps (resume-then-seek is composed inside the hook).
   */
  onSkipSentenceBack?: () => void;
  onSkipSentenceForward?: () => void;
  onSkipParagraphForward?: () => void;
  /**
   * Issue #166 — previous/next passage (one utterance-sized step). Rendered
   * only while a session exists; while paused the step resumes the session
   * and jumps (the shared skip composition, like the #43 controls).
   */
  onSkipPassageBack?: () => void;
  onSkipPassageForward?: () => void;
}

/** The follow level as plain reader language (issue #90): what the on-page
 * highlight does as the voice reads. "Shows progress only" is the honest
 * floor for voices that provide no word/sentence boundaries. Exported so
 * the unit + e2e suites assert the LIVE strings (one rename site). */
export const FOLLOW_LABELS: Record<FollowLevel, string> = {
  word: "Highlights each word",
  sentence: "Highlights each sentence",
  passage: "Highlights each passage",
  "progress-only": "Shows progress only",
};

/** The body-level custom property that publishes the expanded band's live
 * measured height to app.css (the band reservation). app.css consumes it by
 * literal name alongside the idle fallback (--readaloud-idle-h) — a rename
 * must land there in the same change. Exported so the suites assert the
 * LIVE name (one rename site, like FOLLOW_LABELS). */
export const READALOUD_HEIGHT_VAR = "--readaloud-h";

/** Issue #166 — the seek control's accessible name and its article-position
 * value feedback. The slider is ARTICLE-position currency (a fraction of the
 * article's text) — never seconds or a duration, which the platform does not
 * reliably provide. Exported so the suites assert the LIVE strings. */
export const SEEK_LABEL = "Article position";

/** The slider's aria-valuetext for a percent — the understandable
 * article-position feedback ("42% through the article"). */
export function seekValueText(percent: number): string {
  return `${percent}% through the article`;
}

/** The primary button's visible name per transport state — the state IS the
 * accessible name (native button text, no aria-label duplication). Issue
 * #167 — "failed" reads "Retry": the one action that resumes from the
 * preserved position (never "Play", which would imply restart-from-top). */
const PRIMARY_LABELS: Record<TransportState, string> = {
  stopped: "Read aloud",
  playing: "Pause",
  paused: "Play",
  failed: "Retry",
};

/** The skip controls (issue #43, O3) — one table, one render loop. Each is
 * visible only while a session exists; pressing one jumps the voice and the
 * marker, and a skip at the session boundary announces once through the
 * polite region. */
const SKIP_CONTROLS = [
  { key: "skip-sentence-back", label: "Skip sentence backward" },
  { key: "skip-sentence-forward", label: "Skip sentence forward" },
  { key: "skip-paragraph-forward", label: "Skip paragraph forward" },
] as const;

type SkipControlKey = (typeof SKIP_CONTROLS)[number]["key"];

/** The passage-step controls (issue #166) — previous/next passage, the
 * utterance-sized step either direction. Same render contract as the #43
 * skips: session-gated, handler-optional. */
const PASSAGE_CONTROLS = [
  { key: "skip-passage-back", label: "Previous passage" },
  { key: "skip-passage-forward", label: "Next passage" },
] as const;

type PassageControlKey = (typeof PASSAGE_CONTROLS)[number]["key"];

export function ReadAloudBar({
  state,
  continuationPending = false,
  followLevel,
  failure,
  announcement,
  notice,
  rate,
  voice,
  onRateChange,
  onVoiceChange,
  onPrimary,
  onStop,
  onSessionEndFocus,
  progress,
  totalGraphemes,
  onSeek,
  onJumpToSpoken,
  onSkipSentenceBack,
  onSkipSentenceForward,
  onSkipParagraphForward,
  onSkipPassageBack,
  onSkipPassageForward,
}: ReadAloudBarProps) {
  const sessionActive = state !== "stopped" || continuationPending;
  // Issue #167 — a failed session keeps the bar open but retires every
  // PLAYBACK control: the seek slider, skips, passage steps, jump, and the
  // follow text would be dead (the engine no-ops them while failed). What
  // remains is honest: Retry (the primary), Stop (dismiss), the failure
  // explanation, and the voice + speed pickers — whose changes persist and
  // are exactly what the retry reads fresh.
  const failureActive = state === "failed";
  const playbackActive = sessionActive && !failureActive && !continuationPending;
  const clusterRef = useRef<HTMLDivElement | null>(null);
  // Issue #165 — the Voice popover's open flag (the trigger only exists
  // mid-session; the popover closes itself when the session ends so it
  // never floats over an idle bar). The trigger's ref rides along: it is
  // the focus-restore target (the INVOKER — capturing activeElement at
  // open would grab <body> on engines that don't focus buttons on click).
  const [voiceOpen, setVoiceOpen] = useState(false);
  const voiceTriggerRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (!sessionActive) {
      setVoiceOpen(false);
      setScrubPercent(null);
      setKeyboardPercent(null);
    }
  }, [sessionActive]);
  const skipHandlers: Record<SkipControlKey, (() => void) | undefined> = {
    "skip-sentence-back": onSkipSentenceBack,
    "skip-sentence-forward": onSkipSentenceForward,
    "skip-paragraph-forward": onSkipParagraphForward,
  };
  const passageHandlers: Record<PassageControlKey, (() => void) | undefined> = {
    "skip-passage-back": onSkipPassageBack,
    "skip-passage-forward": onSkipPassageForward,
  };
  // ── Issue #166 — the seek slider's scrub discipline ──────────────────────
  // While a POINTER drag is down, the slider shows the picked value (never
  // snapping back under the reader's finger as playback-driven progress
  // arrives); the commit rides the release. Keyboard adjustment commits per
  // change (no pointer is down — the value feedback must be immediate).
  const [scrubPercent, setScrubPercent] = useState<number | null>(null);
  // Retain the keyboard pick while the slider owns focus: passage snapping
  // must not undo each 1% step before the next arrow can reach a new passage.
  // Blur returns the display to actual playback progress.
  const [keyboardPercent, setKeyboardPercent] = useState<number | null>(null);
  // The LIVE percent — playback-driven position only, never the scrub override.
  const livePercent =
    progress !== null && progress !== undefined && totalGraphemes
      ? Math.min(100, Math.max(0, Math.round((progress / totalGraphemes) * 100)))
      : 0;
  const seekPercent = scrubPercent ?? keyboardPercent ?? livePercent;
  const commitSeek = (percent: number) => {
    setScrubPercent(null);
    const picked = Math.min(100, Math.max(0, Math.round(percent)));
    onSeek?.(picked);
  };
  // The release/blur commit: a scrub that lands back ON the live percent was
  // a no-op gesture (a thumb click, or a drag returned home) — clear the
  // scrub without the self-seek (no speech round-trip, no spurious save).
  const commitScrub = () => {
    if (scrubPercent === null) return;
    const picked = scrubPercent;
    setScrubPercent(null);
    if (picked !== livePercent) {
      onSeek?.(picked);
    }
  };
  // Expanded-band reservation — see the header comment. While a session
  // exists, publish the pill's live rendered height (--readaloud-h on
  // <body>) so app.css can hold article text clear of the fixed bar; the
  // cleanup un-publishes at every session end / unmount so the idle bar
  // reserves nothing. ResizeObserver (not resize events) tracks wrap-count
  // changes on narrow viewports; no-op where it's unavailable (DOM-emulated
  // unit tests don't do layout).
  useEffect(() => {
    const cluster = clusterRef.current;
    if (!sessionActive || !cluster || typeof ResizeObserver === "undefined") {
      return;
    }
    const publish = () => {
      document.body.style.setProperty(READALOUD_HEIGHT_VAR, `${cluster.offsetHeight}px`);
    };
    publish();
    const observer = new ResizeObserver(publish);
    observer.observe(cluster);
    return () => {
      observer.disconnect();
      document.body.style.removeProperty(READALOUD_HEIGHT_VAR);
    };
  }, [sessionActive]);
  // Focus custody across the session end: the bar unmounts when the session
  // does, and removing a focused element drops focus to <body> without a
  // blur event. Track whether focus is inside (focusin/focusout bubble
  // through React's onFocus/onBlur); when the session ends with focus still
  // inside, hand it back to the band entry through the route.
  const focusInsideRef = useRef(false);
  const onSessionEndFocusRef = useRef(onSessionEndFocus);
  onSessionEndFocusRef.current = onSessionEndFocus;
  useEffect(() => {
    if (sessionActive || !focusInsideRef.current) return;
    focusInsideRef.current = false;
    onSessionEndFocusRef.current?.();
  }, [sessionActive]);
  return (
    <>
      {sessionActive && (
        <div
          className="readaloud-bar readaloud-bar--expanded"
          onFocus={() => {
            focusInsideRef.current = true;
          }}
          onBlur={(event) => {
            const next = event.relatedTarget as Node | null;
            if (!next || !event.currentTarget.contains(next)) focusInsideRef.current = false;
          }}
        >
          {/* The pill: mounted only with the session (the band's Read aloud
            entry starts it), so it always wears its raised fill. */}
          <div className="readaloud-cluster" ref={clusterRef}>
            {/* The primary carries the state as its name: Pause/Play/Retry.
              (The idle ENTRY is the band's Read aloud tool; a refusal from
              it is announced through the transport region below, which
              stays mounted while idle — never a silent dead end.) */}
            <button type="button" className="btn btn-quiet readaloud-btn" onClick={onPrimary}>
              {continuationPending ? "Pause" : PRIMARY_LABELS[state]}
            </button>
            {/* Issue #167 — the failure explanation as VISIBLE calm text (the
              honest-failure contract): what happened, and the two things the
              reader can do about it (try another voice / Retry), stated once
              on the bar itself — not only in the hidden status region. The
              ONE polite region announces the same line. */}
            {failureActive && failure && <p className="readaloud-failure">{failure}</p>}
            {/* Issue #166 — the seek control: ARTICLE-position currency (a
              percent of the article's text), never a duration — the platform
              gives no reliable audio time, so none is implied. A native
              range input: keyboard operable for free (arrows/Home/End),
              its accessible name + aria-valuetext carrying the article-
              position feedback. Pointer drags show the picked value and
              commit on release; keyboard commits per change. Percent 100
              routes through the route's at-end→finish seam. Retired while
              failed (issue #167) — a dead slider would lie. */}
            {playbackActive && onSeek && !!totalGraphemes && (
              <input
                type="range"
                className="readaloud-seek"
                aria-label={SEEK_LABEL}
                aria-valuetext={seekValueText(seekPercent)}
                min={0}
                max={100}
                step={1}
                value={seekPercent}
                onChange={(e) => {
                  const picked = e.currentTarget.valueAsNumber;
                  if (scrubPercent !== null) setScrubPercent(picked);
                  else {
                    if (document.activeElement === e.currentTarget) setKeyboardPercent(picked);
                    commitSeek(picked);
                  }
                }}
                onPointerDown={(e) => {
                  setKeyboardPercent(null);
                  setScrubPercent(e.currentTarget.valueAsNumber);
                }}
                onPointerUp={commitScrub}
                onPointerCancel={commitScrub}
                onBlur={() => {
                  commitScrub();
                  setKeyboardPercent(null);
                }}
              />
            )}
            {/* Passage steps (issue #166) — previous/next passage, the
              utterance-sized navigation step either direction. */}
            {playbackActive &&
              PASSAGE_CONTROLS.map(({ key, label }) => {
                const onPassage = passageHandlers[key];
                return onPassage ? (
                  <button
                    key={key}
                    type="button"
                    className="btn btn-quiet readaloud-btn"
                    onClick={onPassage}
                  >
                    {label}
                  </button>
                ) : null;
              })}
            {/* Skip controls (issue #43, O3) — see SKIP_CONTROLS. */}
            {playbackActive &&
              SKIP_CONTROLS.map(({ key, label }) => {
                const onSkip = skipHandlers[key];
                return onSkip ? (
                  <button
                    key={key}
                    type="button"
                    className="btn btn-quiet readaloud-btn"
                    onClick={onSkip}
                  >
                    {label}
                  </button>
                ) : null;
              })}
            {/* Jump to spoken position — visible only while a session exists
              (playing/paused); the marker may be out of view after manual
              navigation, and this restores orientation focus-free. */}
            {playbackActive && onJumpToSpoken && (
              <button
                type="button"
                className="btn btn-quiet readaloud-btn"
                onClick={onJumpToSpoken}
              >
                Jump to spoken position
              </button>
            )}
            {/* Stop exists only while a session does (issue #90): an idle
              reader has nothing to stop, so the disabled shell is retired —
              the collapsed bar is the entry button alone. */}
            {sessionActive && (
              <button type="button" className="btn btn-quiet readaloud-btn" onClick={onStop}>
                Stop
              </button>
            )}
            {/* The status text pair (O1, gated to the session by #90): follow
              level in plain language (the floor until a session's probe
              resolves — always present mid-session, never stale) and the
              speed — EDITABLE since issue #165: a native select over the
              RATE_STEPS ladder, its accessible name doing the labelling
              ("Read-aloud speed"), the visible value ("1.25×") the quiet
              text register. A stored rate off the ladder (a continuous
              schema value) is APPENDED so the control never shows a
              valueless state. The follow text retires while failed (issue
              #167) — the floor value would be noise next to the failure
              line; the speed select STAYS (a changed speed is what Retry
              picks up). */}
            {playbackActive && (
              <span className="readaloud-follow">{FOLLOW_LABELS[followLevel]}</span>
            )}
            {sessionActive && onRateChange && (
              <select
                className="readaloud-rate readaloud-speed"
                aria-label="Read-aloud speed"
                value={rate}
                onChange={(e) => onRateChange(Number(e.currentTarget.value))}
              >
                {RATE_STEPS.map((step) => (
                  <option key={step} value={step}>
                    {formatRate(step)}×
                  </option>
                ))}
                {(RATE_STEPS as readonly number[]).includes(rate) || (
                  <option value={rate}>{formatRate(rate)}×</option>
                )}
              </select>
            )}
            {/* Issue #165 — the voice ONE action away: the anchored popover
              (the same probed filtered list Reading settings renders).
              Session-gated like every transport control — INCLUDING failed
              (issue #167): picking another voice from the failure state is
              the acceptance contract's "voice selection", and the pick
              persists for the retry. The popover itself sits OUTSIDE the
              bar box (a fragment sibling below) because .readaloud-bar is
              pointer-events:none — CSS inheritance, not the top layer,
              governs it. */}
            {sessionActive && onVoiceChange && (
              <button
                type="button"
                ref={voiceTriggerRef}
                className="btn btn-quiet readaloud-btn readaloud-voice-trigger"
                aria-haspopup="dialog"
                aria-expanded={voiceOpen}
                onClick={() => setVoiceOpen(true)}
              >
                Voice
              </button>
            )}
          </div>
        </div>
      )}
      {/* The ONE polite transport live region (visually hidden, the ONE
          StatusRegion primitive — issue #98). The jump notice takes
          precedence while fresh — it is the feedback for the reader's LAST
          action — and the route clears it the moment the transport next
          announces. */}
      <StatusRegion className="visually-hidden">{notice ?? announcement ?? null}</StatusRegion>
      {/* Issue #165 — the Voice popover: a fragment SIBLING of the bar (not
          inside .readaloud-bar, whose pointer-events:none would inherit
          into the panel). Anchored to the trigger through CSS anchor
          positioning; opens UPWARD (the bar lives at the bottom edge). */}
      {onVoiceChange && (
        <ReadAloudVoicePopover
          open={voiceOpen}
          voice={voice}
          onVoiceChange={onVoiceChange}
          onClose={() => setVoiceOpen(false)}
          triggerRef={voiceTriggerRef}
        />
      )}
    </>
  );
}
