// src/ui/TagPicker.tsx
// Issue #75 (decision #71) — the ONE shared tag picker: variant A refined,
// validated live on prototype/tagging-issue-71, its machinery now shared
// with the ArticlePicker through useVariantAComboboxState /
// variantAComboboxInputProps. One mental model on every host surface
// (library-row popover, Add dialog, the reader's TagEntry):
//
//   - Type-to-filter combobox over existing tags, MOST-USED order (the
//     count-desc fold in tagsStore.deriveTagStats; ties alphabetical).
//     Counts never render — they order only (Q6).
//   - Case-insensitive matching ROUTES to the existing tag's stored casing
//     (typing "ESSAYS" selects "essays"; Q7) — storage stays exact-match,
//     no migration. The same routing runs against the current selection,
//     so a near-case duplicate toggles OFF instead of stacking a twin.
//   - Create-new inline: a typed draft with no case-insensitive match
//     offers an explicit "Add …" option at the end of the list (click or
//     Enter); toggling a selected tag removes it.
//   - Selected tags as PILL CHIPS with the × inside, rendered BELOW the
//     input: adding the first tag never shifts the typing anchor. The pill
//     register rides the foundation vocabulary (--radius-pill; the × rides
//     the shared .tag-chip-remove anatomy — the .review-scope-chip
//     precedent from issue #76).
//
// Keyboard (the shared register): ArrowUp/ArrowDown move the active option
// (wrapping) — either arrow OPENS a closed-but-nonempty list first, so
// both pick paths work from a bare focus (the issue #75 review's
// ArrowUp-asymmetry fix) — Enter picks, Tab moves on (the listbox is
// never a trap), Escape is NOT intercepted by default — the host
// popover/dialog owns dismissal. Hosts that keep the field in view
// (issue #207 — Reading details, the article note editor) layer Escape ONE
// LAYER PER PRESS through dismissSuggestionsOnEscape (dismiss an open
// list) + clearDraftOnEscape (otherwise clear uncommitted draft text); the
// annotation panel (issue #262) uses clearDraftOnEscape alone, so the list
// closes with the draft. Only when the layers are idle does the key reach
// the host dialog. Focus
// management is the house explicit pattern: an
// explicitly-opened popover may move focus via focusOnMount, but the
// picker NEVER focuses itself on mount (the reader's TagEntry is inert at
// ArticleView mount — Pitfall 8-5; the React autoFocus prop is banned by
// lint).
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import type { TagStat } from "../ingestion/library/tagsStore";
import { sameTag } from "../ingestion/library/tagText";
import {
  useVariantAComboboxState,
  variantAComboboxInputProps,
  variantAListboxId,
} from "./variantACombobox";

export interface TagPickerProps {
  /** The existing tags with usage counts (most-used first). */
  stats: TagStat[];
  /** The current selection (exact stored casings). */
  selected: string[];
  /** Called with the next selection after every pick/remove. */
  onChange: (next: string[]) => void;
  /** Id for the combobox input — hosts own labeling + the e2e anchors. */
  inputId: string;
  /**
   * Explicit focus hand-off for hosts that OPEN the picker (the row-tags
   * popover). Hosts that mount the picker inertly (the reader's TagEntry —
   * Pitfall 8-5) must leave it false/absent.
   */
  focusOnMount?: boolean;
  dismissSuggestionsOnEscape?: boolean;
  /**
   * Issue #207 — Escape layer 2, independent of dismissSuggestionsOnEscape:
   * when the draft holds uncommitted text, Escape anywhere in the enclosing
   * dialog clears the draft before dismissal, including after focus leaves
   * the picker. A whitespace-only draft cannot commit, so
   * it is not a layer — the key falls through to the host.
   */
  clearDraftOnEscape?: boolean;
  /**
   * Render the selected-tag chip list below the input (default). The reader
   * annotation panel shows its own pill row outside the field, so it opts
   * out to avoid listing every tag twice.
   */
  showSelectedChips?: boolean;
  /**
   * Hosts whose field sits inside a clipping scroll box (the annotation
   * panel) float the suggestion list instead: called with the open list and
   * the input whenever the list opens, changes, or the viewport/host moves,
   * so the host can position it (position: fixed) within the visible area.
   */
  placeSuggestions?: (list: HTMLElement, input: HTMLElement) => void;
}

function findExisting(stats: TagStat[], text: string): TagStat | undefined {
  const trimmed = text.trim();
  return stats.find((s) => sameTag(s.tag, trimmed));
}

/**
 * toggleTag — Q7A routing: a near-case duplicate resolves to the existing
 * tag's stored casing (stats first, then the selection itself — a tag
 * created this session may not be in a stale stats read yet); otherwise
 * the trimmed text joins. Toggling an already-selected tag removes it.
 * (The tagsStore write seams re-route against the persisted universe, so a
 * commit that raced a stale stats read still cannot stack a case twin.)
 */
function toggleTag(selected: string[], stats: TagStat[], text: string): string[] {
  const trimmed = text.trim();
  if (trimmed.length === 0) return selected;
  const existing = findExisting(stats, trimmed)?.tag ?? selected.find((t) => sameTag(t, trimmed));
  return selected.includes(existing ?? trimmed)
    ? selected.filter((t) => t !== existing)
    : [...selected, existing ?? trimmed];
}

export function TagPicker({
  stats,
  selected,
  onChange,
  inputId,
  focusOnMount = false,
  dismissSuggestionsOnEscape = false,
  clearDraftOnEscape = false,
  showSelectedChips = true,
  placeSuggestions,
}: TagPickerProps) {
  const state = useVariantAComboboxState();
  const { draft, open, active, reset, lower, inputRef, setOpen, setDraft, setActive } = state;
  const listRef = useRef<HTMLUListElement>(null);

  // Explicit focus management (the house dialog pattern — an
  // explicitly-opened popover may move focus). No autoFocus prop (lint).
  useEffect(() => {
    if (focusOnMount) inputRef.current?.focus();
  }, [focusOnMount, inputRef]);

  const listboxId = variantAListboxId(inputId);
  const createOptionId = `${listboxId}-create`;

  const exactExists = lower.length > 0 && findExisting(stats, draft) !== undefined;
  const list = useMemo(
    () =>
      stats
        .filter(
          (s) =>
            // Already-selected tags (any casing) never re-appear as
            // suggestions — picking them again would only remove them.
            !selected.some((t) => sameTag(t, s.tag)) &&
            (lower.length === 0 || s.tag.toLowerCase().includes(lower)),
        )
        .slice(0, 8),
    [stats, selected, lower],
  );
  // The inline create option exists only for a non-empty draft with no
  // case-insensitive exact match (the "no match" branch of Q7A).
  const showCreate = lower.length > 0 && !exactExists;
  const optionCount = list.length + (showCreate ? 1 : 0);
  const listOpen = open && optionCount > 0;

  useLayoutEffect(() => {
    const list = listRef.current;
    const input = inputRef.current;
    if (!placeSuggestions || !listOpen || !list || !input) return;
    const place = () => placeSuggestions(list, input);
    place();
    let frame: number | null = null;
    const schedule = () => {
      if (frame !== null) return;
      frame = requestAnimationFrame(() => {
        frame = null;
        place();
      });
    };
    const host = input.closest("dialog");
    const observer = new ResizeObserver(schedule);
    observer.observe(input);
    if (host) observer.observe(host);
    host?.addEventListener("scroll", schedule);
    window.addEventListener("resize", schedule);
    window.visualViewport?.addEventListener("resize", schedule);
    window.visualViewport?.addEventListener("scroll", schedule);
    return () => {
      observer.disconnect();
      if (frame !== null) cancelAnimationFrame(frame);
      host?.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      window.visualViewport?.removeEventListener("resize", schedule);
      window.visualViewport?.removeEventListener("scroll", schedule);
    };
  }, [placeSuggestions, listOpen, optionCount, inputRef]);

  // The draft belongs to the whole editing session, even after Tab moves
  // focus to another control. Handle its Escape layers before native dialog
  // cancellation, leaving the host's guarded dismissal to handle the final press.
  useEffect(() => {
    if (!clearDraftOnEscape) return;
    const scope: HTMLElement | null = inputRef.current?.closest("dialog") ?? inputRef.current;
    if (!scope) return;
    const handleEscape = (event: Event) => {
      if (event.defaultPrevented) return;
      if (event instanceof KeyboardEvent && event.key !== "Escape") return;
      if (dismissSuggestionsOnEscape && listOpen) {
        setOpen(false);
      } else if (draft.trim().length > 0) {
        setDraft("");
        setActive(0);
        setOpen(false);
      } else {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (event.type === "cancel") event.stopImmediatePropagation();
    };
    scope.addEventListener("keydown", handleEscape);
    // Native controls can send Escape straight to dialog cancellation (WebKit).
    // Capture it before the host's guarded-close listener consumes the event.
    scope.addEventListener("cancel", handleEscape, true);
    return () => {
      scope.removeEventListener("keydown", handleEscape);
      scope.removeEventListener("cancel", handleEscape, true);
    };
  }, [
    clearDraftOnEscape,
    dismissSuggestionsOnEscape,
    draft,
    inputRef,
    listOpen,
    setActive,
    setDraft,
    setOpen,
  ]);

  function commitPick(text: string) {
    onChange(toggleTag(selected, stats, text));
    reset();
    inputRef.current?.focus();
  }

  const inputProps = variantAComboboxInputProps({
    state,
    inputId,
    rootClassName: ".tag-picker",
    optionCount,
    onEnter: (e) => {
      // Enter NEVER submits a surrounding form (the Add dialog's prevented
      // submits tolerate this; the explicit preventDefault keeps it true).
      e.preventDefault();
      if (listOpen) {
        if (active < list.length) commitPick(list[active]!.tag);
        else commitPick(draft);
      } else if (lower.length > 0) {
        commitPick(draft);
      }
    },
  });

  return (
    <div className="tag-picker">
      <div className="tag-picker-input-row">
        <input
          {...inputProps}
          onKeyDown={(event) => {
            if (
              !clearDraftOnEscape &&
              dismissSuggestionsOnEscape &&
              event.key === "Escape" &&
              listOpen
            ) {
              event.preventDefault();
              event.stopPropagation();
              state.setOpen(false);
              return;
            }
            inputProps.onKeyDown?.(event);
          }}
          className="tag-picker-input"
          placeholder="Add or search a tag…"
          aria-expanded={listOpen}
          aria-activedescendant={
            listOpen
              ? active < list.length
                ? `${listboxId}-opt-${active}`
                : createOptionId
              : undefined
          }
        />
        {listOpen && (
          <ul
            ref={listRef}
            className={
              placeSuggestions
                ? "tag-picker-suggestions tag-picker-suggestions-floating"
                : "tag-picker-suggestions"
            }
            id={listboxId}
            role="listbox"
          >
            {list.map((s, i) => (
              <li key={s.tag}>
                <div
                  role="option"
                  id={`${listboxId}-opt-${i}`}
                  aria-selected={i === active}
                  className={
                    i === active ? "tag-picker-suggestion active" : "tag-picker-suggestion"
                  }
                  // mousedown (not click) so the input keeps focus — the
                  // pick must not cost the typing anchor.
                  onMouseDown={(e) => {
                    e.preventDefault();
                    commitPick(s.tag);
                  }}
                >
                  {s.tag}
                </div>
              </li>
            ))}
            {showCreate && (
              <li>
                <div
                  role="option"
                  id={createOptionId}
                  aria-selected={active === list.length}
                  className={
                    active === list.length
                      ? "tag-picker-suggestion tag-picker-create active"
                      : "tag-picker-suggestion tag-picker-create"
                  }
                  onMouseDown={(e) => {
                    e.preventDefault();
                    commitPick(draft);
                  }}
                >
                  Add “{draft.trim()}”
                </div>
              </li>
            )}
          </ul>
        )}
      </div>
      {/* Chips sit BELOW the input: entering the first tag never shifts the
          field (the reader's typing anchor stays put — the validated
          variant-A anatomy). */}
      {showSelectedChips && selected.length > 0 && (
        <ul className="tag-picker-chips">
          {selected.map((name) => (
            <li key={name}>
              <span className="tag-picker-pill">
                <span className="tag-picker-pill-text">{name}</span>
                <button
                  type="button"
                  className="tag-chip-remove tag-picker-pill-remove"
                  aria-label={`Remove tag ${name}`}
                  onClick={() => onChange(selected.filter((t) => t !== name))}
                >
                  <span aria-hidden="true">×</span>
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
