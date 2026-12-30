// src/ui/icons.tsx
// Issue #77 — the ONE shared icons module (decision #69). Every glyph in
// the app renders from this anatomy: 24-unit grid, 1.5px currentColor
// stroke, round caps/joins, fill none, aria-hidden + focusable="false" so
// the glyph never enters the focus order or the accessible tree — each
// host button's aria-label carries the full accessible name (D13-12 icon
// policy: a real inline SVG, never an emoji character). The hiding is
// baked into the anatomy — no consumer passes it per call site.
//
// className is available for the rare glyph that carries a layout hook
// (the review jump arrow's size class).

interface IconProps {
  className?: string;
}

function Svg({
  size,
  className,
  children,
}: IconProps & { size: number; children: React.ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className={className}
    >
      {children}
    </svg>
  );
}

/** Gear — settings. */
export function GearIcon(props: IconProps) {
  return (
    <Svg size={20} {...props}>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
    </Svg>
  );
}

/** Menu — the narrow-width destination disclosure (issue #19). */
export function MenuIcon(props: IconProps) {
  return (
    <Svg size={20} {...props}>
      <path d="M4 7h16M4 12h16M4 17h16" />
    </Svg>
  );
}

/** Bookmark ribbon — Highlights and notes (the reader bar's drawer of this
 * reading's highlights and article notes). */
export function BookmarkIcon(props: IconProps) {
  return (
    <Svg size={20} {...props}>
      <path d="M18 21l-6-4.5L6 21V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2z" />
    </Svg>
  );
}

/** Left arrow — the reader bar's way back (Back to library). */
export function BackIcon(props: IconProps) {
  return (
    <Svg size={20} {...props}>
      <path d="M19 12H5" />
      <path d="M11 18l-6-6 6-6" />
    </Svg>
  );
}

/** Tag label with pin dot — tags trigger. */
export function TagIcon(props: IconProps) {
  return (
    <Svg size={20} {...props}>
      <path d="M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42z" />
      <circle cx="7.5" cy="7.5" r="0.5" fill="currentColor" />
    </Svg>
  );
}

/** Three-line contents — TOC trigger. */
/** Table of contents — an outline, not the Menu's three bars: entry
 * markers with a nested (indented) sub-entry, so Contents never reads as a
 * second Menu on the phone band. */
export function ContentsIcon(props: IconProps) {
  return (
    <Svg size={20} {...props}>
      <circle cx="4.5" cy="6" r="1" fill="currentColor" stroke="none" />
      <path d="M8 6h12" />
      <circle cx="8.5" cy="12" r="1" fill="currentColor" stroke="none" />
      <path d="M12 12h8" />
      <circle cx="4.5" cy="18" r="1" fill="currentColor" stroke="none" />
      <path d="M8 18h12" />
    </Svg>
  );
}

/** Printed pages (issue #234) — two pages side by side, an open document. */
export function PrintedPagesIcon(props: IconProps) {
  return (
    <Svg size={20} {...props}>
      <rect x="3" y="4" width="8" height="16" rx="1" />
      <rect x="13" y="4" width="8" height="16" rx="1" />
      <path d="M5.5 8h3M5.5 11h3M5.5 14h2M15.5 8h3M15.5 11h3M15.5 14h2" />
    </Svg>
  );
}

/** More tools — the band's overflow disclosure (three dots). */
export function MoreIcon(props: IconProps) {
  return (
    <Svg size={20} {...props}>
      <circle cx="5" cy="12" r="1.25" fill="currentColor" stroke="none" />
      <circle cx="12" cy="12" r="1.25" fill="currentColor" stroke="none" />
      <circle cx="19" cy="12" r="1.25" fill="currentColor" stroke="none" />
    </Svg>
  );
}

/** Read aloud — a speaker with sound waves. */
export function ReadAloudIcon(props: IconProps) {
  return (
    <Svg size={20} {...props}>
      <path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" />
      <path d="M15.5 9a4 4 0 0 1 0 6" />
      <path d="M18 6.5a7.5 7.5 0 0 1 0 11" />
    </Svg>
  );
}

/** Single bounded page with a corner fold — paginated mode. */
export function PaginatedIcon(props: IconProps) {
  return (
    <Svg size={20} {...props}>
      <path d="M7 3h7l4 4v14a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z" />
      <path d="M14 3v4h4" />
      <path d="M9 13h6" />
      <path d="M9 17h4" />
    </Svg>
  );
}

/** Two outlined blocks with a type tick — the Correction view (issue #70). */
export function BlocksIcon(props: IconProps) {
  return (
    <Svg size={20} {...props}>
      <rect x="4" y="4" width="16" height="7" rx="1" />
      <rect x="4" y="14" width="16" height="6" rx="1" />
      <path d="M7 7.5h4" />
      <path d="M7 17h6" />
    </Svg>
  );
}

/** Continuous vertical flow — scrolling mode. */
export function ScrollingIcon(props: IconProps) {
  return (
    <Svg size={20} {...props}>
      <path d="M6 5h12" />
      <path d="M6 10h12" />
      <path d="M6 15h12" />
      <path d="M6 20h8" />
      <path d="M18 18l2 2-2 2" />
      <path d="M20 20h-6" />
    </Svg>
  );
}

/** Page-turn chevrons (24px — the page-edge chrome register). */
export function ChevronLeftIcon(props: IconProps) {
  return (
    <Svg size={24} {...props}>
      <path d="M15 18l-6-6 6-6" />
    </Svg>
  );
}
export function ChevronRightIcon(props: IconProps) {
  return (
    <Svg size={24} {...props}>
      <path d="M9 18l6-6-6-6" />
    </Svg>
  );
}

/** Four outward corners — Full-page reading (issue #195). */
export function FullPageIcon(props: IconProps) {
  return (
    <Svg size={20} {...props}>
      <path d="M4 9V4h5" />
      <path d="M15 4h5v5" />
      <path d="M20 15v5h-5" />
      <path d="M9 20H4v-5" />
    </Svg>
  );
}

/** × — close/dismiss. */
export function CloseIcon(props: IconProps) {
  return (
    <Svg size={20} {...props}>
      <line x1="18" y1="6" x2="6" y2="18" />
      <line x1="6" y1="6" x2="18" y2="18" />
    </Svg>
  );
}

/** Check-circle — mark-read affordance (one glyph, two states via the
 * button's aria-label). */
export function CheckIcon(props: IconProps) {
  return (
    <Svg size={20} {...props}>
      <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
      <path d="M22 4 12 14.01l-3-3" />
    </Svg>
  );
}

/** Open-arc spinner — the in-flight state. Rotation rides the positive
 * reduced-motion gate; a static arc is still a distinct shape from the
 * check. Prepend beside the label — never swap it for text. */
export function SpinnerIcon(props: IconProps) {
  return (
    <Svg size={20} {...props}>
      <path d="M21 12a9 9 0 1 1-9-9" />
    </Svg>
  );
}

/** Pencil — edit affordance (note edits, the library name, and Edit reading
 * details in the reader bar and on library rows). */
export function EditIcon(props: IconProps) {
  return (
    <Svg size={20} {...props}>
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
    </Svg>
  );
}

/** Two stacked sheets — copy affordance (the annotation panel footer). */
export function CopyIcon(props: IconProps) {
  return (
    <Svg size={20} {...props}>
      <rect x="9" y="9" width="12" height="12" rx="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </Svg>
  );
}

/** Two brackets pushed apart — Highlight adjusting (issue #258): move a
 * highlight's ends. */
export function AdjustIcon(props: IconProps) {
  return (
    <Svg size={20} {...props}>
      <path d="M7 5H4v14h3" />
      <path d="M17 5h3v14h-3" />
      <path d="M9 12h6" />
    </Svg>
  );
}

/** Waste-bin — remove affordance. */
export function TrashIcon(props: IconProps) {
  return (
    <Svg size={20} {...props}>
      <path d="M3 6h18" />
      <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
      <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
      <path d="M10 11v6" />
      <path d="M14 11v6" />
    </Svg>
  );
}

/** South-west → north-east arrow — "go to article" in the review panel. */
export function JumpToArticleIcon(props: IconProps) {
  return (
    <Svg size={20} {...props}>
      <path d="M7 17L17 7" />
      <path d="M8 7h9v9" />
    </Svg>
  );
}

/** Tray with a downward arrow — export / download affordance (the
 * highlights drawer's Export highlights). */
export function DownloadIcon(props: IconProps) {
  return (
    <Svg size={20} {...props}>
      <path d="M12 3v12" />
      <path d="M7 10l5 5 5-5" />
      <path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
    </Svg>
  );
}

/** Bulleted list — open the Annotations review of this article (the
 * highlights drawer's Review annotations). */
export function ReviewListIcon(props: IconProps) {
  return (
    <Svg size={20} {...props}>
      <path d="M9 6h11" />
      <path d="M9 12h11" />
      <path d="M9 18h11" />
      <circle cx="4.5" cy="6" r="1" />
      <circle cx="4.5" cy="12" r="1" />
      <circle cx="4.5" cy="18" r="1" />
    </Svg>
  );
}

/** Droplet — change-highlight-color affordance (the review panel). */
export function DropletIcon(props: IconProps) {
  return (
    <Svg size={20} {...props}>
      <path d="M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0z" />
    </Svg>
  );
}

/** Plus — the Add-to-Library trigger (header icon on Highlights). */
export function PlusIcon(props: IconProps) {
  return (
    <Svg size={20} {...props}>
      <path d="M12 5v14" />
      <path d="M5 12h14" />
    </Svg>
  );
}

/** List with a plus — Add to list (issue #246, the reader bar's button). */
export function ListAddIcon(props: IconProps) {
  return (
    <Svg size={20} {...props}>
      <path d="M4 6h11" />
      <path d="M4 12h11" />
      <path d="M4 18h7" />
      <path d="M18 15v6" />
      <path d="M15 18h6" />
    </Svg>
  );
}

/** Image — the refused/no-dims figure placeholder. */
export function ImageIcon(props: IconProps) {
  return (
    <Svg size={20} {...props}>
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <circle cx="9" cy="9" r="1.5" />
      <path d="m21 15-3.5-3.5-9 9" />
    </Svg>
  );
}

/** Undo — mark a finished article as unread. */
export function UndoIcon(props: IconProps) {
  return (
    <Svg size={24} {...props}>
      <path d="M9 4 4 9l5 5" />
      <path d="M4 9h9a6 6 0 0 1 0 12" />
    </Svg>
  );
}

/** Magnifier — search inside a list (Highlights and notes). */
export function SearchIcon(props: IconProps) {
  return (
    <Svg size={18} {...props}>
      <circle cx="11" cy="11" r="6.5" />
      <line x1="16" y1="16" x2="20.5" y2="20.5" />
    </Svg>
  );
}

/** Highlighter — the reading's highlights. */
export function HighlighterIcon(props: IconProps) {
  return (
    <Svg size={18} {...props}>
      <path d="M4 20h7" />
      <path d="m8 16-2-2 9-10 4 4-9 9z" />
    </Svg>
  );
}

/** Note slip with a folded corner — highlights with notes. */
export function NoteIcon(props: IconProps) {
  return (
    <Svg size={18} {...props}>
      <path d="M5 4h14v12l-4 4H5z" />
      <path d="M8.5 9h7M8.5 13h4" />
    </Svg>
  );
}

/** Page with a folded corner — article notes. */
export function ArticleNoteIcon(props: IconProps) {
  return (
    <Svg size={18} {...props}>
      <path d="M6 3h9l4 4v14H6z" />
      <path d="M9.5 12h6M9.5 16h4" />
    </Svg>
  );
}

/** Short stacked lines — shortened entries in a list. */
export function CompactListIcon(props: IconProps) {
  return (
    <Svg size={18} {...props}>
      <path d="M4 6h16M4 10h16M4 14h16M4 18h16" />
    </Svg>
  );
}
