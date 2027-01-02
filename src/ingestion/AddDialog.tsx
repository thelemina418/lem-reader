// src/ingestion/AddDialog.tsx
// Plan 16-02 Task 2 — the focused Add-to-library dialog (D16-01): a native
// <dialog> (showModal) STRUCTURAL CLONE of the BookRemoveConfirm lineage
// (open-prop sync + explicit initial focus + close/cancel listeners —
// Pitfall 1/8 discipline) hosting the original three-form control's
// four-state submission spine verbatim behind a controlled 3-way source
// picker (D16-05). Plan 16-03 deleted that control; this dialog mounts in
// its place from the Library header row (D16-03).
//
// Decision map (16-CONTEXT.md):
//   - D16-05: visible 3-way source-first picker (Web address / Paste text /
//     Upload file); ONLY the selected source's input is visible. Native
//     fieldset/radio semantics (the SettingsPanel L370-402 discipline);
//     NOT a tablist.
//   - D16-06: one combined file picker (accept=".md,.html,.pdf,.epub")
//     with the extension dispatch + per-format caps carried verbatim.
//   - D16-07: typed URL/paste text (lifted state) and a picked File
//     (always-mounted hidden input — Pattern 3a) survive source switches
//     within one dialog session.
//   - D16-08: every open resets to Web address with fresh session state —
//     no last-used-source memory.
//   - D16-09: dedupe-refuse is the calm "Already in your library."
//     message ONLY — no save, no "Open it" action, no surprise navigation.
//   - D16-10: no dismissal while a submission is in flight — the `cancel`
//     event (Esc / mobile back) is gated on the live submittingRef mirror
//     and the Cancel + submit controls are disabled.
//   - D16-11: file retry keeps the G2 reset discipline (pick clears at
//     every terminal outcome; retry = re-pick). URL/paste text is NEVER
//     cleared by an error.
//   - D16-12: success closes the dialog in BOTH checkbox states (issue
//     #163 — the saved-result screen of #112/#113 is RETIRED): the
//     remembered "Open after adding" preference decides the landing.
//   - Issue #112/#113 HISTORY — those issues introduced the saved-result
//     screen (stay-open card with Close / Add another / Open article|book)
//     because an unconditional auto-open marked the item read and
//     destroyed Unread. Issue #163 supersedes that compromise: the reader
//     now makes the choice UP FRONT with a remembered "Open after adding"
//     checkbox (the persisted openAfterAdd preference), so the dialog
//     returns to a deterministic outcome per save.
//   - Issue #163 — the success arms:
//     · CHECKED (the default): the saved ARTICLE opens immediately —
//       close-first (onCancel, THEN the hash write — focus restore while
//       the trigger is still mounted), then #/article/<id>. A BOOK opens
//       at its first AVAILABLE chapter (a chapter IS an article — the
//       same #/article/<id> route; the never-opened-chapter rule starts
//       it at the top). A flagged article opens the reader, where the
//       extraction-note disclosures are ALREADY rendered (the ONE copy
//       home — no dialog-side limits card anymore). The reading-location
//       rule is unchanged (a never-opened article/chapter starts at the
//       top). A book with no live chapter (unreachable through the
//       pipeline — epub-empty refuses upstream) falls back to the quiet
//       close — the honest nothing-to-open edge, never a dead hash.
//     · UNCHECKED: the dialog closes back onto the library — onSaved
//       invalidates the snapshot so the new row appears Unread, and the
//       ONE confirmation ("Saved to your library.", books appending the
//       D12-11 skipped-chapter sentence when anything was skipped) rides
//       the onQuietSave callback to the HOST, which surfaces it through
//       the library's status region (a live region inside the closing
//       dialog could not announce — display:none on close).
//     onSaved fires BEFORE either landing (the library re-derives while
//     the dialog is still up — the #112 broadcast discipline, kept).
//   - Issue #163 — the checkbox itself: a native checkbox + wrapped label
//     ("Open after adding") above the actions row, visible in every
//     source arm and the transcript swap (the preference governs every
//     format). Its state is the openAfterAdd READER PREFERENCE — read and
//     written through SettingsContext (debounced Dexie save + localStorage
//     mirror + export bundle travel), so it is remembered across sessions
//     and dialog reopens. It is deliberately NOT session state: the
//     D16-08 fresh-session reset never touches it. Disabled while a
//     submission is in flight (the tags-fieldset gate).
//
// NOTE on class names (the BookRemoveConfirm.tsx L19-23 rule): this dialog
// uses its OWN .add-dialog* hooks — RemoveConfirm, BookRemoveConfirm, and
// AddDialog all three mount in LibraryView, and a shared class would break
// strict-mode `dialog.<class>` locators.
//
// Threat register (16-02-PLAN.md `<threat_model>`):
//   - T-16-04 (dedupe-refuse regression) → has()/hasBook() BEFORE
//     save/saveBook, verbatim from the original three-form control (D7-07).
//   - T-16-05 (size-cap bypass) → extension-aware caps refuse BEFORE any
//     read (PDF_MAX_BYTES / EPUB_MAX_BYTES / 5MB).
//   - T-16-06 (XSS in refusal/echo copy) → all copy renders as React text
//     children; zero innerHTML (lint:no-danger unaffected).
//   - T-16-07 (duplicate submission via mid-flight dismissal) → D16-10
//     blocking above.
//
// Issue #4: the ingest → dedupe-refuse → atomic save POLICY (and the
// pure asset/book attribution logic) moved out of this file into
// ./addToLibrary — the service is the single home of D7-07 (it used to
// appear once per submission arm) and the outcome union it returns is
// what this dialog renders its copy from. This file keeps ONLY form
// chrome, size validation, and the calm refusal copy mapping.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { flushSync } from "react-dom";
import { EPUB_MAX_BYTES, MAX_PASTED_TRANSCRIPT_CHARS, PDF_MAX_BYTES } from "./types";
// Plan 16-02 Task 1 — the refusal-copy map lives in ./ingestCopy; this
// dialog consumes the same export the retired control did (no fork — the
// byte-pinned DOC-06 catalog is load-bearing surface). Issue #163 — the
// D12-11 skip sentence (skippedChaptersCopy) rides the same copy home.
import {
  STORAGE_SAVE_FAILED_COPY,
  addRefusalCopy,
  mapReasonToCopy,
  pdfTooLargeCopy,
  skippedChaptersCopy,
} from "./ingestCopy";
// Issue #4 — the ingest-and-persist policy service; ONE call per
// submission arm.
import { addToLibrary, prepareFile } from "./addToLibrary";
import type {
  AddToLibraryInput,
  AddToLibraryOutcome,
  PreparedFile,
  SavedArticleResult,
  SavedBookResult,
} from "./addToLibrary";
// Issue #208 — "Add as: Article | Book" for a PDF, and Contents review: the
// one step between reading a PDF or EPUB and saving it.
import { ContentsReview } from "./contents/ContentsReview";
import {
  NO_EDITS,
  ReviewSaveError,
  buildReviewSave,
  headingsUncertain,
  type ReviewDocument,
  type ReviewEdits,
} from "./contents/contentsReviewModel";
import { defaultChapterLevel, suggestsBook } from "./contents/chapterLevels";
import { opensReview, reviewContentsChoice } from "./contents/reviewContentsChoice";
import { peekPdfOutline } from "./pdfClient";
// Issue #15 — the collection-destination mode submits through the ONE
// import-into-collection composition (library save, then a whole-reading
// entry) and renders its outcome union beside addToLibrary's.
// The service itself loads on the first collection submission only (it
// carries the collections store; the library-only dialog never needs it).
import type {
  CollectionImportDestination,
  CollectionImportOutcome,
} from "../routes/collections/importIntoCollection";
import { collectionImportAnnouncement } from "../routes/collections/collectionImportCopy";
// Issue #75 (decision #71) — the ONE shared tag picker + its suggestion
// currency. The optional "Tags (optional)" fieldset captures tags at
// import; they ride the saved record through the service (never a
// second write).
import { TagPicker } from "../ui/TagPicker";
import type { TagStat } from "./library/tagsStore";
// Issue #163 — the remembered "Open after adding" checkbox reads and
// writes the openAfterAdd READER PREFERENCE through the app-root
// SettingsContext (the dialog mounts inside SettingsProvider in App).
import { useSettings } from "../settings/SettingsContext";
// Issue #98 (decision #96) — the ONE polite status-region primitive (this
// dialog's submission spine announces through it) + the shared BusyButton
// register (spinner arc + aria-busy + disabled) for the in-flight submit.
import { StatusRegion } from "../ui/StatusRegion";
import { BusyButton } from "../ui/BusyButton";
// The paste-transcript fallback dispatches on the same extractor the
// server runs (request-free) — the fallback offer appears ONLY for a URL
// that is actually a YouTube video.
import { extractYouTubeVideoId } from "./youtube";

type IngestStatus = "idle" | "submitting" | "success" | "error";

/** Issue #208 — what kind of file is picked: a PDF offers "Add as", a PDF
 * or EPUB offers Contents review. */
type PickedKind = "pdf" | "epub" | "other";

/** The Contents review in progress: the file as read, the reader's edits,
 * and why the review opened by itself (null when the reader asked). */
type ReviewState = {
  prepared: PreparedFile;
  edits: ReviewEdits;
  reason: string | null;
};

/** Why a review opened without being asked: the PDF's headings are
 * uncertain (ADR 0016). */
function reviewReason(doc: ReviewDocument): string {
  if (
    doc.kind === "pdf" &&
    (doc.article.ingestionMeta?.readingOrderUncertainPages ?? []).length > 0
  )
    return "Keepbook isn't sure of the reading order on some pages of this PDF, so check its headings before adding.";
  return "This PDF has no outline, so its headings were found from the text. Check them before adding.";
}

/** Issue #234 (ADR 0027) — the sentence under "Open in" when Printed pages
 * are chosen: the storage consequence of the choice, said before saving. */
export const PRINTED_PAGES_ADD_HINT =
  "Keepbook keeps this PDF to show its pages. The text is always there too.";

/** The sentence under "Add as" once the PDF's outline has been read. */
function outlineHintFor(entries: readonly { title: string; depth: number }[]): string | null {
  if (entries.length === 0)
    return "This PDF has no outline. As a book, its chapters would come from its headings.";
  if (!suggestsBook(entries)) return null;
  const level = defaultChapterLevel(entries);
  const count = entries.filter((e) => e.depth === level - 1).length;
  return `Its outline lists ${count} chapters, so Book is suggested. You can still add it as one article.`;
}
/** The selected intake source (D16-05). Reset to "url" on every open. */
export type AddDialogSource = "url" | "paste" | "file";

/**
 * AddDialog props — Plan 16-03 wires exactly this contract from
 * LibraryView: `open` mirrors the header-row Add button's state,
 * `onCancel` closes (Cancel button / Esc / scrim — every close path
 * routes through the open-prop mirror, the 09-06 wedge lesson), and
 * `onSaved` fires after ANY successful save (article or book) so the
 * host invalidates the library snapshot (issue #163: BOTH success arms
 * call it immediately before the dialog closes on its landing).
 */
export type AddDialogProps = {
  /** When true, the dialog is open via showModal (focus-trapped). */
  open: boolean;
  /** Invoked by the Cancel/Close button, the cancel event (Esc), the
   *  checked-success close (D16-12 close-first), and the unchecked
   *  success close — every close path routes through the open-prop
   *  mirror. */
  onCancel: () => void;
  /** Invoked after ANY successful save — the host invalidates the
   *  library snapshot so every mounted surface re-derives (the new
   *  article appears in Unread behind the dialog's landing). */
  onSaved: () => void;
  /**
   * Issue #163 — the unchecked-success confirmation. The dialog hands
   * the full announcement copy ("Saved to your library." — books append
   * the D12-11 skipped-chapter sentence when anything was skipped) to
   * the host, which surfaces it through the LIBRARY's status region: a
   * live region inside the closing dialog could not announce (the
   * closed <dialog> is display:none). The host also routes the landing
   * to the library destination when the save was launched elsewhere.
   */
  onQuietSave: (notice: string) => void;
  /**
   * Issue #75 (decision #71) — the picker-suggestion stats (the ONE
   * deriveTagStats fold, snapshot-fed from LibraryView). The dialog holds
   * no snapshot of its own; the host passes the same read model the
   * library rows render from, so suggestion order cannot drift.
   */
  tagStats: TagStat[];
  /**
   * Issue #15 — "Import into collection": the SAME dialog (the ordinary
   * import flow — never stacked inside Add readings) aimed at one
   * collection. A landed import closes the dialog and hands the outcome to
   * the collection page. The reader stays on the collection, so the "Open
   * after adding" choice is absent.
   */
  destination?: CollectionImportDestination | null;
  /**
   * Issue #160 — a Web Share Target landing: the shared link fills the
   * URL field on open and focus starts on Add, so one confirmation adds
   * it through the ordinary URL arm. Null for every ordinary open.
   */
  sharedUrl?: string | null;
  /**
   * "Review details after adding" — when the remembered checkbox is on, a
   * successful save closes this dialog and hands the host the new reading
   * — an article, or a book (issue #221) — so it opens Reading details on
   * it. The host then finishes the landing the dialog would have made:
   * `openAfter` opens `articleId` (the article, or the book's first
   * available chapter), otherwise `notice` is the quiet confirmation (null
   * in collection mode — the collection page has already announced).
   */
  onReviewDetails?: (request: ReviewDetailsRequest) => void;
};

/** What the host needs to open Reading details after a save, then land. */
export type ReviewDetailsRequest = {
  /** The reading whose Reading details open. */
  target: { kind: "article"; articleId: string } | { kind: "book"; bookId: string };
  /** What `openAfter` opens: the article, or the book's first available
   *  chapter (undefined when a book has none — the quiet landing then). */
  articleId: string | undefined;
  openAfter: boolean;
  notice: string | null;
};

/**
 * The per-source submit label (D16-05) — the byte-stable anchors the e2e
 * suite drives. The shared bottom submit reads this map (issue #84) so
 * the label flip is one lookup, not a per-source ternary cascade.
 */
const SOURCE_SUBMIT_LABEL: Record<AddDialogSource, string> = {
  url: "Add",
  paste: "Add pasted article",
  file: "Add file",
};

export function AddDialog({
  open,
  onCancel,
  onSaved,
  onQuietSave,
  tagStats,
  destination = null,
  sharedUrl = null,
  onReviewDetails,
}: AddDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  // Capture the previously-focused element (the Add button) on open so
  // the close handler can restore focus (Pitfall 1 — same discipline as
  // BookRemoveConfirm / SettingsPanel).
  const triggerRef = useRef<HTMLElement | null>(null);
  // Issue #160 — set when a share landing opens the dialog; cleared once
  // focus has moved to Add.
  const shareFocusPendingRef = useRef(false);
  // Issue #163 — the remembered "Open after adding" preference. Read from
  // the app-root settings (hydrated from the localStorage mirror on first
  // paint and Dexie on mount — so the checkbox carries its last state even
  // before the async hydration lands); toggled through SettingsContext.
  // update, which schedules the debounced Dexie save + mirror write (the
  // librarySort control's exact persistence path). NOT session state —
  // the D16-08 fresh-session reset never touches it.
  const { settings, update } = useSettings();
  const openAfterAdd = settings.openAfterAdd;
  const reviewDetailsAfterAdd = settings.reviewDetailsAfterAdd ?? false;

  // ── Session state (D16-07/D16-08) ──────────────────────────────────────
  // Lifted out of the per-source inputs so typed values survive source
  // switches (the inputs unmount freely; the state does not).
  const [source, setSource] = useState<AddDialogSource>("url");
  const [urlValue, setUrlValue] = useState("");
  const [htmlValue, setHtmlValue] = useState("");
  const [status, setStatus] = useState<IngestStatus>("idle");
  const [message, setMessage] = useState<string | null>(null);
  // hasFile mirrors the file-input selection in React state so the submit
  // button's disabled flag re-evaluates after the OS file picker resolves
  // (refs are not reactive — the 08-04 discipline).
  const [hasFile, setHasFile] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // The paste-transcript fallback (the youtube-bot-check companion). When
  // the URL arm is refused with the bot-check reason for an actual YouTube
  // URL, the refused URL lands here and the dialog offers the manual
  // path: paste the transcript from YouTube's own transcript panel. The
  // URL is provenance only — it is never re-fetched.
  const [botCheckUrl, setBotCheckUrl] = useState<string | null>(null);
  const [transcriptValue, setTranscriptValue] = useState("");
  // The transcript fallback's metadata fields (the "no silent Transcript"
  // fix): the reader names the paste at ingest time — the title is REQUIRED,
  // and the video URL rides provenance only (prefilled from the refused
  // URL, editable, clearable). Like transcriptValue, both survive source
  // switches within one dialog session (D16-07).
  const [transcriptTitleValue, setTranscriptTitleValue] = useState("");
  const [transcriptUrlValue, setTranscriptUrlValue] = useState("");
  // Issue #75 (decision #71) — the optional import-time tags. Session
  // state like every lifted field (D16-07 — survives source switches);
  // reset on every open with the rest (D16-08). Applied to the SAVED
  // record by the service — never a second write after the fact.
  const [tagsValue, setTagsValue] = useState<string[]>([]);
  // Issue #208 — the picked file's kind, "Add as" for a PDF (Article unless
  // the outline suggests a book and the reader hasn't chosen), and the
  // Contents review in progress.
  const [pickedKind, setPickedKind] = useState<PickedKind | null>(null);
  const [addAs, setAddAs] = useState<"article" | "book">("article");
  const addAsChosenRef = useRef(false);
  // Issue #234 (ADR 0027) — "Open in" for a PDF: the text (the default) or
  // its Printed pages. Never chosen for the reader; reset with every pick.
  const [openIn, setOpenIn] = useState<"text" | "printed-pages">("text");
  const [outlineHint, setOutlineHint] = useState<string | null>(null);
  const peekTokenRef = useRef(0);
  const [review, setReview] = useState<ReviewState | null>(null);
  const reviewMode = review !== null;
  const reviewHeadingRef = useRef<HTMLHeadingElement>(null);
  // Opening the review moves focus to its heading (after the commit that
  // mounts it — the control that started the read is gone by then).
  useEffect(() => {
    if (reviewMode) reviewHeadingRef.current?.focus();
  }, [reviewMode]);

  // Issue #84 (decision #70) — the transcript fallback is an IN-PLACE
  // SWAP of the content slot: while a bot-check offer is live the source
  // picker + source forms hide and the transcript flow renders instead
  // (one content slot, never two visible forms; the stacked second action
  // row retired). The always-mounted file input survives the swap —
  // `hidden` on the ancestor keeps it MOUNTED (Pattern 3a discipline).
  const transcriptMode = botCheckUrl !== null;
  // Focus rails for the swap (the Pitfall-1 discipline): the refusal
  // moves focus to the transcript title (the field the reader must fill
  // next — the swap is not silent for keyboard readers); "Back to web
  // address" returns focus to the URL field (the typed URL is preserved,
  // D16-11 — the reader continues where they left off). The bot-check
  // offer only fires from the URL arm, so the field is guaranteed mounted
  // on the way back (source === "url" throughout the swap).
  const urlInputRef = useRef<HTMLInputElement>(null);
  const transcriptTitleRef = useRef<HTMLInputElement>(null);
  const prevBotCheckRef = useRef<string | null>(null);
  useEffect(() => {
    if (botCheckUrl !== null && prevBotCheckRef.current === null) {
      transcriptTitleRef.current?.focus();
    }
    prevBotCheckRef.current = botCheckUrl;
  }, [botCheckUrl]);

  /**
   * handleBackToWebAddress — the "Back to web address" quiet control
   * (issue #84, decision #70): retires the transcript offer (the same
   * setBotCheckUrl(null) action the retired "No thanks" button ran) and
   * returns focus to the URL field. rAF lands after React's commit, so
   * the input is visible again when focused (a pre-commit focus on the
   * still-hidden input would silently fail).
   */
  function handleBackToWebAddress() {
    setBotCheckUrl(null);
    requestAnimationFrame(() => urlInputRef.current?.focus());
  }

  const submitting = status === "submitting";
  // Issue #208 — "Review contents" is offered beside Add for a picked PDF
  // or EPUB.
  const offersReview =
    !transcriptMode &&
    !reviewMode &&
    source === "file" &&
    (pickedKind === "pdf" || pickedKind === "epub");
  // Per-source enabled gate of the shared bottom submit — the SAME rule
  // each source's own form enforces, as one map lookup (issue #84 review:
  // the per-source ternary cascade collapses here).
  const sourceSubmitReady: Record<AddDialogSource, boolean> = {
    url: urlValue.length > 0,
    paste: htmlValue.length > 0,
    file: hasFile,
  };
  // Live mirror rewritten EVERY render (Pitfall 3 — the LibraryView L236
  // liveContextRef discipline): the long-lived `cancel` listener below
  // must read the CURRENT submitting state, not a stale closure capture.
  // Mirrors the BookRemoveConfirm L98-104 + LibraryView L236 discipline.
  const submittingRef = useRef(false);
  submittingRef.current = submitting;

  /**
   * resetFilePick — the single reset seam for the upload picker (Plan
   * 13-08, gap G2; carried verbatim from the original control's L148-151). Clears
   * the input's value so re-picking the SAME file re-fires onChange (a
   * stale value would make same-file retry a silent no-op) and drops the
   * hasFile mirror so Add file returns to disabled. Every terminal
   * outcome of handleFileSubmit, the Remove file control, and the open
   * reset below route through this ONE helper — no scattered clears.
   * (useCallback + empty deps: only stable setters + the input ref — a
   * stable identity so the open-effect can depend on resetSession.)
   */
  const resetFilePick = useCallback(() => {
    if (fileInputRef.current !== null) fileInputRef.current.value = "";
    setHasFile(false);
    setPickedKind(null);
    setAddAs("article");
    addAsChosenRef.current = false;
    setOpenIn("text");
    setOutlineHint(null);
    peekTokenRef.current += 1;
    setReview(null);
  }, []);

  // Issue #281 — the outline sentence arrives on its own time and moves the
  // buttons below it. Landing between a press and its release, it slid Add
  // file out from under the pointer and the browser dropped the click. While
  // the pointer is down the change waits for the release (and its click).
  // It commits synchronously: a scheduled commit would leave a gap in which
  // a new press could start and still be moved.
  const pointerDownRef = useRef(false);
  const afterReleaseRef = useRef<(() => void)[]>([]);
  useEffect(() => {
    const onDown = () => {
      pointerDownRef.current = true;
    };
    const onRelease = () => {
      pointerDownRef.current = false;
      // The click is dispatched after pointerup: run in a later task.
      window.setTimeout(() => {
        if (pointerDownRef.current) return; // pressed again: the next release
        for (const change of afterReleaseRef.current.splice(0)) flushSync(change);
      }, 0);
    };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("pointerup", onRelease, true);
    window.addEventListener("pointercancel", onRelease, true);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("pointerup", onRelease, true);
      window.removeEventListener("pointercancel", onRelease, true);
    };
  }, []);
  function afterPress(change: () => void) {
    if (pointerDownRef.current) afterReleaseRef.current.push(change);
    else flushSync(change);
  }

  /**
   * Issue #208 — a newly picked file. A PDF's outline is read here, in the
   * browser, to suggest Book when it lists several chapters (a suggestion:
   * nothing is uploaded until Add). A later pick or reset makes an answer
   * still on its way stale.
   */
  function handleFilePicked(file: File | undefined) {
    setHasFile(file !== undefined);
    const kind: PickedKind | null =
      file === undefined
        ? null
        : /\.pdf$/i.test(file.name)
          ? "pdf"
          : /\.epub$/i.test(file.name)
            ? "epub"
            : "other";
    setPickedKind(kind);
    setAddAs("article");
    addAsChosenRef.current = false;
    setOpenIn("text");
    setOutlineHint(null);
    const token = (peekTokenRef.current += 1);
    if (file === undefined || kind !== "pdf" || file.size > PDF_MAX_BYTES) return;
    void file
      .arrayBuffer()
      .then((buffer) => peekPdfOutline(new Uint8Array(buffer)))
      .then((entries) => {
        if (entries === null) return;
        afterPress(() => {
          if (token !== peekTokenRef.current) return;
          setOutlineHint(outlineHintFor(entries));
          if (suggestsBook(entries) && !addAsChosenRef.current) setAddAs("book");
        });
      })
      .catch(() => undefined);
  }

  /**
   * resetSession — the ONE fresh-session reset (D16-08): exactly the
   * state the every-open reset used to inline (Web address, no stale
   * text, no stale pick, no stale swap, no tags). Invoked on every open.
   * The remembered openAfterAdd preference is deliberately NOT reset
   * (issue #163 — it is a preference, not session state). (Stable
   * identity — stable setters only — for the open-effect's dependency
   * array.)
   */
  const resetSession = useCallback(() => {
    setSource("url");
    setUrlValue("");
    setHtmlValue("");
    setStatus("idle");
    setMessage(null);
    setBotCheckUrl(null);
    setTranscriptValue("");
    setTranscriptTitleValue("");
    setTranscriptUrlValue("");
    setTagsValue([]);
    resetFilePick();
  }, [resetFilePick]);

  // ── Dialog shell — BookRemoveConfirm clone (L63-86 + the 02-01 lesson) ──
  // Sync the `open` prop with the underlying <dialog> state (idempotent
  // guards). On EVERY false→true transition the session state RESETS
  // (D16-08 — the dialog always opens on Web address, fresh: no
  // last-used-source memory, no stale typed text, no stale pick).
  //
  // A LAYOUT effect, not a passive one: the reset's state updates must
  // commit before the shown dialog can take input. From a passive effect
  // they queue at default priority, so a fast click on "Paste text" (a
  // discrete, higher-priority update) could apply first and then be
  // overwritten by the late reset — the hosted-CI flake on PR #192 where
  // the dialog snapped back to Web address mid-fill.
  useLayoutEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open && !dlg.open) {
      // Pitfall 1: capture the focused element (the Add button) BEFORE
      // showModal moves focus into the dialog.
      triggerRef.current = document.activeElement as HTMLElement | null;
      dlg.showModal(); // browser: focus trap, inert backdrop, Esc fires cancel
      // D16-08: fresh session state on every open (the remembered
      // openAfterAdd preference is untouched — issue #163).
      resetSession();
      if (sharedUrl !== null) setUrlValue(sharedUrl);
      // Cross-engine focus management (Pitfall 1 + WebKit quirk — the
      // 02-01 lesson): Chromium auto-focuses the first focusable control
      // on showModal, WebKit leaves focus on <body>. Explicitly focus
      // [data-initial-focus] — the Web address radio (the first choice of
      // the first decision the reader makes; nothing destructive).
      const initial =
        dlg.querySelector<HTMLElement>("[data-initial-focus]") ??
        dlg.querySelector<HTMLElement>(
          "button, [href], input, select, textarea, [tabindex]:not([tabindex='-1'])",
        ) ??
        dlg;
      initial.focus();
      // Issue #160 — a share landing moves on to Add (see the effect below).
      shareFocusPendingRef.current = sharedUrl !== null;
    } else if (!open && dlg.open) {
      dlg.close();
    }
  }, [open, resetSession, sharedUrl]);

  // Issue #160 — on a share landing the link is already filled in, so
  // confirming it is the reader's next step: focus moves to Add once the
  // filled URL has committed and enabled it (a disabled button cannot take
  // focus). No dependency list: it must run on the render after the open
  // effect's state updates, whatever they changed.
  useEffect(() => {
    if (!shareFocusPendingRef.current) return;
    const submit = dialogRef.current?.querySelector<HTMLButtonElement>(".add-dialog-submit");
    if (!submit || submit.disabled) return;
    shareFocusPendingRef.current = false;
    submit.focus();
  });

  // Register the `close` + `cancel` listeners (with cleanup) — the
  // BookRemoveConfirm L92-111 clone with the D16-10 in-flight gate.
  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    const handleClose = () => {
      // Pitfall 1 / A11Y-02: restore focus to the captured trigger — unless
      // the host already moved focus somewhere deliberate outside the
      // dialog (issue #15: the collection page focuses the newly imported
      // entry). Focus left on <body> or inside the closed dialog is lost
      // focus, and the trigger takes it back as before.
      const active = document.activeElement;
      if (active === null || active === document.body || dlg.contains(active)) {
        triggerRef.current?.focus();
      }
    };
    const handleDialogCancel = (e: Event) => {
      // Esc on an open <dialog> fires `cancel` then `close`. ALWAYS
      // preventDefault so the browser never closes the dialog itself —
      // the React open-prop mirror owns every close path (the 09-06
      // wedge lesson: a stale open=true would wedge the dialog shut).
      e.preventDefault();
      // D16-10: no dismissal while a submission is in flight. The live
      // submittingRef mirror (not a stale closure) decides — stay open,
      // no state churn, no zombie request, no "did it save?" ambiguity.
      if (submittingRef.current) return;
      onCancel();
    };
    // A click whose target IS the dialog element itself is the dimmed
    // ::backdrop (padding: 0 + the .add-dialog-inner wrapper mean the
    // dialog border box == the visible card, so clicks on visible content
    // always target descendants). Route it through the SAME onCancel path
    // as the Cancel button / Esc (the open-prop mirror owns every close —
    // never dlg.close() here). D16-10 extends to the scrim: the live
    // submittingRef mirror decides, so an in-flight submission ignores
    // the click. No preventDefault — that is the cancel event's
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

  /**
   * quietNoticeFor — the unchecked-success announcement copy (issue #163):
   * "Saved to your library." — a book appends the D12-11 skipped-chapter
   * sentence when anything was skipped (the ONE copy home —
   * skippedChaptersCopy, the byte-stable BookRow sentences), so the
   * confirmation is honest without a separate disclosure card.
   */
  function quietNoticeFor(outcome: SavedArticleResult | SavedBookResult): string {
    const sentences = ["Saved to your library."];
    if (outcome.outcome === "saved-book") {
      if (outcome.skippedChapterCount > 0) {
        sentences.push(skippedChaptersCopy(outcome.skippedChapterCount));
      }
    }
    return sentences.join(" ");
  }

  /**
   * applyOutcome — render ONE service outcome (issue #4). Every refusal
   * routes to a calm DOC-06 phrase via mapReasonToCopy (the dedupe-refuse
   * arrives as reason "already-in-library" — D16-09/D7-07; offline, a
   * request that never reached ingest says so — addRefusalCopy, #159) and PRESERVES
   * the input (no navigation, the form keeps every typed value — the
   * retry stays one click away).
   *
   * Issue #163 — both success arms close the dialog, split on the
   * remembered openAfterAdd preference: onSaved fires FIRST (the library
   * re-derives behind the landing — the #112 broadcast discipline), then
   *   · CHECKED (and a navigable target): the saved article — or the
   *     book's first AVAILABLE chapter — opens immediately, close-first
   *     (onCancel restores focus to the trigger while it is still
   *     mounted, THEN the hash write — D16-12). A flagged article opens
   *     the reader, which renders the extraction-note disclosures (the
   *     ONE copy home — the reader view's own sentences). A book with no
   *     live chapter (unreachable through the pipeline) has no target:
   *     it falls through to the quiet close instead of a dead hash.
   *   · UNCHECKED (or the nothing-to-open edge): the dialog closes back
   *     onto the library — onQuietSave hands the host the confirmation
   *     copy for the library's status region (the saved item stays
   *     Unread), then onCancel runs the close-prop mirror.
   */
  function applyOutcome(outcome: AddToLibraryOutcome | CollectionImportOutcome) {
    if (outcome.outcome === "refused") {
      setStatus("error");
      // Issue #159 — offline, a request that never reached ingest says so.
      // Issue #157 — a rate-limited add names when to try again.
      setMessage(addRefusalCopy(outcome.reason, navigator.onLine, outcome.retryAfterSeconds));
      return;
    }
    // Issue #250 — an Error, not a refusal: the browser's storage failed.
    // The dialog stays as it does after a refusal.
    if (outcome.outcome === "failed") {
      setStatus("error");
      setMessage(STORAGE_SAVE_FAILED_COPY);
      return;
    }
    // Issue #15 — the collection-destination outcomes. Already in this
    // collection is a calm in-place no (nothing added, the input kept for
    // a different import); a landed import closes onto the collection page,
    // which focuses the new entry and announces (incl. the kept-save-but-
    // not-added honesty line). onSaved fires only for a NEW library item.
    if (outcome.outcome === "already-in-collection") {
      if (outcome.saved) onSaved();
      setStatus("error");
      setMessage(
        destination !== null
          ? collectionImportAnnouncement(outcome, destination.collectionName).join(" ")
          : mapReasonToCopy("already-in-library"),
      );
      return;
    }
    if (outcome.outcome === "added" || outcome.outcome === "not-added") {
      setStatus("success");
      if (outcome.saved) onSaved();
      onCancel();
      destination?.onImported(outcome);
      // Review details on the reading this import added — a whole article
      // or a whole book (issue #221); a chapter entry's details are its
      // own chapter's tags, never reviewed here.
      if (reviewDetailsAfterAdd && onReviewDetails && outcome.outcome === "added") {
        const target = outcome.collection.entries.find((e) => e.id === outcome.entryId)?.target;
        if (target?.kind === "article") {
          onReviewDetails({
            target: { kind: "article", articleId: target.articleId },
            articleId: target.articleId,
            openAfter: false,
            notice: null,
          });
        } else if (target?.kind === "book") {
          onReviewDetails({
            target: { kind: "book", bookId: target.bookId },
            articleId: undefined,
            openAfter: false,
            notice: null,
          });
        }
      }
      return;
    }
    setStatus("success");
    onSaved();
    if (reviewDetailsAfterAdd && onReviewDetails) {
      onCancel();
      onReviewDetails(
        outcome.outcome === "saved-article"
          ? {
              target: { kind: "article", articleId: outcome.articleId },
              articleId: outcome.articleId,
              openAfter: openAfterAdd,
              notice: quietNoticeFor(outcome),
            }
          : {
              // Issue #221 — a book save reviews the BOOK's Reading details;
              // "Open after adding" then opens its first available chapter.
              target: { kind: "book", bookId: outcome.bookId },
              articleId: outcome.firstChapterArticleId,
              openAfter: openAfterAdd,
              notice: quietNoticeFor(outcome),
            },
      );
      return;
    }
    const targetId =
      outcome.outcome === "saved-article" ? outcome.articleId : outcome.firstChapterArticleId;
    if (openAfterAdd && targetId !== undefined) {
      onCancel();
      window.location.hash = `#/article/${targetId}`;
      return;
    }
    onQuietSave(quietNoticeFor(outcome));
    onCancel();
  }

  /**
   * renderOutcome — applyOutcome guarded: a throw from a parent callback
   * (onCancel / onSaved) must not become an unhandled rejection with
   * the dialog wedged open; it surfaces as the calm catch-all copy, the
   * same surface the pre-service arms' catch blocks gave it.
   */
  function renderOutcome(outcome: AddToLibraryOutcome | CollectionImportOutcome) {
    try {
      applyOutcome(outcome);
    } catch {
      setStatus("error");
      setMessage(mapReasonToCopy("server-error"));
    }
  }

  /**
   * submit — the ONE service dispatch every arm calls: the plain library
   * add, or (issue #15) the import-into-collection composition when the
   * dialog was opened from a collection. Both return a refusal, and a
   * failed save, of the same shape, so the copy and the transcript fallback
   * are unchanged.
   */
  async function submit(
    input: AddToLibraryInput,
    tags: readonly string[],
  ): Promise<AddToLibraryOutcome | CollectionImportOutcome> {
    if (destination === null) return addToLibrary(input, tags);
    try {
      const { importIntoCollection } = await import("../routes/collections/importIntoCollection");
      return await importIntoCollection(destination.collectionId, input, tags);
    } catch {
      // A failed chunk load saved nothing — the calm catch-all refusal.
      return { outcome: "refused", reason: "server-error" };
    }
  }

  /**
   * runUrlPaste — the url/paste submission arm. One service call (issue
   * #4): addToLibrary owns ingest → dedupe-refuse → atomic save; the
   * outcome renders through renderOutcome. URL/paste text is NEVER cleared
   * by an error (D16-11) — no pick reset on this arm.
   */
  async function runUrlPaste(which: "url" | "paste") {
    setStatus("submitting");
    setMessage("Fetching article…");
    // A new URL submission always starts fresh — a stale fallback offer
    // from a previously refused video must not survive.
    setBotCheckUrl(null);
    const input =
      which === "url"
        ? ({ kind: "url", url: urlValue } as const)
        : ({ kind: "paste", html: htmlValue } as const);
    // Issue #75 — the import-time tags ride the saved record (post-save
    // application is the SERVICE's atomic save, not a follow-up write).
    const outcome = await submit(input, tagsValue);
    // The fallback offer: the bot-check refusal for an actual YouTube URL
    // (the server returns youtube-bot-check ONLY from the YouTube branch;
    // the extractor guard keeps the offer honest when the reason ever
    // surfaces for a non-video URL).
    if (
      outcome.outcome === "refused" &&
      outcome.reason === "youtube-bot-check" &&
      which === "url" &&
      extractYouTubeVideoId(urlValue) !== null
    ) {
      setBotCheckUrl(urlValue);
      // Prefill the fallback's provenance URL with the refused video's URL
      // (editable + clearable in the form — the reader may correct it).
      setTranscriptUrlValue(urlValue);
    }
    renderOutcome(outcome);
  }

  function handleUrlSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (status === "submitting" || urlValue.length === 0) return;
    void runUrlPaste("url");
  }

  function handlePasteSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (status === "submitting" || htmlValue.length === 0) return;
    void runUrlPaste("paste");
  }

  /**
   * handleTranscriptSubmit — the paste-transcript fallback arm (the
   * youtube-bot-check companion). ONE service call with the reader-provided
   * title (required — an empty one never submits, so the pipeline never
   * fabricates a neutral title) and the refused video's URL as provenance
   * (omitted entirely when the reader cleared the field). The outcome
   * renders through renderOutcome (success closes + navigates like every
   * article arm). The oversize paste refuses BEFORE any network cost (the
   * T-16-05 earliest-enforcement pattern, the file-picker cap discipline).
   * The pasted text is NEVER cleared by an error (D16-11 — retry keeps what
   * the reader typed).
   */
  async function handleTranscriptSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const trimmedTitle = transcriptTitleValue.trim();
    if (
      status === "submitting" ||
      transcriptValue.trim().length === 0 ||
      trimmedTitle.length === 0 ||
      botCheckUrl === null
    ) {
      return;
    }
    if (transcriptValue.length > MAX_PASTED_TRANSCRIPT_CHARS) {
      setStatus("error");
      setMessage(mapReasonToCopy("response-too-large"));
      return;
    }
    const trimmedUrl = transcriptUrlValue.trim();
    setStatus("submitting");
    setMessage("Adding transcript…");
    renderOutcome(
      await submit(
        {
          kind: "transcript-paste",
          text: transcriptValue,
          title: trimmedTitle,
          url: trimmedUrl.length > 0 ? trimmedUrl : undefined,
        },
        tagsValue,
      ),
    );
  }

  /**
   * handleFileSubmit — the file-upload arm. The dialog keeps ONLY its
   * form-chrome duty: the extension-aware client-side cap refuses BEFORE
   * any read (T-8-14 + T-11-02 + T-12-09 — no network cost, no
   * arrayBuffer materialization), then ONE service call (issue #4) owns
   * the extension dispatch, read, ingest, dedupe-refuse, and atomic
   * save. G2: every terminal outcome routes through resetFilePick so
   * retry = re-pick (D16-11).
   */
  function handleFileSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    void runFile(false);
  }

  /**
   * runFile — the file arm. `asked` = the reader chose "Review contents".
   * A PDF or EPUB is read first (prepareFile, which also refuses a
   * duplicate), then Contents review opens when asked or when the device
   * setting says so (When uncertain, the default: a PDF with no outline or
   * an unsure reading order); otherwise it saves the defaults at once —
   * exactly the article, or the default chapters, of an add without review.
   */
  async function runFile(asked: boolean) {
    if (status === "submitting") return;
    const file = fileInputRef.current?.files?.[0];
    if (!file) return;

    const isPdf = /\.pdf$/i.test(file.name);
    const isEpub = /\.epub$/i.test(file.name);

    if (isPdf) {
      if (file.size > PDF_MAX_BYTES) {
        setStatus("error");
        setMessage(pdfTooLargeCopy(file.size));
        resetFilePick();
        return;
      }
    } else if (isEpub) {
      if (file.size > EPUB_MAX_BYTES) {
        setStatus("error");
        setMessage(mapReasonToCopy("epub-too-large"));
        resetFilePick();
        return;
      }
    } else if (file.size > 5 * 1024 * 1024) {
      setStatus("error");
      setMessage(mapReasonToCopy("response-too-large"));
      resetFilePick();
      return;
    }

    setStatus("submitting");
    setMessage("Reading file…");
    const asBook = isEpub || (isPdf && addAs === "book");
    const printedPages = isPdf && openIn === "printed-pages";
    if ((isPdf || isEpub) && (asked || reviewContentsChoice(settings.reviewContents) !== "never")) {
      const prepared = await prepareFile(file, asBook);
      if (prepared.outcome !== "prepared") {
        resetFilePick();
        renderOutcome(prepared);
        return;
      }
      const uncertain = headingsUncertain(prepared.prepared.doc);
      if (opensReview(settings.reviewContents, uncertain, asked)) {
        setReview({
          prepared: prepared.prepared,
          edits: NO_EDITS,
          reason: !asked && uncertain ? reviewReason(prepared.prepared.doc) : null,
        });
        setStatus("idle");
        setMessage(null);
        return;
      }
      const outcome = await submit(
        {
          kind: "prepared",
          prepared: prepared.prepared,
          edits: NO_EDITS,
          ...(printedPages ? { printedPages: true } : {}),
        },
        tagsValue,
      );
      resetFilePick();
      renderOutcome(outcome);
      return;
    }
    // Issue #75 — the import-time tags ride the saved record here too (the
    // epub arm lands them on the BOOK record, D12-04).
    const outcome = await submit(
      {
        kind: "file",
        file,
        ...(isPdf && asBook ? { asBook: true } : {}),
        ...(printedPages ? { printedPages: true } : {}),
      },
      tagsValue,
    );
    // Uniform reset contract (G2) — the pick clears at every terminal
    // outcome of this arm.
    resetFilePick();
    renderOutcome(outcome);
  }

  /**
   * saveReview — Issue #208: save the reviewed file, with the reader's
   * edits ("Add") or the defaults ("Add now"). An edit that can't be kept
   * reliably is said before anything saves; a refusal or a failed
   * save keeps the review open.
   */
  async function saveReview(edits: ReviewEdits) {
    if (review === null || status === "submitting") return;
    try {
      buildReviewSave(review.prepared.doc, edits, {
        createdAt: new Date().toISOString(),
        newId: () => "check",
      });
    } catch (cause) {
      if (cause instanceof ReviewSaveError) {
        setStatus("error");
        setMessage(
          `${cause.message}: its heading's words appear elsewhere in the text. Undo it, or choose Add now.`,
        );
        return;
      }
    }
    setStatus("submitting");
    setMessage("Adding…");
    const outcome = await submit(
      {
        kind: "prepared",
        prepared: review.prepared,
        edits,
        ...(review.prepared.doc.kind === "pdf" && openIn === "printed-pages"
          ? { printedPages: true }
          : {}),
      },
      tagsValue,
    );
    renderOutcome(outcome);
  }

  /** Back from Contents review to the picked file (kept), focus on Add. */
  function handleBackFromReview() {
    setReview(null);
    setStatus("idle");
    setMessage(null);
    requestAnimationFrame(() =>
      dialogRef.current?.querySelector<HTMLElement>(".add-dialog-submit")?.focus(),
    );
  }

  // The dialog renders <form> elements with PREVENTED submits only — NO
  // dialog-method form wrapper (Chromium focus-trap interference; the
  // SettingsPanel L349-353 lesson). Every non-submitting control is
  // type="button".
  return (
    <dialog
      ref={dialogRef}
      className={reviewMode ? "add-dialog is-reviewing" : "add-dialog"}
      aria-labelledby="add-dialog-title"
    >
      <div className="add-dialog-inner">
        <h2 id="add-dialog-title">
          {destination !== null
            ? `Import into ${destination.collectionName}`
            : "Add to your library"}
        </h2>
        {destination !== null && (
          <p className="meta add-dialog-destination">
            Saves to your library and adds it to the end of this list.
          </p>
        )}

        {/* D16-05 — the visible 3-way source-first picker. Native
            fieldset/legend/radio semantics (the SettingsPanel L370-402
            discipline); controlled radios (checked from state — never
            uncontrolled; the Firefox persistence quirk, Pitfall 9). NOT a
            tablist (the D14-22 machinery is deliberately avoided).
            Issue #84 (decision #70) — restyled as a SEGMENTED control
            (adjacent pill segments, foundation tokens); semantics +
            verbatim labels are byte-stable anchors. Hidden while the
            transcript swap is live (`hidden`, not unmount — the picker's
            radio state must survive a Back round-trip). */}
        <fieldset
          className="add-source-picker"
          disabled={submitting}
          hidden={transcriptMode || reviewMode}
        >
          <legend>Add from</legend>
          {/* The segmented container is an inner wrapper, not the fieldset
              itself: grid-on-fieldset rendering glued the legend to the
              border edge (user-reported visual bug). A div is layout-neutral
              for the native fieldset/legend/radio semantics above/below. */}
          <div className="add-source-segments">
            <label className="add-source-row">
              <input
                type="radio"
                name="source"
                value="url"
                checked={source === "url"}
                onChange={() => setSource("url")}
                data-initial-focus
              />
              <span>Web address</span>
            </label>
            <label className="add-source-row">
              <input
                type="radio"
                name="source"
                value="paste"
                checked={source === "paste"}
                onChange={() => setSource("paste")}
              />
              <span>Paste text</span>
            </label>
            <label className="add-source-row">
              <input
                type="radio"
                name="source"
                value="file"
                checked={source === "file"}
                onChange={() => setSource("file")}
              />
              <span>Upload file</span>
            </label>
          </div>
        </fieldset>

        {/* D16-05/D16-07 — only the selected source's input group is
            visible. The URL/paste groups unmount freely: their values
            live in the lifted urlValue/htmlValue state, so switching
            sources never loses typed text. The accessible names + ids are
            the byte-stable anchors the e2e suite drives.
            Issue #84 — the whole content slot hides (never unmounts) while
            the transcript swap is live: the always-mounted file input must
            keep its picked File across the round-trip (Pattern 3a). */}
        <div className="add-source-content" hidden={transcriptMode || reviewMode}>
          {source === "url" && (
            <form id="add-url-form" onSubmit={handleUrlSubmit} className="add-url-form">
              <label htmlFor="ingest-url">Add by URL</label>
              <input
                id="ingest-url"
                ref={urlInputRef}
                name="url"
                type="url"
                inputMode="url"
                autoComplete="off"
                placeholder="https://example.com/article"
                value={urlValue}
                disabled={submitting}
                onChange={(e) => setUrlValue(e.target.value)}
              />
              {/* Issue #60 — the discoverability hint (decision #58): the
                  same quiet .meta voice the file source uses, ordinary text
                  in DOM order (no ARIA tricks — screen readers announce it
                  naturally), so YouTube transcript import is visible before
                  the reader tries it. Pinned byte-for-byte in the component
                  suite alongside the placeholder + radio-label no-drift
                  guards. */}
              <p className="meta">Article pages and YouTube videos</p>
            </form>
          )}

          {source === "paste" && (
            <form id="add-paste-form" onSubmit={handlePasteSubmit} className="add-paste-form">
              <label htmlFor="ingest-paste">Paste HTML or text</label>
              <textarea
                id="ingest-paste"
                name="html"
                rows={4}
                placeholder="<article>…</article>"
                value={htmlValue}
                disabled={submitting}
                onChange={(e) => setHtmlValue(e.target.value)}
              />
            </form>
          )}

          {/* Pattern 3a (D16-07) — the file group stays ALWAYS MOUNTED; the
            `hidden` attribute (on BOTH the form and the input — never
            unmounting) hides it when another source is selected.
            Unmounting the input would clear input.files (read-only,
            non-reassignable) and silently drop a picked File mid-session.
            fileInputRef + the G2 resetFilePick seam work byte-unchanged
            against the always-mounted input. */}
          <form
            id="add-file-form"
            onSubmit={handleFileSubmit}
            className="add-file-form"
            hidden={source !== "file"}
          >
            <label htmlFor="ingest-file">Upload a file</label>
            <p className="meta">Accepts .md, .html, PDF, and EPUB books</p>
            <input
              id="ingest-file"
              ref={fileInputRef}
              name="file"
              type="file"
              accept=".md,.html,.pdf,.epub"
              hidden={source !== "file"}
              disabled={submitting}
              onChange={(e) => handleFilePicked(e.target.files?.[0])}
            />
            {hasFile && (
              <button
                type="button"
                className="btn btn-quiet add-remove-file"
                disabled={submitting}
                onClick={resetFilePick}
              >
                Remove file
              </button>
            )}
            {/* Issue #208 — a PDF can be added as one article (the default,
                exactly as before) or as a book divided into chapters. */}
            {pickedKind === "pdf" && (
              <fieldset
                className="add-source-picker add-as-picker"
                disabled={submitting}
                aria-describedby={outlineHint !== null ? "add-as-hint" : undefined}
              >
                <legend>Add as</legend>
                <div className="add-source-segments add-as-segments">
                  {(["article", "book"] as const).map((value) => (
                    <label className="add-source-row" key={value}>
                      <input
                        type="radio"
                        name="add-as"
                        value={value}
                        checked={addAs === value}
                        onChange={() => {
                          addAsChosenRef.current = true;
                          setAddAs(value);
                        }}
                      />
                      <span>{value === "article" ? "Article" : "Book"}</span>
                    </label>
                  ))}
                </div>
                {outlineHint !== null && (
                  <p className="meta" id="add-as-hint">
                    {outlineHint}
                  </p>
                )}
              </fieldset>
            )}
            {/* Issue #234 (ADR 0027) — a PDF opens in its text (the default,
                exactly as before) or in its Printed pages, beside the text.
                Keeping the file is the consequence, so the dialog says so. */}
            {pickedKind === "pdf" && (
              <fieldset
                className="add-source-picker add-as-picker"
                disabled={submitting}
                aria-describedby={openIn === "printed-pages" ? "open-in-hint" : undefined}
              >
                <legend>Open in</legend>
                <div className="add-source-segments add-as-segments">
                  {(["text", "printed-pages"] as const).map((value) => (
                    <label className="add-source-row" key={value}>
                      <input
                        type="radio"
                        name="open-in"
                        value={value}
                        checked={openIn === value}
                        onChange={() => setOpenIn(value)}
                      />
                      <span>{value === "text" ? "Text" : "Printed pages"}</span>
                    </label>
                  ))}
                </div>
                {openIn === "printed-pages" && (
                  <p className="meta" id="open-in-hint">
                    {PRINTED_PAGES_ADD_HINT}
                  </p>
                )}
              </fieldset>
            )}
            {pickedKind === "epub" && <p className="meta">An EPUB is added as a book.</p>}
          </form>
        </div>
        {/* Issue #84 (decision #70) — the paste-transcript fallback is an
            IN-PLACE SWAP of the content slot: on the youtube-bot-check
            refusal the picker + source forms hide above and this flow
            renders in the SAME position (guidance → required title →
            optional provenance URL → textarea → quiet Back control). The
            stacked second action row RETIRED — the shared bottom Add
            button flips label + target to "Add transcript" via the
            existing form= mechanism. Calm DOC-06 voice; all copy renders
            as React text (T-16-06). The submitting/error status reuses
            the shared live region ABOVE. The remembered checkbox below
            governs this arm's success landing like every other (issue
            #163). */}
        {transcriptMode && (
          <form
            id="add-transcript-form"
            onSubmit={handleTranscriptSubmit}
            className="add-transcript-form"
          >
            <p className="add-transcript-guidance">
              You can still add it by hand: open the video on YouTube, open its transcript (below
              the player choose "…more" then "Show transcript"), select all the transcript text,
              copy it, and paste it here.
            </p>
            <label htmlFor="ingest-transcript-title">Title</label>
            <input
              id="ingest-transcript-title"
              ref={transcriptTitleRef}
              name="title"
              type="text"
              autoComplete="off"
              placeholder="Name this transcript"
              required
              aria-required="true"
              aria-describedby={
                transcriptTitleValue.trim().length === 0
                  ? "ingest-transcript-title-hint"
                  : undefined
              }
              value={transcriptTitleValue}
              disabled={submitting}
              onChange={(e) => setTranscriptTitleValue(e.target.value)}
            />
            {/* Calm inline explanation while Add is blocked on the
                required title (the D17-04 hint voice; the submit stays
                disabled — this says WHY, so the blocked state is never
                silent, especially for screen-reader readers via the
                title input's aria-describedby). Sits beside the field it
                explains — the retired action row no longer carries it. */}
            {transcriptTitleValue.trim().length === 0 && (
              <p className="add-transcript-guidance" id="ingest-transcript-title-hint">
                Type a title to enable Add.
              </p>
            )}
            <label htmlFor="ingest-transcript-url">Video URL (optional)</label>
            <input
              id="ingest-transcript-url"
              name="url"
              type="url"
              inputMode="url"
              autoComplete="off"
              placeholder="https://www.youtube.com/watch?v=…"
              value={transcriptUrlValue}
              disabled={submitting}
              onChange={(e) => setTranscriptUrlValue(e.target.value)}
            />
            <label htmlFor="ingest-transcript">Paste the transcript</label>
            <textarea
              id="ingest-transcript"
              name="transcript"
              rows={6}
              placeholder="0:00&#10;First caption line…"
              value={transcriptValue}
              disabled={submitting}
              onChange={(e) => setTranscriptValue(e.target.value)}
            />
            {/* The quiet Back control (decision #70): replaces the retired
                "No thanks", same setBotCheckUrl(null) action — the typed
                URL is preserved (D16-11) and focus returns to the URL
                field. Lives INSIDE the swapped flow; the bottom actions
                row stays Cancel + the shared submit. */}
            <button
              type="button"
              className="btn btn-quiet add-dialog-back"
              disabled={submitting}
              onClick={handleBackToWebAddress}
            >
              Back to web address
            </button>
          </form>
        )}

        {/* Issue #208 — Contents review swaps into the content slot, like
            the transcript flow: the file stays picked, so Back returns to
            it unchanged. */}
        {review !== null && (
          <div className="add-review">
            <ContentsReview
              doc={review.prepared.doc}
              edits={review.edits}
              onChange={(edits) => setReview({ ...review, edits })}
              reason={review.reason}
              disabled={submitting}
              headingRef={reviewHeadingRef}
            />
            <button
              type="button"
              className="btn btn-quiet add-dialog-back"
              disabled={submitting}
              onClick={handleBackFromReview}
            >
              Back to file
            </button>
          </div>
        )}

        {/* Issue #75 (decision #71) — the optional import-time tags. ONE
            fieldset ABOVE the outcome controls, shared by every source arm
            (the tags apply to whatever the submission saves — article,
            paste, file, transcript, or book). The shared TagPicker carries
            the accessible name (the visually-hidden label); the fieldset's
            disabled mirrors the source picker's in-flight gate. */}
        <fieldset className="add-tags-fieldset" disabled={submitting}>
          <legend>Tags (optional)</legend>
          <label htmlFor="add-dialog-tags" className="visually-hidden">
            Add or search a tag
          </label>
          <TagPicker
            stats={tagStats}
            selected={tagsValue}
            onChange={setTagsValue}
            inputId="add-dialog-tags"
          />
        </fieldset>

        {/* Issue #163 — the remembered "Open after adding" checkbox. ONE
            control for every source arm (the preference governs the
            success landing of article, paste, file, transcript, and book
            alike). Native checkbox + wrapped label = the accessible name
            and keyboard operation come free; the state is the
            openAfterAdd READER PREFERENCE (read/written through
            SettingsContext — remembered across sessions and dialog
            reopens, never reset by D16-08). Disabled while a submission
            is in flight, matching the tags fieldset's gate. */}
        {/* Issue #15 — "Open after adding" is absent in collection mode:
            the reader stays on the collection page, focused on the new
            entry. "Review details after adding" shows in both modes: it
            opens Reading details on the saved article before the landing
            (books are skipped — issue #180). */}
        <div className="add-open-after">
          {destination === null && (
            <label className="add-open-after-row">
              <input
                type="checkbox"
                checked={openAfterAdd}
                disabled={submitting}
                onChange={(e) => update({ openAfterAdd: e.target.checked })}
              />
              <span>Open after adding</span>
            </label>
          )}
          {onReviewDetails && (
            <label className="add-open-after-row">
              <input
                type="checkbox"
                checked={reviewDetailsAfterAdd}
                disabled={submitting}
                onChange={(e) => update({ reviewDetailsAfterAdd: e.target.checked })}
              />
              <span>Review details after adding</span>
            </label>
          )}
        </div>

        <div
          className={`dialog-actions add-dialog-actions${
            reviewMode || offersReview ? " has-three" : ""
          }`}
        >
          {/* The ONE status region lives IN the actions row, beside the
              button that started the work: submitting progress and every
              refusal copy (incl. the bot-check context that explains the
              transcript swap) announce here. Its slot reserves room for
              the longest refusal, so a status appearing never moves the
              form above it (it used to sit above the form as a card and
              push everything down). Success does not announce here — the
              dialog closes onto its landing (issue #163). The region NEVER
              unmounts: a live region must exist before its content
              changes to announce reliably. */}
          <StatusRegion className="add-dialog-status">
            {status !== "idle" && message !== null && <p>{message}</p>}
          </StatusRegion>
          {/* D16-10 — the Cancel control is inert while a submission is in
              flight (defense in depth alongside the cancel-event gate).
              Issue #163 — the outcome row is gone: success closes the
              dialog onto its landing (the remembered checkbox decides
              which), so Cancel is the only dismissal control left. */}
          <button
            type="button"
            className="btn btn-quiet add-dialog-cancel"
            onClick={onCancel}
            disabled={submitting}
          >
            Cancel
          </button>
          {/* Issue #84 (decision #70) — the ONE shared submit. In transcript
              mode it flips label AND form= target to "Add transcript" (the
              existing form= mechanism — the retired second action row's
              submit is gone); disabled rides the transcript gate (required
              title + text). Otherwise it targets the selected source's
              form with the per-source gate + label, unchanged. Issue #98 —
              the unified busy register via the shared BusyButton primitive
              while a submission is in flight: the spinner arc PREPENDS the
              label (aria-hidden — the accessible name stays the action) +
              aria-busy + disabled (the ReadingStateButton pattern). */}
          {/* Issue #208 — "Review contents" beside Add for a picked PDF or
              EPUB; inside the review, "Add now" saves the defaults and
              "Add" saves the reader's edits. */}
          {offersReview && (
            <button
              type="button"
              className="btn btn-quiet add-dialog-review"
              disabled={submitting}
              onClick={() => void runFile(true)}
            >
              Review contents
            </button>
          )}
          {reviewMode && (
            <button
              type="button"
              className="btn btn-quiet add-dialog-add-now"
              disabled={submitting}
              onClick={() => void saveReview(NO_EDITS)}
            >
              Add now
            </button>
          )}
          {reviewMode ? (
            <BusyButton
              type="button"
              busy={submitting}
              className="btn btn-primary add-dialog-submit"
              onClick={() => void saveReview(review.edits)}
            >
              Add
            </BusyButton>
          ) : (
            <BusyButton
              type="submit"
              busy={submitting}
              className="btn btn-primary add-dialog-submit"
              form={transcriptMode ? "add-transcript-form" : `add-${source}-form`}
              disabled={
                transcriptMode
                  ? transcriptValue.trim().length === 0 || transcriptTitleValue.trim().length === 0
                  : !sourceSubmitReady[source]
              }
            >
              {transcriptMode ? "Add transcript" : SOURCE_SUBMIT_LABEL[source]}
            </BusyButton>
          )}
        </div>
      </div>
    </dialog>
  );
}
