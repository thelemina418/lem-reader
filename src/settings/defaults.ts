// src/settings/defaults.ts
// The D-07 warm-paper baseline as a JS object — the JS mirror of the `:root`
// token block in src/app.css (lines 6–34) and the Reset target (D2-04).
// "Reset to defaults" sets SettingsContext state to this object and clears any
// persisted overrides. schemaVersion is the STATE-04 migration hook.
import { defaultHighlightSlots, legacySlotId } from "../content/schema";
import type { ReaderSettings } from "../content/schema";

export const DEFAULT_SETTINGS: ReaderSettings = {
  // Issue #40 — the read-aloud preferences (voice + rate) bump the canonical
  // write version 2 → 3. voice stays undefined (the platform default voice —
  // the honest default until the reader picks one) and rate defaults to the
  // schema's 1× multiplier; both are applied to playback by the read-aloud
  // engine (the Reading-settings controls arrive with the completion ticket).
  // Issue #115 — the library sort preference bumps the canonical write
  // version 3 → 4.
  // Issue #120 — the independent Custom light / Custom dark slots bump the
  // canonical write version 4 → 5. Neither slot is set by default (the
  // D-07 sepia baseline carries no custom record; a slot's record appears
  // on first activation or when the #120 migration places one).
  // Issue #163 — the remembered "Open after adding" add-dialog preference
  // bumps the canonical write version 5 → 6. Checked by default: opening
  // what you just added is the expectation a first-run reader brings;
  // unchecking it is the deliberate quiet-add choice, remembered hereafter.
  // Issue #195 — the five highlight slots + the explicit default-slot choice
  // bump the canonical write version 6 → 7. The slots seed from the shipped
  // Default/Yellow/Green/Blue/Pink set (empty tags) with slot 1 ("Default")
  // selected — the color ordinary creation has always used, so the default
  // changes nothing for existing readers until they edit a slot.
  // Issue #41 — the ordered 1..10 slot list with stable identities (the
  // default names an identity) bumps the canonical write version 8 → 9.
  // Issue #169 — the theme family + appearance split bumps the canonical
  // write version 9 → 10.
  // Issue #171 — the named custom themes bump the canonical write version
  // 10 → 11 (no custom theme exists until the reader duplicates one).
  schemaVersion: 11, // STATE-04 — bumped from 10 → 11 in issue #171 (named custom themes)
  font: "serif", // D-07 warm-paper serif
  size: 18, // D-07 default body size
  measure: 64, // D-07 calm measure
  spacing: "comfortable", // D-07 line-height 1.6
  theme: "reading-room", // ADR 0005/0022 — Reading Room (the old Daylight/Night)
  // Issue #169 — a brand-new reader follows the device; existing readers
  // arrive with their old version pinned (settingsMigration.ts).
  appearance: "system",
  animatePageTurns: false,
  readingMode: "paginated", // D4-12 — paginated default per PROJECT.md
  showReadAloud: true,
  speechNoticeDismissed: false,
  voice: undefined, // read-aloud: the platform default voice
  rate: 1, // read-aloud: the 1× speech rate multiplier
  librarySort: "recently-added", // #115 — the shipped pre-control order (#114)
  openAfterAdd: true, // #163 — successful ingestion opens the item (books at
  // their first readable chapter); unchecking remembers the quiet add.
  // #195 — the shipped highlight slots (#41: an ordered 1..10 list; a FRESH copy — see
  // defaultHighlightSlots) and the explicit default-slot choice (slot 1).
  highlightSlots: defaultHighlightSlots(),
  defaultHighlightSlotId: legacySlotId(0), // #41 — the default names slot 1's identity
  showMarginNotes: true, // #127 — notes shown in the margin when there is room
};
