---
name: Keepbook
description: A calm, booklike reader styled as library wayfinding — signage owns the chrome so the page can recede.
colors:
  gallery-paper: "#f7f7f5"
  mat-board: "#eceded"
  graphite-ink: "#1c1f1d"
  pencil-gray: "#525a54"
  bottle-green: "#22604a"
  bottle-green-deep: "#17452f"
  brass: "#8a6a24"
  brass-lit: "#c9a24e"
  enamel-board: "#1d3128"
  board-white: "#f2f4f1"
  board-soft: "#b9c6bd"
  lit-board: "#2c4a3b"
  manila: "#f0e8d5"
  manila-deep: "#e5dbc2"
  night-wall: "#141a17"
  night-raised: "#1d2521"
  highlight-tint: "#eee1b4"
  destructive-brick: "#a63d32"
typography:
  body:
    fontFamily: '"Literata", "Source Serif 4", Georgia, Charter, "Times New Roman", serif'
    fontSize: "18px"
    fontWeight: 400
    lineHeight: 1.6
  label:
    fontFamily: '"PT Sans", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif'
    fontSize: "13px"
    fontWeight: 700
    letterSpacing: "0.05em"
  panelTitle:
    fontFamily: '"PT Sans", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif'
    fontSize: "20px"
    fontWeight: 700
  code:
    fontFamily: 'ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, monospace'
    fontSize: "14px"
rounded:
  none: "0"
  slot: "50%"
spacing:
  xs: "4px"
  sm: "8px"
  md: "16px"
  lg: "24px"
  xl: "32px"
  2xl: "48px"
  3xl: "64px"
components:
  button-primary:
    backgroundColor: "{colors.bottle-green}"
    textColor: "{colors.board-white}"
    rounded: "{rounded.none}"
    padding: "0 16px"
    height: "44px"
  button-quiet:
    backgroundColor: "{colors.mat-board}"
    textColor: "{colors.graphite-ink}"
    rounded: "{rounded.none}"
    padding: "0 16px"
    height: "44px"
  card:
    backgroundColor: "{colors.mat-board}"
    textColor: "{colors.graphite-ink}"
    rounded: "{rounded.none}"
  classification-band:
    backgroundColor: "{colors.enamel-board}"
    textColor: "{colors.board-white}"
    height: "48px"
---

# Design System: Keepbook

## Overview

**Creative North Star: "The Reading Room Wayfinder"**

Keepbook is the library's wayfinding made software: enamel signage that names where you are and never moves. The system's one inversion is its identity — chrome steps **forward** graphically (a deep enamel band, white spaced caps, brass rules) so the article panel can be the brightest, quietest surface on screen. Uniform-whisper chrome is the refused default: when every element recedes equally, nothing orients the reader.

The reading voice is deliberately separate from the signage voice. Literata — a face designed for long-form ebook reading — carries hours of prose on cool paper; PT Sans — a public-wayfinding humanist sans — labels the chrome in spaced caps. The two never swap jobs.

**Key Characteristics:**

- Enamel bottle-green boards with white spaced caps own all chrome
- Brass (never gray) edges every board and quotation
- The current location is the _lit_ board — brighter fill, brass underline
- Layout geometry is pinned: 48px band, centered 64ch measure, no shadows outside dialogs
- Themes are families with a Light and a Dark version (ADR 0022): Reading Room (default — Daylight / Night, lit signage on dark walls), Paper (manila by day, warm umber by night), the hand-authored Marxism theme (ADR 0007), and High Contrast (issue #170 — the same world held to AAA text)

## Colors

A restrained paper world with one committed chrome color: neutral gallery paper and graphite-green ink carry the content; enamel green owns the chrome; brass is the metal that marks what is lit.

### Primary

- **Bottle Green** (#22604a): links, interactive text, focus-adjacent accents, and — as the solid fill behind board-white caps — the primary button. Deep enough for 4.5:1 on every paper surface.
- **Enamel Board** (#1d3128): the classification band and all board chrome. Flat on purpose — enamel signage _is_ flat painted metal; no texture, no gradient.

### Secondary

- **Brass** (#8a6a24 on paper, #c9a24e lit on boards): rules and edges only — the band's lit bottom edge, dialog top rules, quotation rules, focus rings. Brass marks what is metal; it is never body text.
- **Lit Board** (#2c4a3b): the current location's board fill, always paired with the brass underline. The one "you are here" signal.

### Neutral

- **Gallery Paper** (#f7f7f5): the default article ground — neutral-cool, deliberately _not_ cream.
- **Mat Board** (#eceded): raised cards, quiet buttons, inputs, dialogs.
- **Graphite Green** (#1c1f1d): body ink. **Pencil Gray** (#525a54): secondary text, placeholders, meta.
- **Board White** (#f2f4f1) / **Board Soft** (#b9c6bd): text on enamel — caps labels and secondary labels on the band.
- **Manila** (#f0e8d5) / **Night Wall** (#141a17): the Paper Light and Reading Room Dark (Night) scene grounds. **Umber Wall** (#1e1a14): Paper Dark's ground — the manila room after close, parchment ink (#ebe2cf), the bottle-green band below the article in luminance.

### Named Rules

**The Brightest Panel Rule.** The article surface is always the highest-luminance reading field on screen. Chrome may be graphic; the page stays quiet. If a decoration competes with the measure, the decoration loses.

**The Brass Rule.** Gray is for text, never for edges that matter. Rules that carry meaning — band edge, dialog top, quotation mark, focus — are brass. Hairlines between peers stay neutral (#d5d8d2).

**The One Lit Board Rule.** Exactly one navigation location is lit at a time. Lit = brighter green fill + board-white caps + 2px brass underline, driven by `aria-current`, never by color alone.

## Typography

**Display/Label Font:** PT Sans (self-hosted, with system sans fallback) — the wayfinding voice
**Body Font:** Literata variable (self-hosted, with Georgia fallback) — the reading voice
**Code Font:** system ui-monospace stack

**Character:** A public-signage sans against a book serif. The sans speaks only in spaced caps at 13px/700 for controls and labels; the serif never transforms. Chrome talks, prose reads — a label in caps is an instruction, a sentence in Literata is the product.

### Hierarchy

- **Panel Title** (PT Sans 700, 20px, 1.3): dialog and panel headings — chrome voice, sentence case.
- **Article H1** (Literata 600, 32px, 1.2) / **H2–H6** (Literata 600, 22px, 1.3): the article's own hierarchy, in the reading voice. Every sub-title level shares one calm register at the pinned 22px (issue #191 — h5/h6 formerly fell to UA defaults below body size); heading depth stays semantic and TOC-owned, and headings sit flush with the paragraph measure — no indentation.
- **Body** (Literata 400, reader-sized 16–24px, 1.4–1.8, 64ch default measure): the product's core surface.
- **Label** (PT Sans 700, 13px, +0.05em tracking, UPPERCASE): buttons, band nav, skip link, back links — the signage register. DOM text is never uppercased by content, only by CSS.
- **Meta** (PT Sans 400, 14px, 1.45): bylines, captions register, helper text.

### Named Rules

**The Two Voices Rule.** Prose is always Literata and never uppercase. Labels are always PT Sans caps. A UI string that mixes the voices (serif button, caps paragraph) is a bug.

## Layout

A single calm column system, pinned by contract. The 48px classification band spans full width, edged by a 1px brass-lit rule; geometry is load-bearing (paginated page budgets, progress-hairline and panel offsets all compute from `48px + 2px`) and must never change height. Content sits in a centered measure (default 64ch, reader-adjustable 40–88ch) on the paper ground. Spacing rides a 4px scale (4/8/16/24/32/48/64); every interactive target keeps a 44px minimum hit area. While reading, a second 48px board — the reader bar — sits sticky directly under the band and counts into every reader budget (`--top-chrome-h`: the paginated page height, the ribbon's seat, the scrolling reading line); the ribbon sits directly under the bar. Responsive: single column throughout; below 800px the destination links fold behind the Menu disclosure, and below 640px the wordmark collapses out of flow too (keyboard reachability preserved); the reader bar keeps its own phone overflow — furniture is removed, type is never shrunk. Long words and URLs break inside the measure rather than spill past it.

## Elevation & Depth

Flat by conviction, with exactly one earned shadow. Depth is conveyed by material and light, not by drop shadows: the enamel band is _in front_ because it is graphic and dark; the paper is _behind_ because it is luminous. Dialogs — the only true top-layer surfaces — carry the single elevation token (`0 1px 2px rgba(16,24,20,.07), 0 8px 24px rgba(16,24,20,.12)`) plus a 2px brass top rule and a deep green scrim. No other shadow exists in the system.

### Named Rules

**The One Elevation Rule.** If it is not a native `<dialog>`, it is flat. Cards, popovers, and sheets use raised surface color + hairlines, never shadows.

## Shapes

Corners are square on everything: panels, controls, cards, tags, dialogs, highlight marks. The one round shape is a highlight slot's circle, so a circle always means a slot. Native radios and sliders keep the platform's own shape. Borders are 1px hairlines between peers; the exceptions are semantic: the 2px brass band edge, the 2px brass dialog top, the 2px brass quotation rule, and the 2px lit-board underline.

## Components

### Buttons

The signage register: PT Sans 700 caps, +0.05em tracking, 13px, 44px min height.

- **Primary:** solid Bottle Green fill, Board White caps — the enamel board you press. Hover lights a brass edge; active mixes 12% brass into the fill.
- **Quiet:** Mat Board fill, 1px hairline, ink caps. Hover lights a brass edge and shifts text to Bottle Green.
- **Icon:** the 44px transparent square on the band (Board Soft glyph, Board White on hover, Brass when expanded); on paper it takes the Mat Board fill — except in a library row's actions, where it keeps the glyph alone on the card (as the reader bar on the page and the shared ⋯ do) and draws a brass edge on hover and while its menu is open (issue #245).
- **Destructive:** brick red (#a63d32) text on a 10% red tint; border appears on hover. Calm, never shouting.
- **Busy:** keeps its label and width; a prepended spinner rotates under the positive reduced-motion gate.
- **Note action** (`src/ui/ActionButton.tsx`): the ONE treatment for acting on a highlight or note — the annotation panel footer, the Highlights and notes rows and foot, and the Notebook rows. A Quiet button with a drawn icon and a short caption (Copy, Delete, Note, Edit note, Color, Tags, Remove, Go to) from 600px up; below 600px the caption folds away and the control is the 44px icon square, named by its accessible name, with the same words floating on hover, keyboard focus, and touch-and-hold (a hold inspects, never activates). The caption is always contained in the accessible name (label-in-name). A row with no room for captions uses the compact form — the icon square at every width.

### Classification Band (Navigation)

The 48px enamel board: brand mark and destination links as shelf boards. Links render in Board Soft caps on transparent boards; hover brightens to Board White; the current destination sits on the Lit Board with the brass underline (`aria-current`). Band icon triggers follow the icon-button board treatment. The band carries the app's destinations only — never reading tools, which live in the reader bar below it. The wordmark is the same on every destination, the Reader included — the band never changes between rooms. Below 800px the destination links fold behind the Menu disclosure; below 640px the name shows without the logo, and below 380px it clips out of flow — all while staying keyboard-reachable with visible focus.

### Reader Bar

The reading view's own 48px enamel board, sticky directly under the band and edged by the same lit brass rule: the way back (an arrow beside the "Back to library" label; below 800px the label folds to the arrow, still the accessible name), the reading's title in the chrome face (sentence case — a name, not a label — clipped to one line; aria-hidden, the article h1 stays the heading), the Reading details pencil beside it, then the reading tools as band icons: Contents, Highlights and notes (a bookmark glyph), Read aloud, the opt-in Correction view, Full page, the reading mode and Settings. Below 640px Read aloud, the Correction view and Full page fold behind "More reading tools" (a board-voiced panel, each tool named beside its glyph); the row keeps back, pencil, Contents, Highlights and notes, the disclosure, the reading mode and Settings, and below 480px the title steps out. In Full-page reading the bar leaves the budgets and floats over the page, appearing on reveal with the ✕ and the page-turn controls and fading when idle (no fade under reduced motion).

**The brand mark.** An open book with the unicursal hexagram cut out over its spine, the hexagram's top tip meeting the spine's upper notch: one drawing (`public/brand/lem.svg`, about 4:3), one color, painted as a mask in the band's ink so it follows every room and survives forced colors. The favicon is the same drawing on a warm-paper tile; no second artwork is ever drawn for small sizes. The installed-app icons, the Apple touch icon and the shared-link card image (`public/icons/`) are that tile too, rasterised from `lem.svg` by `npm run icons`; maskable icons are full-bleed paper with the mark inside the centred safe-zone circle.

**The Next sash.** On the Next channel only, a brass ribbon runs diagonally across the band's top-left corner reading NEXT in board ink (Label voice, ≥4.5:1 in every preset), and the favicon carries a matching brass corner sash. The sash is out of flow, pointer-transparent, and paints beneath the band's controls, so a focus ring always draws over it; the band never changes height. Where the row has room (640px up, and phones from 392px) the band's inline-start padding grows so the first item clears the ribbon; on narrower phones the row stays exactly Production's and the ribbon crosses the Menu button's empty corner beneath it. Production shows nothing.

### Highlights and notes

One reading's annotations, read beside the reading (ADR 0025). Where the inline-end margin band is at least 320px it **docks in that band** — the same band margin notes use, standing in for them — as a flat Mat Board panel (hairline, no shadow, no scrim: it is not a dialog), so the reading column never moves and nothing repaginates. Narrower, it is the inline-end modal sheet with the dialog anatomy. Inside, chrome speaks the signage voice and quotes speak Literata, **painted in their highlight's own tint** — the mark the reader made, in miniature. Head: the Panel Title with a quiet count and close. Tools: a 44px search field (quotes, notes, tags), the All / Highlights / Article notes type rail (the chosen board carries the brass underline and `aria-checked`), and chips for annotation tags (pressed = solid bottle green) plus a dashed "Couldn't place (n)" chip only when one exists. Rows are not cards: a hairline between peers, the quote clamped to three lines, the note to four, tags as small chips, and a foot of "On this page" (green caps), "Show all" (only when clipped) and one Open action. The entry the reader last moved to carries a full 2px brass border; "You are here" is a brass rule with its name in caps, the hall sign in miniature. Search matches are bold with a brass underline — never another fill. The foot holds Notebook and Export.

### Cards / Containers

Mat Board fill, 1px hairline, flat. Status cards, disclosure blocks, and library rows share this anatomy; spacing does the separating, never internal rule lines. A library row shows only its direct actions — mark finished or unfinished, and the Reading details pencil (the reader bar's) — then one ⋯, the same overflow menu as a shelf tile's book actions, holding the rest in plain words: a reading's highlights review and Remove; a book's Chapters, Reprocess and Remove. Remove is always last.

### Inputs / Fields

Mat Board-on-paper fill (surface inside dialogs), 1px hairline, 44px min height, PT Sans 14–16px, accent caret. Every `input`, `textarea`, and `select` takes the chrome face at the 16px field step by default — never the UA face, and never the reader's article size. The note editor is a field, not prose: PT Sans 14px, independent of the article's Font and Text size settings (issue #193). Placeholders render at Pencil Gray, never UA-faded. Focus takes the global 2px brass ring. Selection paints the classification tint (`--highlight`) under the theme's ink.

The one exception is renaming in place, where the field stands where a title stood: the library masthead's Library name field (issue #243) keeps the h1's type (Literata 600, 32px), sits on a 2px brass rule instead of a box, and carries its label above it in the Label voice and its character limit below in Meta. Its rename pencil beside the h1 is a transparent icon square, always visible, never revealed on hover.

### Highlight Marks (signature)

The annotation system speaks in classification tints: a default brass-paper tint plus yellow/green/blue/pink shelf-label fills, each carrying theme ink at ≥4.5:1 (test-enforced). State is shape-cued beyond color: solid fill, dotted underline for note-bearing, dashed outline for unresolved. The spoken-word marker is a separate tan fill with a solid accent underline — position, not annotation.

Completing a valid primary pointer selection does not save anything on its own: it shows the slot toolbar beside the selected passage, and choosing a slot saves the highlight with that slot's color and tags (holding a slot's number key while selecting saves with that slot directly). Right after a save, Escape removes the new, untouched highlight. Keyboard selections retain the explicit Highlight and Highlight + note actions, accessible through the toolbar or the H and N shortcuts.

Activating a saved highlight opens one annotation panel containing inline tags, slot application, color controls, and an optional note. Below the numbered slot row, one tags line holds the removable tag chips (32px pills in 44px cells) and, after the last chip, a + Tag button that becomes the tag field in the same spot; the slot row stays visible while tagging, and the line wraps only when the chips don't fit. On narrow screens the organization row wraps without compressing the editor or its actions. Existing notes appear immediately; empty highlights offer Add note. Only the note expands, above the organization area, color bar, and bottom action row. Add note disappears while the editor is visible, and existing notes do not carry a redundant Edit note action. Tag commitment is explicit (Enter or the picker's Add action); Escape peels one layer per press — uncommitted tag text (its suggestions close with it), then the open tag field, then the panel. Copy, Delete, and Add note are note actions (see Buttons): icon plus caption from 600px up, the 44px icon square with a floating name below. See [the panel simplification spec](docs/specs/annotation-panel-simplification.md) for the footer and inline-tag contract. Closing the panel saves and returns focus to its passage or originating list action. The panel sits beside the passage where space permits and becomes a bottom sheet on narrow screens. See [the annotation interaction brief](docs/specs/unified-annotation-panel.md) for dismissal, confirmation, and failure behavior.

### Custom Themes (the reader-built room)

The two custom slots (Custom light / Custom dark) let the reader repaint the room without losing the wayfinding grammar. The builder groups nine rows: the five surface seeds (Surface, Raised surface, Text, Accent, Hairline) and — under a "Frame" group — the four chrome tokens (Header background, Header text, Selected background, Borders and focus). An untouched chrome row shows its DERIVED value; editing a row simply stores it ("Reset to base colors" returns everything to derived). The accent is the room's hue anchor: the band and lit board take the accent's hue at the register's enamel lightness, the brass is the accent-hue metal, and the band text stays the near-white signage register.

**The Two Registers Rule.** Derivation follows the surface's light/dark disposition, never the slot's name: a light-disposition surface builds Daylight's register (dark enamel band, deep quiet metal), a dark one builds Night's (darker band, bright lit metal). The same accent on the two slots yields two different rooms — on purpose.

**The Custom Contrast Contract.** The derived/stored chrome is held to the same audit as the presets, test-enforced: band text ≥ 4.5:1 on the band, on the lit board, and on the solid fill; secondary band text ≥ 4.5:1 on the band; brass ≥ 3:1 on both paper surfaces; lit brass ≥ 3:1 on the band. The audit runs invisibly: a single short message ("Some color combinations may be hard to read.") appears only while a policed pair is below its threshold — no numerical readouts, no room terminology in the UI (#164). "Improve readability" nudges only a failing pair's own stored token, and only when the reader presses it — the reader's chosen colors are otherwise kept untouched, and the reader may decline and keep reading. Derived board text and lit brass adapt to their grounds. Arbitrary paper colors can make simultaneous brass contrast impossible; the message stays until the reader changes course or asks for the improvement.

### Specialty Themes (the flag rooms, ADR 0006/0007)

Hand-authored presets fly their identity on the chrome: **Marxism** (ADR 0007) in its Light and Dark versions (light — the pamphlet room: warm newsprint paper, deep oxblood-red enamel band, crimson links, red-brown metal; night — dark grey walls, deep-red enamel band, red links, lit-red metal). The Wayfinding grammar holds intact; ONE gradient material — the **soft wash** (`--flag-wash`, in the Marxism theme, the single-hue banner blend; the retired Trans and Bi pride themes, ADR 0006, return later as a Pride theme set) — paints exactly two moments: the dynamic progress hairline (whose `scaleX` compression would fragment hard stripes) and the lit current-location underline. Hard-stop flag geometry is refused: it read as chunky confetti chips at board scale and aliasing fragments under compression. The band's bottom edge stays the **basic lit metal** — a flag line there sat 1px above the wash and read as a clashing double-flag. The hooks default to the solid materials in `:root`, so every other preset and both custom rooms stay flat. The flag is identity, never meaning: the solid mark stays painted beneath the underline's `border-image`, forced colors strip it, and the article measure is never repainted. All palettes pass the full preset contrast audit (test-enforced in `themePalettes.test.ts`).

### High Contrast (issue #170)

The accessibility theme keeps the Wayfinder grammar — enamel band, white caps, one lit board, brass marking what is lit — and raises every bar: text pairs ≥ 7:1 (ink, secondary ink, links, destructive, board text, and ink on every marker fill), non-text marks ≥ 4.5:1 (focus ring and brass on both paper grounds, the band edge on the band, hairline borders, the ribbon). Calm rather than garish: off-white (#fcfbf8) and near-black (#0c0e0d) grounds, deep bottle green and deep brass instead of pure hues, and the hairline darkened into a real border. A reader's own colors still apply under it — custom highlight tints walk to ink-on-fill ≥ 7:1 and the ribbon color to ≥ 4.5:1, through the same walks every theme runs at AA (`paletteContrast` in `src/settings/themeResolution.ts`). Forced colors still override everything. Pinned in `themePalettes.test.ts`.

### Dialogs

Raised paper card, 2px brass top rule, the one elevation token, deep-green scrim (`rgba(16,24,20,.55)`). Native `<dialog>` top-layer only.

## Do's and Don'ts

### Do:

- **Do** keep chrome in the signage voice: PT Sans caps, enamel fills, brass edges.
- **Do** reserve brass for rules, focus, and lit states — and gray for hairlines between peers.
- **Do** theme every browser surface from the palette: selection tint, caret, focus ring are tokens, not defaults.
- **Do** keep the 48px band, 44px targets, and the 4px spacing scale exact — they are load-bearing contracts. The one exception: with a mouse, the paged page's footer is 32px and the controls in it stand no taller than it (28px to 32px); phones and touch screens keep a 48px footer and 44px targets.
- **Do** express state beyond color: weight, underline, shape, and `aria-current`/`aria-expanded` carry what brass and green suggest.

### Don't:

- **Don't** warm the default paper. Gallery Paper is neutral-cool; cream/beige is the retired default (ADR 0005), and warmth lives only in the explicit Warm paper theme.
- **Don't** add shadows outside native dialogs, or gradients/glass anywhere — enamel is flat. The single exception is the specialty rooms' ribbon hooks (ADR 0006/0007); never extend gradients past them.
- **Don't** let the signage voice leak into prose: no caps, no PT Sans inside the article measure.
- **Don't** light two boards at once, and never convey current/hover state by color alone.
- **Don't** shrink type to fit narrow screens — remove furniture instead (the staged-collapse discipline).
