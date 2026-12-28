// src/reader/HighlightSlotSettings.tsx
// Issue #195 — the highlight slots' configuration editor, hosted by the
// settings panel's "Highlights" group. Each numbered slot exposes exactly the
// three editable fields the slot contract names — short name, ONE color
// choice, zero or more highlight tags — plus the EXPLICIT default-slot
// radio (ordinary creation uses it; applying another slot never rewrites it).
//
// Issue #196 — the color choice widens to an ARBITRARY color: the closed
// named radios join a "Custom" pill backed by a native <input type="color">
// (always a #rrggbb value — the schema's strict-hex grammar) and a LIVE
// preview that renders the ACTUAL mark anatomy (the shared traits helpers +
// tint style) with the derived readable tint for the ACTIVE theme. Preview =
// render by construction: the preview mark, the reader's marks, and the
// review stripe all derive through readableHighlightTint against the same
// highlightBases(settings) resolver. A custom color is snapshotted onto
// highlights at creation — editing the slot never recolors historical
// annotations (the preview shows what NEW highlights will look like).
//
// Edits write through SettingsContext.update (debounced + dual-flush + the
// settingsStore Zod contract) as WHOLE-slot-array replacements — no in-place
// mutation of the settings record, so every notification sees a fresh
// immutable snapshot. A named pick clears the customColor key entirely
// (never an undefined-valued residue) so the stored row, the localStorage
// mirror, and the exported JSON stay byte-stable. Slot edits never touch
// historical highlights: a slot is a reusable preset copied at creation,
// not a live relation.
//
// Issue #219 — the native color input carries a LOCAL DRAFT + commits on
// settle, NOT per event. Chrome/Windows fires the `input` event continuously
// while dragging in the OS picker, and a per-event onPatch is three cascades
// per tick (synchronous setSettings + the applyTheme effect's full
// resolveCustomTheme + a fresh context value re-rendering EVERY useSettings
// consumer — ArticleView included) — a render storm that crawls on low-end
// machines. The debounced Dexie save was never the cost; the render storm
// is. So the drag lives in editor-local state (the preview derives from the
// draft — ONE cheap customHighlightTint call), and settings see at most ONE
// update per settle: a ~300ms quiet debounce. Deliberately NOT the native
// `change` event (verified per engine 2026-10-31, by reading the engines):
// WebKit fires `change` on EVERY picker adjustment
// (Source/WebCore/html/ColorInputType.cpp didChooseColor →
// dispatchFormControlChangeEvent, per tick), so change-based settle would
// keep the storm on WebKit; Chromium fires it only at dismissal
// (color_input_type.cc DidEndChooser → EnqueueChangeEvent) and Gecko only
// at Done (nsColorPickerShownCallback::Done — "end of a serie of Update()
// calls… a change event will have to be fired"). The quiet window is the
// one settle signal all three engines agree on.
//
// Reuse discipline: the tag editor is the byte-unchanged TagEntry (the ONE
// tag vocabulary + normalization; a unique inputId per slot — the combobox
// id contract), the named color radios are the closed HIGHLIGHT_COLOR_CHOICES
// with the shared decorative swatch, and every control is a native form
// control (radio/checkbox/input/color) so keyboard + screen-reader behavior
// is free.
//
// Issue #222 — the editors stack into an ACCORDION: a collapsed row per slot
// (the slot's swatch + number + name + the default badge), one editor
// expanded at a time. And the slots' custom hex becomes a DORMANT memory
// (ADR 0008, amended): `customColorActive` says which source the slot's
// color choice IS — a named pick keeps the stored hex (dormant) instead of
// destroying it, the Custom pill REACTIVATES the remembered hex (the
// CUSTOM_COLOR_SEED applies only on first-ever activation), and the native
// color input renders ONLY while Custom is the slot's active source (the
// always-visible input was the field feedback's chief confusion). The slot
// is the memory home: highlight records keep no dormant hex.
//
// Issue #41 (ADR 0012) — the slots are an ORDERED list of one to ten. "Add
// slot" appends an unnamed slot — issue #198: a copy of the default slot's
// color and tags — (opened, focus on its name); each
// expanded editor carries Move up / Move down (announced, focus stays on the
// pressed control — no drag and drop) and Remove (an inline confirmation;
// removing the default makes slot 1 the default, with a visible note). Rows
// are keyed — and their DOM ids minted — by the slot's stable IDENTITY, so
// a move carries the open editor, the default badge, and focus with it.
// Bound-limited controls stay focusable (aria-disabled, never `disabled`)
// with their reason shown, so focus never drops when a move reaches an end.
import { HIGHLIGHT_COLOR_CHOICES } from "../annotations/highlightColors";
import { highlightClassName } from "../annotations/highlightColors";
import { normalizeTags } from "../ingestion/library/tagText";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useSettings } from "../settings/SettingsContext";
import { highlightBases, customHighlightTint, tintMarkStyle } from "../settings/highlightTint";
import type { HighlightSlot } from "../content/schema";
import { TagEntry } from "./TagEntry";
// Issue #196 — the ONE Custom pill anatomy (shared with the panel picker).
import { CustomColorPill } from "./annotations/CustomColorPill";
// Issue #222 — the ONE slot swatch anatomy (the collapsed rows' swatch —
// a dormant hex never paints; SlotSwatch reads the activeCustomColor gate).
import { SlotSwatch } from "./annotations/SlotSwatch";
// Issue #41 (ADR 0012) — the ordered-list operations + the ONE label an
// unnamed slot reads by.
import {
  addSlot,
  moveSlot,
  removeSlot,
  slotDisplayName,
  slotLabel,
} from "../annotations/highlightSlots";
import { MAX_HIGHLIGHT_SLOTS, MIN_HIGHLIGHT_SLOTS } from "../content/schema";
import { StatusRegion } from "../ui/StatusRegion";

/** The hex a slot's Custom choice seeds with on FIRST-EVER activation (a
 * calm amber clearly outside the five named fills — the native color picker
 * takes over from there). Issue #222: a dormant hex is RETAINED, so the seed
 * applies only when the slot has never carried a hex; every later Custom
 * activation reactivates the remembered one. Adjusted for readability by
 * the tint derivation at render; the reader's pick is what the record
 * stores. */
const CUSTOM_COLOR_SEED = "#e9c46a";

/** The quiet window that ends a picker drag (issue #219): one settle signal
 * all three engines agree on (see the module header — the native `change`
 * event fires per drag tick on WebKit, so it cannot carry the settle). The
 * LAST input event starts the window; any earlier event inside it resets
 * it, so a continuous drag commits nothing until it pauses. Exported for
 * the settle spec's ONE spelling. */
export const COLOR_SETTLE_MS = 300;

/** Issue #219 — the picker drag's draft-local commit-on-settle, ONE home for
 * the whole discipline (gathered from the review round: the draft state, its
 * ref twin for the async settle path, the settle timer, and the latest
 * commit facts). The drag lives in THIS hook's state, so a drag re-renders
 * exactly the host editor subtree — never the settings context, so every
 * useSettings consumer behind the panel stays put while the reader drags.
 *
 *   - trackColorTick(hex) — one picker `input` event: remember the hex
 *     locally + (re)arm the settle window. Per-event cost = one local
 *     setState + one timer reset: no settings write, no context churn.
 *   - settleColorDraft() — the ONE commit path (the quiet window firing, or
 *     teardown). A draft equal to the committed hex commits nothing (a
 *     re-fired change from the picker's dismissal must not mint a redundant
 *     settings update).
 *   - cancelColorDraft() — drop a pending draft WITHOUT committing: the
 *     named-pick path (the radio click is the LATER intent; a settle firing
 *     after it must not resurrect the custom color the reader abandoned).
 */
export function useColorDraft({
  committed,
  onPatch,
}: {
  /** The slot's committed customColor — the truth a settle compares against. */
  committed: string | undefined;
  /** The host's settings write, reached at settle time through the latest
   * facts (a timer callback must never read a stale closure). */
  onPatch: (patch: { customColor: string }) => void;
}): {
  colorDraft: string | null;
  trackColorTick: (hex: string) => void;
  settleColorDraft: () => void;
  cancelColorDraft: () => void;
} {
  const [colorDraft, setColorDraft] = useState<string | null>(null);
  const colorDraftRef = useRef<string | null>(null);
  const settleTimerRef = useRef<number | null>(null);
  const settleFactsRef = useRef({ committed, onPatch });
  // Effect form, not a render-phase write: refs are not render output, and
  // the effect has always run long before a settle can fire (≥300ms after
  // the last tick) or before teardown cleanup reads it.
  useEffect(() => {
    settleFactsRef.current = { committed, onPatch };
  }, [committed, onPatch]);

  /** Disarm the settle window (both the settle + cancel paths start here). */
  const clearSettleTimer = useCallback(() => {
    if (settleTimerRef.current !== null) {
      window.clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
  }, []);

  const settleColorDraft = useCallback(() => {
    clearSettleTimer();
    const draft = colorDraftRef.current;
    if (draft === null) return; // no drag in flight — also the cancel no-op
    colorDraftRef.current = null;
    setColorDraft(null);
    const { committed, onPatch } = settleFactsRef.current;
    if (draft !== committed) onPatch({ customColor: draft });
  }, [clearSettleTimer]);

  const trackColorTick = useCallback(
    (hex: string) => {
      colorDraftRef.current = hex;
      setColorDraft(hex);
      clearSettleTimer();
      settleTimerRef.current = window.setTimeout(settleColorDraft, COLOR_SETTLE_MS);
    },
    [clearSettleTimer, settleColorDraft],
  );

  const cancelColorDraft = useCallback(() => {
    clearSettleTimer();
    if (colorDraftRef.current !== null) {
      colorDraftRef.current = null;
      setColorDraft(null);
    }
  }, [clearSettleTimer]);

  // Teardown settles (honesty — a route change or panel teardown inside the
  // window never drops the reader's pick) and clears the timer either way.
  // StrictMode's dev double-mount finds no draft at cleanup time — no-op.
  useEffect(() => settleColorDraft, [settleColorDraft]);

  // Page unload does not unmount React. Capture runs before the provider's
  // bubbling persistence listeners; flushSync makes the settled settings
  // available to their pending-save ref before they flush it to storage.
  useEffect(() => {
    const flushDraft = () => {
      if (colorDraftRef.current !== null) flushSync(settleColorDraft);
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flushDraft();
    };
    window.addEventListener("pagehide", flushDraft, true);
    document.addEventListener("visibilitychange", onVisibility, true);
    return () => {
      window.removeEventListener("pagehide", flushDraft, true);
      document.removeEventListener("visibilitychange", onVisibility, true);
    };
  }, [settleColorDraft]);

  return { colorDraft, trackColorTick, settleColorDraft, cancelColorDraft };
}

/** One slot's editor block: number + live name, name field, color radios
 * (named choices + Custom with its native color input), the live rendered
 * preview, tag editor, default radio. Grouped + named by the visible slot
 * number (role="group" + aria-label) so screen readers announce "Slot 2"
 * context for every control inside. */
function HighlightSlotEditor({
  slot,
  index,
  count,
  isDefault,
  bases,
  confirmingRemove,
  onPatch,
  onSetDefault,
  onMove,
  onRequestRemove,
  onCancelRemove,
  onConfirmRemove,
}: {
  slot: HighlightSlot;
  index: number;
  /** Issue #41 — the slot count (the move/remove bounds). */
  count: number;
  isDefault: boolean;
  /** Issue #196 — the active theme's surface + ink pair (the preview's
   * derivation bases — the SAME resolver the render surfaces use). */
  bases: ReturnType<typeof highlightBases>;
  /** Issue #41 — the inline remove confirmation is showing for this slot. */
  confirmingRemove: boolean;
  onPatch: (patch: Partial<HighlightSlot>) => void;
  onSetDefault: () => void;
  onMove: (delta: -1 | 1) => void;
  onRequestRemove: () => void;
  onCancelRemove: () => void;
  onConfirmRemove: () => void;
}) {
  const n = index + 1;
  // Issue #41 — DOM ids follow the slot's identity (never its position), so
  // a move never re-points a label, a radio group, or the tag combobox.
  const key = slot.id;
  // Local draft for the name field: the stored name is trimmed, so the draft
  // keeps the reader's in-progress spacing. Issue #41 — an EMPTY name is an
  // unnamed slot (it reads "Slot N · Color"), so clearing the field saves.
  const [nameDraft, setNameDraft] = useState(slot.name);
  useEffect(() => {
    setNameDraft(slot.name);
  }, [slot.name]);

  // Issue #219 — the picker drag lives in the LOCAL draft (see useColorDraft
  // for the whole settle discipline + why the native `change` event cannot
  // carry the settle).
  const { colorDraft, trackColorTick, cancelColorDraft } = useColorDraft({
    committed: slot.customColor,
    onPatch,
  });

  // The hex the editor currently tells the truth about: the in-drag draft
  // when one is in flight, else the REMEMBERED snapshot (issue #222 — the
  // hex is retained even while a named fill is active, so re-choosing
  // Custom restores it). ONE spelling feeds the Custom pill's tint, the
  // native input's value, and — while active — the preview's derivation.
  const effectiveColor = colorDraft ?? slot.customColor;
  // Issue #222 — which source the slot's color choice IS right now: Custom
  // is active exactly when the schema says so (customColorActive). The
  // color input renders only in this state.
  const isCustom = slot.customColorActive;
  // The preview paints the ACTIVE source: the derived tint only while
  // Custom is active (a dormant hex never paints — the named fill owns the
  // mark, the same truth creation and application act on).
  const previewHex = isCustom ? effectiveColor : undefined;
  const previewTint = customHighlightTint(previewHex, bases);
  return (
    <div className="highlight-slot-editor" role="group" aria-label={`Slot ${n}`}>
      {/* The accordion row (the host's toggle) carries the visible number +
          name + default badge — an editor-internal title would repeat them
          one level down (issue #222: the row IS the editor's label). */}
      <label className="highlight-slot-editor-field">
        <span>Name</span>
        <input
          type="text"
          value={nameDraft}
          maxLength={40}
          id={`slot-name-${key}`}
          aria-label={`Slot ${n} name`}
          onChange={(e) => {
            const name = e.currentTarget.value;
            setNameDraft(name);
            onPatch({ name: name.trim() });
          }}
          onBlur={() => {
            if (nameDraft.trim().length === 0) setNameDraft(slot.name);
          }}
        />
      </label>
      <fieldset className="settings-section highlight-slot-colors">
        <legend>Color</legend>
        <div className="highlight-color-picker">
          {HIGHLIGHT_COLOR_CHOICES.map((choice) => (
            <label
              key={choice.id}
              className={`highlight-color-choice${
                !isCustom && slot.color === choice.id ? " selected" : ""
              }`}
            >
              <input
                type="radio"
                name={`slot-color-${key}`}
                value={choice.id}
                checked={!isCustom && slot.color === choice.id}
                onChange={() => {
                  // The named pick is the later intent: cancel any in-flight
                  // drag FIRST (issue #219) so the pending settle can never
                  // resurrect what the reader just abandoned. Issue #222 —
                  // the pick DORMS the remembered hex (customColorActive:
                  // false), it never destroys it.
                  cancelColorDraft();
                  onPatch({ color: choice.id, customColorActive: false });
                }}
                className="highlight-color-input"
              />
              {/* Decorative swatch — the text label + checked state carry the
                  meaning; the dot is presentation only. */}
              <span
                className={`highlight-color-swatch highlight-color-swatch-${choice.id}`}
                aria-hidden="true"
              />
              <span className="highlight-color-label">{choice.label}</span>
            </label>
          ))}
          {/* Issue #196 — the Custom choice. Issue #222 — activating it
              REACTIVATES the remembered hex (the seed only when the slot has
              never carried one) and marks Custom the active source. A named
              pick dorms the hex — the radios always show exactly one color
              source. The pill anatomy is the shared CustomColorPill. The
              pill's tint previews what Custom would REACTIVATE — the
              remembered hex even while dormant (the ONE deliberate
              exemption from the "a dormant hex never paints" rule: the pill
              describes its own action; the preview MARK below paints the
              active source). */}
          <CustomColorPill
            name={`slot-color-${key}`}
            checked={isCustom}
            onActivate={() =>
              onPatch({
                customColor: effectiveColor ?? CUSTOM_COLOR_SEED,
                customColorActive: true,
              })
            }
            tint={customHighlightTint(effectiveColor, bases)}
          />
        </div>
        {/* The native color input — the arbitrary picker. Issue #222: it
            renders ONLY while Custom is this slot's active source — a named
            slot has no custom box to confuse. Issue #219: drag ticks land in
            the LOCAL draft (the preview follows live); the commit is ONE
            settings update per settle — the quiet window named by
            COLOR_SETTLE_MS (see the module header for why the native
            `change` event cannot carry the settle). Keyboard nudges (arrow
            keys) settle the same way once the reader pauses. */}
        {isCustom && (
          <div className="highlight-slot-custom-row">
            <label className="highlight-slot-editor-field">
              <span>Custom color</span>
              <input
                type="color"
                value={effectiveColor ?? CUSTOM_COLOR_SEED}
                aria-label={`Slot ${n} custom color`}
                onChange={(e) => trackColorTick(e.currentTarget.value)}
              />
            </label>
          </div>
        )}
      </fieldset>
      {/* The LIVE preview: the actual <mark> anatomy the reader's highlights
          render with (shared traits helpers + tint style), derived against
          the ACTIVE theme — from the DRAFT while a drag is in flight, from
          the committed snapshot after (issue #219: the reader watches the
          true result without a single settings write until the drag settles).
          Issue #222: the preview paints the ACTIVE source — a dormant hex
          never paints; the named fill owns the mark. */}
      <p className="highlight-slot-preview">
        <mark
          className={highlightClassName({
            color: slot.color,
            customColor: previewHex,
            hasNote: false,
            status: "confident",
          })}
          style={tintMarkStyle(previewTint)}
        >
          How a highlight reads
        </mark>
      </p>
      {previewHex && previewTint && previewTint.toLowerCase() !== previewHex.toLowerCase() && (
        <p className="settings-hint">Color adjusted for text readability in this theme.</p>
      )}
      {/* The byte-unchanged TagEntry — the ONE tag vocabulary. saveTags
          normalizes (trim/dedupe) then replaces the slot's tag array; the
          unique inputId keeps every slot's combobox id distinct in one
          document. Its own "Tags" legend titles the field (a second label
          above it only repeated the word). */}
      <div className="highlight-slot-editor-field">
        <TagEntry
          recordId={`highlight-slot-${key}`}
          tags={slot.tags}
          saveTags={async (next) => onPatch({ tags: normalizeTags(next) })}
          inputId={`slot-tags-input-${key}`}
        />
        <p className="settings-help">
          Tags this preset adds to a highlight. Changing to another preset swaps them out; tags you
          added yourself stay.
        </p>
      </div>
      <label className="settings-row highlight-slot-default-row">
        <input
          type="radio"
          name="default-highlight-slot"
          value={slot.id}
          checked={isDefault}
          onChange={onSetDefault}
        />
        <span>Default for new highlights</span>
      </label>
      {/* Issue #41 — the slot's place in the list. Move up / Move down (no
          drag and drop); a move at an end is unavailable but stays
          focusable (aria-disabled) so focus never drops off the control the
          reader just pressed. Remove asks first, inline; the last slot
          cannot be removed and says why. */}
      <div className="highlight-slot-order-actions" role="group" aria-label={`Slot ${n} order`}>
        <button
          type="button"
          className="btn btn-quiet"
          id={`slot-move-up-${key}`}
          aria-disabled={index === 0 ? true : undefined}
          onClick={() => {
            if (index > 0) onMove(-1);
          }}
        >
          Move up
        </button>
        <button
          type="button"
          className="btn btn-quiet"
          id={`slot-move-down-${key}`}
          aria-disabled={index === count - 1 ? true : undefined}
          onClick={() => {
            if (index < count - 1) onMove(1);
          }}
        >
          Move down
        </button>
        <button
          type="button"
          className="btn btn-quiet"
          id={`slot-remove-${key}`}
          aria-disabled={count <= MIN_HIGHLIGHT_SLOTS ? true : undefined}
          aria-describedby={count <= MIN_HIGHLIGHT_SLOTS ? `slot-remove-reason-${key}` : undefined}
          aria-expanded={count > MIN_HIGHLIGHT_SLOTS ? confirmingRemove : undefined}
          onClick={() => {
            if (count > MIN_HIGHLIGHT_SLOTS) onRequestRemove();
          }}
        >
          Remove
        </button>
      </div>
      {count <= MIN_HIGHLIGHT_SLOTS && (
        <p className="settings-help" id={`slot-remove-reason-${key}`}>
          There is always at least one preset, so the last one can&apos;t be removed.
        </p>
      )}
      {confirmingRemove && (
        <div
          className="highlight-slot-remove-confirm"
          role="group"
          aria-labelledby={`slot-remove-question-${key}`}
          onKeyDown={(e) => {
            // Escape keeps the slot (the non-destructive answer) and stays
            // inside the editor — it never also closes the host panel.
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              onCancelRemove();
            }
          }}
        >
          <p id={`slot-remove-question-${key}`}>
            {slot.name.trim().length > 0
              ? `Remove preset ${n} ‘${slot.name}’?`
              : `Remove ${slotDisplayName(slot, index)}?`}{" "}
            Highlights you made with it keep their color and tags.
          </p>
          <div className="dialog-actions">
            <button
              type="button"
              className="btn btn-destructive"
              id={`slot-remove-confirm-${key}`}
              onClick={onConfirmRemove}
            >
              Remove preset
            </button>
            <button
              type="button"
              className="btn btn-quiet"
              id={`slot-remove-keep-${key}`}
              onClick={onCancelRemove}
            >
              Keep preset
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * HighlightSlotSettings — the collapsed accordion of slot rows + the shared
 * help lines (issue #222: one row per slot shows its swatch, number, name,
 * and the default badge; ONE editor is expanded at a time). Issue #41: the
 * list is ordered and editable (1..10 — Add slot at the end; Move / Remove
 * inside each editor). Reads and writes the settings record through
 * useSettings; each patch rebuilds the slot array immutably (and strips an
 * undefined-valued customColor so the stored row stays JSON-clean).
 */
export function HighlightSlotSettings({
  initialOpenSlotId,
}: {
  /** Issue #198 — the slot whose editor starts expanded (a New slot launch
   * from the annotation panel or the selection toolbar). Read once, at
   * mount: the editors mount per Settings session. */
  initialOpenSlotId?: string;
} = {}): React.ReactElement {
  const { settings, resolvedAppearance, update } = useSettings();
  const slots = settings.highlightSlots;
  const defaultId = settings.defaultHighlightSlotId;
  // Issue #196 — the preview + swatch derivation bases (the SAME resolver
  // ArticleView feeds its render surfaces — preview = render by
  // construction, in every theme including the derived custom slots).
  const bases = useMemo(
    () => highlightBases(settings, resolvedAppearance),
    [settings, resolvedAppearance],
  );
  // Issue #222 — the ONE expanded editor (null = all collapsed; the calm
  // first paint is a collapsed list). Issue #41 — named by IDENTITY, so the
  // open editor travels with its slot when it moves.
  const [openId, setOpenId] = useState<string | null>(() =>
    initialOpenSlotId !== undefined && slots.some((s) => s.id === initialOpenSlotId)
      ? initialOpenSlotId
      : null,
  );
  // Issue #41 — the slot whose inline remove confirmation is showing.
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  // Issue #41 — the polite announcement of the last list change ("Moved to
  // slot 2", "Removed slot 4"), and the VISIBLE note a removed default
  // leaves behind ("Slot 1 is now the default").
  const [announcement, setAnnouncementState] = useState<{ text: string; seq: number } | null>(null);
  // A fresh node per announcement (keyed by a sequence number), so two
  // identical sentences in a row ("Moved to slot 2." twice) are both spoken.
  const setAnnouncement = (text: string): void =>
    setAnnouncementState((cur) => ({ text, seq: (cur?.seq ?? 0) + 1 }));
  const [defaultNote, setDefaultNote] = useState<string | null>(null);
  // Issue #41 — the element id to focus once the list change has rendered
  // (a moved row's control, a new slot's name field, the row after a
  // removal). Reordered DOM nodes can lose focus in some engines, so the
  // focus is re-asserted explicitly after every list change.
  const pendingFocusRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    const id = pendingFocusRef.current;
    if (id === null) return;
    pendingFocusRef.current = null;
    document.getElementById(id)?.focus();
  });

  const patchSlot = (id: string, patch: Partial<HighlightSlot>): void => {
    update({
      highlightSlots: slots.map((s) => {
        if (s.id !== id) return s;
        const merged = { ...s, ...patch };
        // An explicitly-undefined customColor never lands as an
        // undefined-valued key (JSON/IDB shape stays byte-stable). Issue
        // #222: named picks no longer pass one — the hex dorms instead.
        if (merged.customColor === undefined) delete merged.customColor;
        return merged;
      }),
    });
  };

  const atMax = slots.length >= MAX_HIGHLIGHT_SLOTS;
  const onAdd = (): void => {
    if (atMax) return;
    // Issue #198 — a copy of the default slot's color and tags, unnamed.
    const next = addSlot(slots, defaultId);
    const added = next[next.length - 1]!;
    update({ highlightSlots: next });
    setOpenId(added.id);
    setConfirmRemoveId(null);
    setDefaultNote(null);
    setAnnouncement(`Added slot ${next.length}.`);
    pendingFocusRef.current = `slot-name-${added.id}`;
  };

  const onMove = (id: string, delta: -1 | 1): void => {
    const next = moveSlot(slots, id, delta);
    if (next === slots) return;
    update({ highlightSlots: next });
    setConfirmRemoveId(null);
    const position = next.findIndex((s) => s.id === id) + 1;
    setAnnouncement(`Moved to slot ${position}.`);
    pendingFocusRef.current = `${delta < 0 ? "slot-move-up" : "slot-move-down"}-${id}`;
  };

  const onConfirmRemove = (id: string): void => {
    const index = slots.findIndex((s) => s.id === id);
    const result = removeSlot(slots, id, defaultId);
    if (result.slots === slots) return;
    update({
      highlightSlots: result.slots,
      ...(result.defaultFellBack ? { defaultHighlightSlotId: result.defaultHighlightSlotId } : {}),
    });
    setOpenId(null);
    setConfirmRemoveId(null);
    const note = result.defaultFellBack ? "Preset 1 is now the default for new highlights." : null;
    setDefaultNote(note);
    setAnnouncement(`Removed slot ${index + 1}.${note !== null ? ` ${note}` : ""}`);
    const focusTarget = result.slots[Math.min(index, result.slots.length - 1)]!;
    pendingFocusRef.current = `slot-row-toggle-${focusTarget.id}`;
  };

  return (
    <div className="highlight-slots-editor">
      {/* Issue #198 — the slot editor's heading: the landing spot for
          "Edit slots…" (the annotation panel, the review color dialog).
          tabIndex -1 — focusable by script, never a Tab stop. */}
      <h3 className="highlight-slots-heading" tabIndex={-1} data-settings-focus="highlight-slots">
        Slots
      </h3>
      <p className="settings-help">
        Up to ten numbered presets for new highlights. A preset&apos;s number is its place in the
        list and its shortcut key (0 for the tenth). Editing, moving, or removing a preset never
        changes highlights you already made. After saving a highlight, or stepping to one, press N
        to write its note.
      </p>
      <div className="highlight-slot-rows">
        {slots.map((slot, i) => {
          const isDefault = defaultId === slot.id;
          const open = openId === slot.id;
          return (
            <div className="highlight-slot-row" key={slot.id}>
              <button
                type="button"
                className="highlight-slot-row-toggle"
                id={`slot-row-toggle-${slot.id}`}
                aria-expanded={open}
                aria-controls={`slot-editor-panel-${slot.id}`}
                aria-label={`${slotLabel(slot, i)}${isDefault ? ", default for new highlights" : ""}`}
                onClick={() => {
                  setConfirmRemoveId(null);
                  setOpenId((cur) => (cur === slot.id ? null : slot.id));
                }}
              >
                {/* Issue #39 — the disclosure caret: part of the row
                    anatomy (every slot row gets one — issue #41: added rows
                    too), decorative only — aria-expanded on this button
                    stays the announcement. CSS paints it with the SAME
                    native disclosure marker the panel's <details> summaries
                    use. */}
                <span className="highlight-slot-row-caret" aria-hidden="true" />
                {/* The slot's ACTIVE color (a dormant hex never paints —
                    SlotSwatch reads the ONE activeCustomColor gate). */}
                <SlotSwatch slot={slot} bases={bases} />
                <span className="highlight-slot-number" aria-hidden="true">
                  {i + 1}
                </span>
                <span className="highlight-slot-row-name">{slotDisplayName(slot, i)}</span>
                {isDefault && <span className="highlight-slot-default-badge">Default</span>}
              </button>
              {open && (
                <div className="highlight-slot-row-panel" id={`slot-editor-panel-${slot.id}`}>
                  <HighlightSlotEditor
                    slot={slot}
                    index={i}
                    count={slots.length}
                    isDefault={isDefault}
                    bases={bases}
                    confirmingRemove={confirmRemoveId === slot.id}
                    onPatch={(patch) => patchSlot(slot.id, patch)}
                    onSetDefault={() => {
                      setDefaultNote(null);
                      update({ defaultHighlightSlotId: slot.id });
                    }}
                    onMove={(delta) => onMove(slot.id, delta)}
                    onRequestRemove={() => {
                      setConfirmRemoveId(slot.id);
                      pendingFocusRef.current = `slot-remove-keep-${slot.id}`;
                    }}
                    onCancelRemove={() => {
                      setConfirmRemoveId(null);
                      pendingFocusRef.current = `slot-remove-${slot.id}`;
                    }}
                    onConfirmRemove={() => onConfirmRemove(slot.id)}
                  />
                </div>
              )}
            </div>
          );
        })}
      </div>
      {defaultNote !== null && <p className="settings-hint">{defaultNote}</p>}
      <div className="highlight-slot-add-row">
        <button
          type="button"
          className="btn btn-quiet"
          aria-disabled={atMax ? true : undefined}
          aria-describedby={atMax ? "highlight-slot-add-limit" : undefined}
          onClick={onAdd}
        >
          Add preset
        </button>
        {atMax && (
          <span className="settings-help" id="highlight-slot-add-limit">
            Up to 10 presets
          </span>
        )}
      </div>
      <StatusRegion className="visually-hidden">
        {announcement !== null && <p key={announcement.seq}>{announcement.text}</p>}
      </StatusRegion>
      <p className="settings-help">
        A custom color previews how it will actually read in your current theme. Applying a preset
        to an existing highlight changes its color and adds the preset&apos;s tags — it never
        removes tags you added, and it never changes your default choice.
      </p>
    </div>
  );
}
