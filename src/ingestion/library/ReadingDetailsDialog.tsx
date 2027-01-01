// src/ingestion/library/ReadingDetailsDialog.tsx
// The reader-menu consolidation (CONTEXT.md "Reading details") — the ONE
// editor for what the reader says about an article: its article tags and
// its display title, author, published date, and source link. Opened from
// the reader's header and from the library row alike; it replaced both the
// reader's tag popover and the library's separate tags + Edit metadata
// actions. Save commits tags and fields together in the one put below;
// Cancel and Esc discard both (the tags are a DRAFT until Save — TagEntry
// writes through its saveTags override into dialog state, never to disk).
// A book chapter edits only its tags: the display fields belong to the book
// and show read-only (the book's EFFECTIVE values), with a way to open the
// book's own Reading details in place. The source tools (PDF repair,
// Reprocessing) appear only where the library opens it — never under the
// reader's own page.
//
// Issue #221 (#180) — a BOOK target: the same dialog edits a book's tags
// and its display title, author (one free-text line, pre-filled with the
// ingested authors joined) and published date. No source link (books come
// from files) and no publisher. The ingested title/authors/publishedDate
// are never overwritten: the reader's values ride the readerTitle /
// readerAuthor / readerPublishedAt overrides, and a value equal to the
// ingested one (or blank) stores no override. Opened from the library book
// row, the book page, "Review details after adding" on a book save, and a
// chapter's own Reading details. Its write is the ONE books-table put in
// Save, the articles-table put's twin.
//
// A book's Cover (CONTEXT.md "Cover"): the reader may choose a picture and
// crop it (CoverPicker), or go back to the book's own cover. A draft like
// every other field; on Save the crop is drawn into a stored cover and
// written with the book row in ONE books+assets transaction, the reader's
// earlier cover row deleted with it. The ingested coverAssetId and its row
// are never touched (ADR 0014).
//
// Lineage: Plan 17-02 Task 2 — EditMetadataDialog (D17-01, D17-02, D17-03, D17-04,
// D17-08, META-01/META-03). Native <dialog> hosting the reader-owned title/
// author override write, extended with the readerPublishedAt/readerSourceUrl
// overrides (the same mechanism, two more display fields: the provenance
// date and the "Originally published at" link). STRUCTURAL CLONE of
// RemoveConfirm.tsx (the shipped dialog grammar) + AddDialog.tsx (labeled
// inputs, prevented-submit forms, in-flight guard) per Pitfall 8 — NO shared
// dialog abstraction, NO shared metadata-write service.
//
// Five-part dialog grammar (cloned verbatim from RemoveConfirm/AddDialog):
//   1. useEffect open↔showModal/close sync with idempotent guards
//   2. triggerRef captures document.activeElement on open; the `close`
//      listener restores it (Pitfall 1)
//   3. Explicit .focus() on [data-initial-focus] after showModal (WebKit
//      does not auto-focus modal-dialog controls)
//   4. Esc routed through the parent's onCancel: `cancel` preventDefault +
//      the live submittingRef mirror decides (the 09-05 wedge lesson /
//      16-02 double-submit guard) — no dismissal while the put is in flight
//   5. data-initial-focus on the NON-destructive control (Cancel, not Save)
//
// CRITICAL — Pitfall 8 (single write site): the ONLY override write (the
// Dexie articles-table put) lives in the Save handler in THIS file. Never
// in a catch block, never in an effect, never a shared write service.
//
// The pinned title-validity rule (OQ4 / D17-04): a blank title plus Save is
// INVALID. Save is disabled while the title is blank after trim AND
// titleReset is false, with the calm inline explanation. Reset title is the
// ONE explicit clear affordance — it re-enables Save with an empty field so
// the save OMITS the readerTitle key (whole-row put deletes it — META-03).
// Never persist a blank override: min(1) at the schema boundary would drop
// the ENTIRE row on the next safeParse read (Pitfall 2 row-poison).
//
// The published-date conversion contract: the schema stores ISO datetime
// (the canonical publishedAt shape — every consumer's formatter works
// unchanged), but the reader knows a DAY, not a clock time, so the field is
// a native date input converted to UTC-noon ISO on save. Noon UTC renders
// as the reader's chosen calendar date across UTC-11..UTC+11 (the display
// is dateStyle-only), and isoToDateInput inverts losslessly by slicing the
// first ten characters.
//
// Issue #98 (decision #96) — HONEST WRITE FAILURES: a failed put keeps the
// dialog open with a calm error line through the ONE StatusRegion
// primitive, and onSaved (which closes + invalidates the snapshot) fires
// ONLY after the write resolves — the row list can never claim a save that
// did not land. The Save button carries the unified in-flight register
// while the put runs (spinner arc + aria-busy + disabled — the
// ReadingStateButton pattern). The fresh-open reset clears a prior
// session's error (the D16-08 discipline).
import { useEffect, useRef, useState, type FormEvent } from "react";
import type { CanonicalArticle } from "../../content/types";
import type { Book } from "../../content/schema";
import { db } from "../../persistence/db";
import type { AssetRecordRow } from "../../persistence/db";
import { CoverPicker } from "./CoverPicker";
import { INITIAL_CROP, renderCoverCrop, type CoverCrop, type CoverPicture } from "./coverCrop";
import { getBook } from "../../persistence/booksStore";
import { effectiveBookAuthor, effectiveBookTitle, joinBookAuthors } from "./effectiveMetadata";
import { formatIsoDate } from "./formatDate";
// Issue #98 — the ONE polite status-region primitive + the shared
// BusyButton in-flight register.
import { StatusRegion } from "../../ui/StatusRegion";
import { BusyButton } from "../../ui/BusyButton";
import { PdfRepairPanel } from "./PdfRepairPanel";
import { ReprocessPanel } from "./ReprocessPanel";
import { PrintedPagesPanel } from "./PrintedPagesPanel";
import { offersPrintedPages } from "../../persistence/printedPagesStore";
import { isUploadSource } from "../../persistence/reprocessStore";
import { TagEntry } from "../../reader/TagEntry";
import { routeToStoredCasing } from "./tagsStore";
import { invalidateLibrarySnapshot } from "./librarySnapshotBus";

/** isoToDateInput — ISO datetime → the "YYYY-MM-DD" a date input holds. */
function isoToDateInput(iso: string): string {
  return iso.slice(0, 10);
}

// The canonical-date hint uses the ONE localized date voice (medium style)
// — no local Intl copy (the duplicated-formatter anti-pattern).
const formatCanonicalDate = (iso: string): string => formatIsoDate(iso, "medium");

/** dateInputToIso — "YYYY-MM-DD" → UTC-noon ISO datetime; undefined for
 * anything else (defensive — a type=date input only yields valid values or
 * "", so an undefined result is the absent-override state). */
function dateInputToIso(value: string): string | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
  const date = new Date(`${value}T12:00:00Z`);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

/** The ingested book date (a raw OPF dc:date string — "1999", "2001-05",
 * "2001-05-03", or a full datetime) as a date input value: only a full
 * calendar date fits the input; anything coarser leaves it empty. */
function bookDateToDateInput(raw: string | undefined): string {
  return raw !== undefined && /^\d{4}-\d{2}-\d{2}/.test(raw) ? raw.slice(0, 10) : "";
}

/** The ingested book date for the quiet hint: a full calendar date in the
 * one localized date voice (read at UTC noon, so it never slips a day), any
 * coarser value (a bare year) exactly as the file gives it. */
function formatBookDate(raw: string): string {
  const day = bookDateToDateInput(raw);
  return day !== "" ? formatCanonicalDate(`${day}T12:00:00Z`) : raw;
}

/** isValidHttpUrl — the httpUrl mirror of the schema's canonical guard.
 * The field is a native type=url input (constraint validation refuses an
 * invalid value before Save can pass), so this is defense-in-depth — but a
 * NONEMPTY invalid value BLOCKS Save with the calm inline explanation
 * (the honesty constraint: an unsaveable value refuses reader-visibly, it
 * is never silently dropped while the rest of the row saves). */
function isValidHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

/** Cross-engine focus management (Pitfall 1 + WebKit quirk — the 02-01
 * lesson): explicitly focus [data-initial-focus] — the Cancel button (the
 * non-destructive control; an accidental Enter must not commit a write). */
function focusInitial(dlg: HTMLDialogElement) {
  const initial =
    dlg.querySelector<HTMLElement>("[data-initial-focus]") ??
    dlg.querySelector<HTMLElement>(
      "button, [href], input, select, textarea, [tabindex]:not([tabindex='-1'])",
    ) ??
    dlg;
  initial.focus();
}

/** One value's Reset. It goes once pressed, so focus moves to the field. */
function ResetButton({
  what,
  inputId,
  disabled,
  onReset,
}: {
  what: string;
  inputId: string;
  disabled: boolean;
  onReset: () => void;
}) {
  return (
    <button
      type="button"
      className="btn btn-quiet detail-reset"
      disabled={disabled}
      onClick={() => {
        onReset();
        document.getElementById(inputId)?.focus();
      }}
    >
      Reset <span className="visually-hidden">{what}</span>
    </button>
  );
}

interface ReadingDetailsDialogProps {
  /** When true, the dialog is open via showModal (focus-trapped). */
  open: boolean;
  /** The article whose details are being edited (null while closed, or
   *  when the target is a book). */
  article: CanonicalArticle | null;
  /** Issue #221 — a book target: the dialog edits the book's tags, title,
   *  author and published date. Wins over `article` when both are given. */
  book?: Book | null;
  /** Invoked after the put resolves, with the article row as saved (no
   *  argument when the save was a book's). */
  onSaved: (saved?: CanonicalArticle) => void;
  /** Invoked by the cancel button (or Esc). */
  onCancel: () => void;
  /**
   * Show the source tools (PDF repair, Reprocessing). The library row
   * passes true; the reader leaves them out — they rebuild the article the
   * reader is reading.
   */
  sourceTools?: boolean;
  /** The control that opened the dialog; focus returns to it on close.
   *  Defaults to whatever held focus at open. */
  opener?: HTMLElement | null;
}

export function ReadingDetailsDialog({
  open,
  article,
  book = null,
  onSaved,
  onCancel,
  sourceTools = false,
  opener = null,
}: ReadingDetailsDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  // Capture the previously-focused element (the row's edit button) on open
  // so the close handler can restore focus (Pitfall 1).
  const triggerRef = useRef<HTMLElement | null>(null);

  // ── Field state (D17-03/D17-04) ─────────────────────────────────────────
  // titleValue seeds from the existing override (or empty — the canonical
  // value is visible ONLY as the placeholder, display-only, never
  // persisted). An empty author field IS the no-override state; only the
  // title needs the explicit titleReset flag (empty title + no Reset is the
  // one invalid combination).
  const [titleValue, setTitleValue] = useState("");
  const [authorValue, setAuthorValue] = useState("");
  const [publishedValue, setPublishedValue] = useState("");
  const [sourceUrlValue, setSourceUrlValue] = useState("");
  const [titleReset, setTitleReset] = useState(false);
  // The tag DRAFT: TagEntry's saveTags override lands here, never on disk,
  // so Cancel discards tag changes with the rest. `session` remounts the
  // picker per open (a prior session's typed text never leaks).
  const [tagsValue, setTagsValue] = useState<string[]>([]);
  const [session, setSession] = useState(0);
  const [saving, setSaving] = useState(false);
  // Issue #98 — the honest-failure state: a rejected put keeps the dialog
  // open with the calm error line (never closes as if it saved).
  const [saveError, setSaveError] = useState(false);
  // A book's cover draft (CoverPicker): the chosen picture and its crop, or
  // the reader's ask to show the book's own cover again. `coverError` is a
  // picture the browser could not draw into a cover at Save.
  const [coverPicture, setCoverPicture] = useState<CoverPicture | null>(null);
  const [coverCrop, setCoverCrop] = useState<CoverCrop>(INITIAL_CROP);
  const [useOriginalCover, setUseOriginalCover] = useState(false);
  const [coverError, setCoverError] = useState(false);
  // A decoded picture holds memory until closed: release it when it is
  // replaced, dropped, or the dialog unmounts.
  useEffect(() => {
    if (coverPicture === null) return;
    return () => coverPicture.close();
  }, [coverPicture]);
  // Live mirror rewritten EVERY render (the AddDialog L110-116 discipline):
  // the long-lived `cancel` listener below must read the CURRENT saving
  // state, not a stale closure capture.
  const submittingRef = useRef(false);
  submittingRef.current = saving;

  // Issue #221 — the book a chapter's dialog switched to in place ("Open
  // the book's Reading details"). Cleared on every fresh open.
  const [switchedBook, setSwitchedBook] = useState<Book | null>(null);
  // The book being edited, when the target is a book: the host's book, or
  // the chapter's book the reader switched to.
  const bookTarget: Book | null = switchedBook ?? book;
  // The article being edited, when the target is an article or chapter.
  const articleTarget: CanonicalArticle | null = bookTarget === null ? article : null;
  // A book chapter's title, author, date and source belong to the book
  // (a chapter is not overridable; the book's own overrides live on the Book
  // record, issue #220): they show read-only, and the
  // save carries them through untouched.
  const chapterBookId = articleTarget?.ingestionMeta?.bookId;
  const displayLocked = chapterBookId !== undefined;
  // The chapter's book, read on open: its read-only fields show the book's
  // EFFECTIVE values (the one name the book has everywhere), and it is the
  // target "Open the book's Reading details" switches to. Null until the
  // read lands, or when the book is gone (the fields then show the
  // chapter's own values and the switch stays hidden).
  const [chapterBook, setChapterBook] = useState<Book | null>(null);
  useEffect(() => {
    if (!open || chapterBookId === undefined || switchedBook !== null) return;
    let cancelled = false;
    setChapterBook(null);
    Promise.resolve()
      .then(() => getBook(chapterBookId))
      .then((found) => {
        if (!cancelled) setChapterBook(found);
      })
      .catch(() => {
        // An unreadable book leaves the chapter's own read-only values.
      });
    return () => {
      cancelled = true;
    };
  }, [open, chapterBookId, switchedBook]);
  // A built-in article (a bundled fixture such as the starter article) has
  // no stored row to carry the reader's details. Writing would mint a
  // library row out of thin air, so the dialog says so plainly and offers
  // only Close. Asked of the store itself on open (older saved rows carry
  // no ingestionMeta, so that field cannot decide it); until the answer
  // lands the form shows — the ordinary case. A book is always stored.
  const [persisted, setPersisted] = useState(true);
  useEffect(() => {
    if (!open || !article || book !== null) return;
    let cancelled = false;
    setPersisted(true);
    Promise.resolve(db.articles.get(article.id))
      .then((row) => {
        if (!cancelled) setPersisted(row !== undefined);
      })
      .catch(() => {
        // An unreadable store is not proof of absence: keep the form; a
        // failed save still reports itself honestly.
      });
    return () => {
      cancelled = true;
    };
  }, [open, article, book]);
  const showForm = persisted || bookTarget !== null;

  // The pinned validity rules: clearing an EXISTING title override needs
  // Reset title (the explicit clear affordance) — a blank field there is
  // ambiguous, while a blank field on an article with no override is simply
  // "no override" (so a tags-only edit saves). A nonempty but invalid
  // source URL blocks Save with the calm explanation (honesty — the row
  // never saves with that value silently discarded). A book follows the
  // same title rule; it has no source link.
  const titleBlocked =
    !displayLocked &&
    titleValue.trim().length === 0 &&
    !titleReset &&
    (bookTarget ?? articleTarget)?.readerTitle !== undefined;
  const sourceUrlInvalid =
    articleTarget !== null &&
    !displayLocked &&
    sourceUrlValue.trim().length > 0 &&
    !isValidHttpUrl(sourceUrlValue.trim());
  const saveBlocked = titleBlocked || sourceUrlInvalid;

  /** seedFields — fresh field state from the target's CURRENT override
   * state (every open, and the in-place switch to a chapter's book). A
   * book's author line starts filled with the ingested authors joined (or
   * its override); every other empty field is the no-override state. */
  function seedFields(nextBook: Book | null, nextArticle: CanonicalArticle | null) {
    if (nextBook !== null) {
      setTitleValue(nextBook.readerTitle ?? "");
      setAuthorValue(nextBook.readerAuthor ?? joinBookAuthors(nextBook.authors) ?? "");
      setPublishedValue(
        nextBook.readerPublishedAt !== undefined ? isoToDateInput(nextBook.readerPublishedAt) : "",
      );
      setSourceUrlValue("");
      setTagsValue(nextBook.tags ?? []);
    } else {
      setTitleValue(nextArticle?.readerTitle ?? "");
      setAuthorValue(nextArticle?.readerAuthor ?? "");
      setPublishedValue(
        nextArticle?.readerPublishedAt !== undefined
          ? isoToDateInput(nextArticle.readerPublishedAt)
          : "",
      );
      setSourceUrlValue(nextArticle?.readerSourceUrl ?? "");
      setTagsValue(nextArticle?.tags ?? []);
    }
    setTitleReset(false);
    setSession((n) => n + 1);
    setSaving(false);
    // Issue #98 — a prior session's failed-save error never leaks.
    setSaveError(false);
    setCoverPicture(null);
    setCoverCrop(INITIAL_CROP);
    setUseOriginalCover(false);
    setCoverError(false);
  }

  // ── Dialog shell — RemoveConfirm clone + the AddDialog D16-08 reset ────
  // Sync the `open` prop with the underlying <dialog> state (idempotent
  // guards). On EVERY false→true transition the field state RESETS from
  // the captured target's current override state — a prior canceled edit
  // never leaks into the next one, and a fresh open after a save shows the
  // persisted override.
  useEffect(() => {
    const dlg = ref.current;
    if (!dlg) return;
    if (open && !dlg.open) {
      // WebKit does not focus a clicked button, so prefer the opener the
      // caller names over whatever happens to hold focus.
      triggerRef.current = opener ?? (document.activeElement as HTMLElement | null);
      dlg.showModal(); // browser: focus trap, inert backdrop, Esc fires cancel
      setSwitchedBook(null);
      setChapterBook(null);
      seedFields(book, book === null ? article : null);
      focusInitial(dlg);
    } else if (!open && dlg.open) {
      dlg.close();
      setCoverPicture(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- open transition only; `article`/`book` are read solely for the fresh-open reset
  }, [open]);

  // Issue #221 — the in-place switch from a chapter to its book: the form
  // re-seeds from the book and focus lands on the same initial control a
  // fresh open would (the switch button itself is gone). The dialog stays
  // open, so focus still returns to the original opener on close.
  function openChapterBook() {
    if (chapterBook === null || saving) return;
    setSwitchedBook(chapterBook);
    seedFields(chapterBook, null);
  }
  useEffect(() => {
    const dlg = ref.current;
    if (switchedBook === null || !dlg?.open) return;
    focusInitial(dlg);
  }, [switchedBook]);

  // Register the `close` + `cancel` listeners (with cleanup) — the
  // RemoveConfirm focus-restore clone + the AddDialog D16-10 in-flight gate.
  useEffect(() => {
    const dlg = ref.current;
    if (!dlg) return;
    const handleClose = () => {
      // Pitfall 1: restore focus to the captured trigger (the row's edit
      // button).
      triggerRef.current?.focus();
    };
    const handleDialogCancel = (e: Event) => {
      // Esc on an open <dialog> fires `cancel` then `close`. ALWAYS
      // preventDefault so the browser never closes the dialog itself —
      // the React open-prop mirror owns every close path (the 09-06
      // wedge lesson).
      e.preventDefault();
      // D16-10 discipline: no dismissal while the put is in flight. The
      // live submittingRef mirror (not a stale closure) decides — stay
      // open, no state churn, no "did it save?" ambiguity.
      if (submittingRef.current) return;
      onCancel();
    };
    // A click whose target IS the dialog element itself is the dimmed
    // ::backdrop (padding: 0 + the .edit-metadata-inner wrapper mean the
    // dialog border box == the visible card, so clicks on visible content
    // always target descendants). Route it through the SAME onCancel path
    // as the Cancel button / Esc (the open-prop mirror owns every close —
    // never dlg.close() here). The D16-10 in-flight gate extends to the
    // scrim: the live submittingRef mirror decides, so an in-flight save
    // ignores the click. No preventDefault — that is the cancel event's
    // Esc-specific browser guard.
    const handleScrimClick = (e: MouseEvent) => {
      if (e.target !== dlg) return;
      if (submittingRef.current) return;
      onCancel();
    };
    dlg.addEventListener("close", handleClose);
    dlg.addEventListener("cancel", handleDialogCancel);
    dlg.addEventListener("click", handleScrimClick);
    return () => {
      dlg.removeEventListener("close", handleClose);
      dlg.removeEventListener("cancel", handleDialogCancel);
      dlg.removeEventListener("click", handleScrimClick);
    };
  }, [onCancel]);

  // ── PITFALL 8 LOAD-BEARING HANDLER ──────────────────────────────────────
  // The ONLY override write site for reader-owned overrides: ONE put — the
  // Dexie articles-table put for an article or chapter, the books-table put
  // for a book (issue #221). It fires
  // ONLY from the prevented-submit form's Save path — never in a catch
  // block or effect. The row is a spread of the captured record plus
  // conditionally-spread override keys present ONLY when the trimmed input
  // is non-empty: a whole-row put replaces the stored row, so omitting a
  // key deletes it (META-03 — never assign an empty-string value to an
  // override key; min(1) would drop the entire row on the next safeParse
  // read). Provenance, id, revision, and blocks are carried untouched by
  // the spread (META-01); a book's ingested title, authors and
  // publishedDate likewise.
  async function handleSave() {
    if ((!articleTarget && !bookTarget) || saving) return;
    const trimmedTitle = titleValue.trim();
    const trimmedAuthor = authorValue.trim();
    const trimmedSourceUrl = sourceUrlValue.trim();
    if (titleBlocked) return; // the disabled rule, defensively
    if (sourceUrlInvalid) return; // invalid-URL block, defensively — never a silent drop
    setSaving(true);
    setSaveError(false); // issue #98 — a retry clears the prior failure line
    setCoverError(false);
    let saved: CanonicalArticle | undefined;
    try {
      const publishedIso = dateInputToIso(publishedValue);
      // The tags ride the same put: trimmed, deduped, and routed to the
      // library's stored casing (the setArticleTags discipline).
      const tags = await routeToStoredCasing(tagsValue);
      if (bookTarget !== null) {
        // The same Rule 1 destructure as the article's below. A value equal
        // to the ingested one is no override: the author line starts filled
        // with the joined ingested authors, so saving it unchanged (or
        // typing the ingested title back) stores nothing of the reader's.
        const {
          readerTitle: _previousTitle,
          readerAuthor: _previousAuthor,
          readerPublishedAt: _previousPublishedAt,
          readerCoverAssetId: previousCover,
          ...base
        } = bookTarget;
        // The cover draft: a chosen picture is drawn into a stored cover
        // now (outside any transaction); "Use the book's own cover" drops
        // the reader's; otherwise the reader's cover stays as it is.
        let coverRow: AssetRecordRow | undefined;
        if (coverPicture !== null) {
          const drawn = await renderCoverCrop(coverPicture, coverCrop);
          if (drawn === null) {
            setSaving(false);
            setCoverError(true);
            return;
          }
          coverRow = {
            articleId: bookTarget.id,
            assetId: drawn.assetId,
            contentType: drawn.contentType,
            byteLength: drawn.byteLength,
            data: new Blob([new Uint8Array(drawn.bytes)], { type: drawn.contentType }),
            createdAt: new Date().toISOString(),
          };
        }
        const nextCover =
          coverRow !== undefined ? coverRow.assetId : useOriginalCover ? undefined : previousCover;
        const ingestedAuthor = joinBookAuthors(bookTarget.authors) ?? "";
        const row: Book = {
          ...base,
          tags,
          ...(trimmedTitle && trimmedTitle !== bookTarget.title
            ? { readerTitle: trimmedTitle }
            : {}),
          ...(trimmedAuthor && trimmedAuthor !== ingestedAuthor
            ? { readerAuthor: trimmedAuthor }
            : {}),
          ...(publishedIso ? { readerPublishedAt: publishedIso } : {}),
          ...(nextCover !== undefined ? { readerCoverAssetId: nextCover } : {}),
        };
        if (coverRow === undefined && nextCover === previousCover) {
          await db.books.put(row);
        } else {
          // The cover changed: the new picture, the book row and the
          // removal of the reader's earlier picture land together. The
          // book's own cover row is never deleted here.
          const superseded =
            previousCover !== undefined &&
            previousCover !== nextCover &&
            previousCover !== bookTarget.coverAssetId
              ? previousCover
              : undefined;
          await db.transaction("rw", db.books, db.assets, async () => {
            if (coverRow !== undefined) await db.assets.put(coverRow);
            await db.books.put(row);
            if (superseded !== undefined) await db.assets.delete([bookTarget.id, superseded]);
          });
        }
      } else if (articleTarget !== null) {
        // Rule 1 fix: the captured article may ALREADY carry override keys
        // (this dialog reopens on overridden rows) — destructure them OUT of
        // the base spread first, or `...article` would re-carry them and the
        // conditional spreads below could never omit a cleared field. Only
        // the freshly-trimmed values re-enter the row.
        const {
          readerTitle: _previousTitle,
          readerAuthor: _previousAuthor,
          readerPublishedAt: _previousPublishedAt,
          readerSourceUrl: _previousSourceUrl,
          ...base
        } = articleTarget;
        const row: CanonicalArticle = displayLocked
          ? { ...articleTarget, tags }
          : {
              ...base,
              tags,
              ...(trimmedTitle ? { readerTitle: trimmedTitle } : {}),
              ...(trimmedAuthor ? { readerAuthor: trimmedAuthor } : {}),
              ...(publishedIso ? { readerPublishedAt: publishedIso } : {}),
              ...(trimmedSourceUrl.length > 0 && isValidHttpUrl(trimmedSourceUrl)
                ? { readerSourceUrl: trimmedSourceUrl }
                : {}),
            };
        await db.articles.put(row);
        saved = row;
      }
    } catch {
      // Issue #98 — honest failure: the dialog stays OPEN with the calm
      // error line; onSaved (close + snapshot invalidation) never fires,
      // so nothing downstream claims a save that did not land. The reader
      // can retry (fields + values untouched) or Cancel.
      setSaving(false);
      setSaveError(true);
      return;
    }
    setSaving(false);
    // Every mounted library surface (rows, tag strips) re-derives — the
    // tag-write broadcast discipline (issue #182).
    try {
      invalidateLibrarySnapshot();
    } catch {
      // a throwing subscriber is not a failed save
    }
    onSaved(saved);
  }

  function handleFormSubmit(e: FormEvent<HTMLFormElement>) {
    // ONE prevented-submit form — never a method-dialog form (the 02-01
    // Chromium focus-trap lesson).
    e.preventDefault();
    if (saving || saveBlocked) return;
    void handleSave();
  }

  function handleTitleChange(value: string) {
    setTitleValue(value);
    setTitleReset(false); // any title input change un-flags Reset
  }

  // What the fields show. A chapter's read-only fields show its book's
  // EFFECTIVE values once the book has been read (issue #221); everything
  // else shows the editable draft.
  const lockedBook = displayLocked ? chapterBook : null;
  const shownTitle = lockedBook !== null ? effectiveBookTitle(lockedBook) : titleValue;
  const shownAuthor = lockedBook !== null ? (effectiveBookAuthor(lockedBook) ?? "") : authorValue;
  const shownPublished =
    lockedBook !== null
      ? lockedBook.readerPublishedAt !== undefined
        ? isoToDateInput(lockedBook.readerPublishedAt)
        : bookDateToDateInput(lockedBook.publishedDate)
      : publishedValue;
  // The ingested values, visible ONLY as placeholders/hints (D17-03).
  const titlePlaceholder = bookTarget?.title ?? articleTarget?.provenance.title ?? "";
  const ingestedBookAuthor = bookTarget !== null ? joinBookAuthors(bookTarget.authors) : undefined;
  const authorPlaceholder =
    (bookTarget !== null ? ingestedBookAuthor : articleTarget?.provenance.author) ?? "No author";
  const dateBook = bookTarget ?? lockedBook;
  const dateHint =
    dateBook !== null
      ? dateBook.publishedDate !== undefined
        ? formatBookDate(dateBook.publishedDate)
        : undefined
      : articleTarget?.provenance.publishedAt !== undefined
        ? formatCanonicalDate(articleTarget.provenance.publishedAt)
        : undefined;
  const tagRecord = bookTarget ?? articleTarget;
  // Reset shows only on a value that differs from the one the reading came
  // with, and on an emptied title, where it says what an empty title means.
  const editable = !displayLocked;
  const titleChanged = editable && (titleValue.trim() !== "" || titleBlocked);
  const authorChanged = editable && authorValue !== (ingestedBookAuthor ?? "");
  const publishedChanged = editable && publishedValue !== "";
  const sourceUrlChanged = editable && sourceUrlValue !== "";

  const articleSource = articleTarget?.ingestionMeta?.source;
  const canRepairPdf = articleSource === "pdf" && !displayLocked;
  const canReprocess =
    (articleSource === "url" && Boolean(articleTarget?.provenance.sourceUrl)) ||
    isUploadSource(articleSource);
  const canPrintArticle = articleTarget !== null && offersPrintedPages(articleTarget);
  const canPrintBook = bookTarget?.source === "pdf-upload";
  const hasSourceTools = canRepairPdf || canReprocess || canPrintArticle || canPrintBook;

  return (
    <dialog ref={ref} className="edit-metadata" aria-labelledby="edit-metadata-heading">
      <div className="edit-metadata-inner">
        <h2 id="edit-metadata-heading">Reading details</h2>
        {!showForm && (
          <>
            <p className="edit-metadata-hint">
              This article comes with Keepbook, so its tags and details can't be changed.
            </p>
            <div className="dialog-actions edit-metadata-actions">
              <button
                type="button"
                className="btn btn-quiet edit-metadata-cancel"
                onClick={onCancel}
                data-initial-focus
              >
                Close
              </button>
            </div>
          </>
        )}
        {showForm && (
          <form
            id="reading-details-form"
            onSubmit={handleFormSubmit}
            className="edit-metadata-form"
          >
            {/* Tags first — the detail readers change most. A draft:
              commits land in dialog state; Save writes them with the rest. */}
            {open && tagRecord && (
              <div className="edit-metadata-field reading-details-tags">
                <TagEntry
                  key={`${tagRecord.id}-${session}`}
                  recordId={tagRecord.id}
                  tags={tagRecord.tags ?? []}
                  saveTags={async (next) => setTagsValue(next)}
                  inputId="reading-details-tags-input"
                  dismissSuggestionsOnEscape
                  clearDraftOnEscape
                />
              </div>
            )}
            {bookTarget !== null && (
              <p className="edit-metadata-hint">
                This is a book: its title, author, and date name it everywhere it appears.
              </p>
            )}
            {displayLocked && (
              <>
                <p className="edit-metadata-hint">
                  This is a chapter: its title, author, date, and source belong to the book.
                </p>
                {/* Issue #221 — the way to the book's own Reading details:
                  the dialog switches to the book in place (the chapter's
                  unsaved tag draft is let go, as Cancel would). */}
                {chapterBook !== null && (
                  <button
                    type="button"
                    className="btn btn-quiet edit-metadata-open-book"
                    disabled={saving}
                    onClick={openChapterBook}
                  >
                    Open the book's Reading details
                  </button>
                )}
              </>
            )}
            {/* Title field — placeholder carries the CANONICAL title
              (D17-03/D17-08: the canonical value is visible ONLY here,
              display-only, never persisted). */}
            <div className="detail-row">
              <label htmlFor="edit-metadata-title">Title</label>
              <input
                id="edit-metadata-title"
                name="title"
                type="text"
                autoComplete="off"
                placeholder={titlePlaceholder}
                value={shownTitle}
                readOnly={displayLocked}
                disabled={saving}
                onChange={(e) => handleTitleChange(e.target.value)}
              />
              {/* Reset title — the ONE explicit clear affordance (OQ4). Sets
                the field empty AND flags titleReset so Save stays enabled:
                the save then omits readerTitle and the canonical title
                returns. */}
              {titleChanged && (
                <ResetButton
                  what="title"
                  inputId="edit-metadata-title"
                  disabled={saving}
                  onReset={() => {
                    setTitleValue("");
                    setTitleReset(true);
                  }}
                />
              )}
            </div>
            {/* Author field — placeholder carries the canonical author, or
              "No author" when canonical is absent (D17-03/D17-08). An empty
              author field IS the no-override state (D17-04) — Reset author
              just empties the field; no flag needed. A book's author line
              is ONE free-text line that starts filled with the ingested
              authors joined; its Reset puts that joined list back (equal
              to the ingested value, so it saves as no override). */}
            <div className="detail-row">
              <label htmlFor="edit-metadata-author">Author</label>
              <input
                id="edit-metadata-author"
                name="author"
                type="text"
                autoComplete="off"
                placeholder={authorPlaceholder}
                data-none={authorPlaceholder === "No author" || undefined}
                value={shownAuthor}
                readOnly={displayLocked}
                disabled={saving}
                onChange={(e) => setAuthorValue(e.target.value)}
              />
              {authorChanged && (
                <ResetButton
                  what="author"
                  inputId="edit-metadata-author"
                  disabled={saving}
                  onReset={() => setAuthorValue(ingestedBookAuthor ?? "")}
                />
              )}
            </div>
            {/* Published-date field — a native date input converted to
              UTC-noon ISO on save (the canonical publishedAt shape). The
              canonical date shows as quiet hint text (display-only, never
              persisted — the D17-03 placeholder discipline; date inputs
              cannot carry placeholders). A book's ingested date is the raw
              string its file gives ("1999"), shown as it is unless it is a
              full calendar date; the field stays empty until the reader
              picks a date, so saving untouched stores no override. */}
            <div className="detail-row">
              <label htmlFor="edit-metadata-published">Published date</label>
              <div className="detail-date" data-empty={shownPublished === "" || undefined}>
                <input
                  id="edit-metadata-published"
                  name="published"
                  type="date"
                  aria-describedby="edit-metadata-published-hint"
                  value={shownPublished}
                  readOnly={displayLocked}
                  disabled={saving}
                  onChange={(e) => setPublishedValue(e.target.value)}
                />
                {/* An empty date field would read "mm/dd/yyyy": until it takes
                    focus, the date the reading came with shows in its place. */}
                <p id="edit-metadata-published-hint" className="detail-date-hint">
                  {dateHint !== undefined ? (
                    <>
                      <span className="visually-hidden">Publication metadata:</span> {dateHint}
                    </>
                  ) : (
                    "No date"
                  )}
                </p>
              </div>
              {publishedChanged && (
                <ResetButton
                  what="date"
                  inputId="edit-metadata-published"
                  disabled={saving}
                  onReset={() => setPublishedValue("")}
                />
              )}
            </div>
            {/* Source-URL field — corrects the "Originally published at
              {domain}" link. The canonical URL shows as the placeholder
              (D17-03); "No source link" mirrors the author placeholder's
              absent-canonical voice. A book has none: it came from a file. */}
            {bookTarget === null && (
              <div className="detail-row">
                <label htmlFor="edit-metadata-source">Source URL</label>
                <input
                  id="edit-metadata-source"
                  name="sourceUrl"
                  type="url"
                  inputMode="url"
                  autoComplete="off"
                  placeholder={articleTarget?.provenance.sourceUrl ?? "No source link"}
                  data-none={articleTarget?.provenance.sourceUrl === undefined || undefined}
                  value={sourceUrlValue}
                  readOnly={displayLocked}
                  disabled={saving}
                  onChange={(e) => setSourceUrlValue(e.target.value)}
                />
                {sourceUrlChanged && (
                  <ResetButton
                    what="source"
                    inputId="edit-metadata-source"
                    disabled={saving}
                    onReset={() => setSourceUrlValue("")}
                  />
                )}
              </div>
            )}
            {/* A book's cover: choose and crop a picture, or go back to the
              book's own (a draft until Save, like every field above). */}
            {bookTarget !== null && open && (
              <CoverPicker
                key={`${bookTarget.id}-${session}`}
                book={bookTarget}
                picture={coverPicture}
                crop={coverCrop}
                useOriginal={useOriginalCover}
                onPicture={setCoverPicture}
                onCrop={setCoverCrop}
                onUseOriginal={setUseOriginalCover}
                disabled={saving}
              />
            )}
            {/* Calm inline explanations — visible exactly while Save is
              blocked: the blank-and-not-reset title rule (D17-04), or a
              nonempty-but-invalid source URL (honesty — refuse calmly,
              never save a silently-discarded field). */}
            {titleBlocked && (
              <p className="edit-metadata-hint">
                Type a title, or choose Reset to keep the original.
              </p>
            )}
            {sourceUrlInvalid && (
              <p className="edit-metadata-hint">
                Enter a full http(s) link, or choose Reset to keep the original.
              </p>
            )}
            {/* Issue #98 — the honest-failure line. Always-mounted StatusRegion
              (a live region must pre-exist to announce); idle it renders no
              children and paints nothing (the shared dialog rules). */}
            <StatusRegion>
              {saveError && <p>Couldn't save this change. Try again.</p>}
              {coverError && (
                <p>
                  Couldn't make a cover from that picture. Try another picture, or choose Don't use
                  this picture to save the rest.
                </p>
              )}
            </StatusRegion>
          </form>
        )}
        {/* The slower tools, folded away until asked for. Each one starts from
            what the reading was made from, so they show only for a reading
            that still has it. */}
        {open && sourceTools && hasSourceTools && (
          <details className="source-tools">
            <summary>Source and repair</summary>
            {/* Issue #208 — a PDF book's chapter is repaired with its book
                (Reprocess book), never as a whole PDF of its own. */}
            {articleTarget !== null && canRepairPdf && (
              <PdfRepairPanel
                key={articleTarget.id}
                article={articleTarget}
                onSaved={onSaved}
                onBusy={setSaving}
              />
            )}
            {articleTarget !== null && canReprocess && (
              <ReprocessPanel
                key={articleTarget.id}
                article={articleTarget}
                onSaved={onSaved}
                onBusy={setSaving}
              />
            )}
            {/* Issue #234 (ADR 0027) — Printed pages on and off: a standalone
                PDF article, or a PDF book (its chapters follow the book). */}
            {articleTarget !== null && canPrintArticle && (
              <PrintedPagesPanel
                key={`printed-${articleTarget.id}`}
                target={{ article: articleTarget }}
                onSaved={onSaved}
                onBusy={setSaving}
              />
            )}
            {bookTarget !== null && canPrintBook && (
              <PrintedPagesPanel
                key={`printed-${bookTarget.id}`}
                target={{ book: bookTarget }}
                onSaved={() => onSaved()}
                onBusy={setSaving}
              />
            )}
          </details>
        )}
        {showForm && (
          <div className="dialog-actions edit-metadata-actions">
            <BusyButton
              type="submit"
              form="reading-details-form"
              busy={saving}
              className="btn btn-primary edit-metadata-save"
              disabled={saveBlocked}
            >
              Save
            </BusyButton>
            {/* Cancel — carries [data-initial-focus] so the explicit focus
                call lands here on open (NOT on Save — the non-destructive
                default; an accidental Enter cannot commit a write). */}
            <button
              type="button"
              className="btn btn-quiet edit-metadata-cancel"
              onClick={onCancel}
              data-initial-focus
            >
              Cancel
            </button>
          </div>
        )}
      </div>
    </dialog>
  );
}
