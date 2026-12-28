// src/reader/ImportPreviewDialog.tsx
// Plan 09-05 — ImportPreviewDialog (D9-11, PORT-02). Native <dialog>/
// alertdialog that shows the D9-11 dry-run preview (counts, conflicts by
// kind, honest ambiguous/orphan/fixture warnings) and collects the D9-14
// bulk per-kind overrides + the D9-12 "apply imported reading preferences"
// choice before the single destructive bulk write.
//
// STRUCTURAL CLONE of src/ingestion/library/RemoveConfirm.tsx (itself a
// clone of src/reader/WipeConfirm.tsx) — NOT a shared dialog component
// (Pitfall 8 isolation: each destructive call site lives ONLY in its own
// button's onClick; abstracting into a shared dialog would re-introduce the
// single-call-site risk). The clone discipline preserved verbatim:
//   - useEffect syncs the `open` prop with showModal()/close().
//   - Capture document.activeElement on open; restore focus in the `close`
//     listener (Pitfall 1 — showModal does not auto-restore).
//   - An ESC-originated close (open prop still true) routes cleanup through
//     onCancel — the parent's state machine + file input reset on every
//     close path, mirroring the Cancel button (the controlled close already
//     cleaned up; onCancel is not re-invoked there).
//   - Explicit .focus() on [data-initial-focus] after showModal (WebKit
//     quirk — predictable focus trap + initial reading position).
//   - [data-initial-focus] on the NON-destructive "Cancel import" button.
//
// CRITICAL — Pitfall 8 (T-9-16): `onProceed` — which the parent (Settings
// Panel) wires to resolveImportPlan + applyImport — fires ONLY inside the
// Import button's onClick handler in THIS file. Never in a catch block,
// never in an effect, never in the file-pick handler. The reader must click
// "Import" to cross the destructive-write trust boundary.
//
// Phase 17 (17-04, D17-11): the dialog gains the per-article metadata
// choice — a disclosure list under the article-metadata-override conflict
// row offering Keep mine (default) / Use imported per conflicted article.
// The per-item id set rides onProceed's THIRD argument; SettingsPanel
// threads it into resolveImportPlan as itemChoices. The single-invocation
// discipline is preserved — still exactly one onProceed call.
import { useEffect, useRef, useState } from "react";
import type {
  ConflictKind,
  ImportPreviewData,
  Overrides,
  PerKindOverride,
} from "../portability/conflicts";

/** The three-way per-collection choice (issue #249). "keep-mine" is the
 * default and is represented by BOTH payload sets lacking the id. */
type CollectionChoice = "keep-mine" | "use-imported" | "keep-both";

interface ImportPreviewDialogProps {
  /** When true, the dialog is open via showModal (focus-trapped). */
  open: boolean;
  /** The detectImportPreview result rendered in the body. Null when closed. */
  preview: ImportPreviewData | null;
  /**
   * Invoked by the Import button with the collected bulk per-kind overrides,
   * the preferences choice, the per-item take-incoming id set (Phase 17
   * 17-04 — D17-11), and the #249 per-collection choice sets (ids resolved
   * use-imported / keep-both; an id in neither keeps local). The parent
   * owns resolveImportPlan + applyImport (the atomic write).
   */
  onProceed: (
    overrides: Overrides,
    applyPreferences: boolean,
    metadataTakeIncoming: ReadonlySet<string>,
    collectionUseImported: ReadonlySet<string>,
    collectionKeepBoth: ReadonlySet<string>,
  ) => void;
  /** Invoked by the cancel button (or Esc / scrim). Nothing is written. */
  onCancel: () => void;
}

/** Skip is the default override for EVERY kind (D9-14 skip-by-default).
 * The `book` entry (Phase 12 12-07), the `article-metadata-override`
 * entry (Phase 17 17-04 — keep-LOCAL default, D17-11), and the
 * `article-note-id` entry (issue #211) widened the table additively. */
const DEFAULT_OVERRIDES: Overrides = {
  book: "skip",
  "article-revision": "skip",
  "article-content-divergence": "skip",
  "article-metadata-override": "skip",
  "highlight-id": "skip",
  "note-id": "skip",
  "article-note-id": "skip",
  "bookmark-id": "skip",
  location: "skip",
};

/** Calm plain-word kind labels for the D9-14 conflict table (DOC-06 voice,
 * zero jargon). `one`/`other` forms keep count agreement honest. */
const KIND_LABELS: Record<ConflictKind, { one: string; other: string }> = {
  book: { one: "book", other: "books" }, // Phase 12 12-07 — same id, different file
  "article-revision": {
    one: "article with a different version",
    other: "articles with a different version",
  },
  "article-content-divergence": {
    one: "article with different content",
    other: "articles with different content",
  },
  // Phase 17 17-04 (D17-11) — same id, a different readerTitle/readerAuthor
  // (incl. one-side-only). Issue #220/#221 — books' overrides land in this
  // kind too, so the label names both.
  "article-metadata-override": {
    one: "article or book with a different title or author",
    other: "articles or books with a different title or author",
  },
  "highlight-id": { one: "highlight", other: "highlights" },
  "note-id": { one: "note", other: "notes" },
  "article-note-id": { one: "article note", other: "article notes" }, // issue #211
  "bookmark-id": { one: "bookmark", other: "bookmarks" },
  location: { one: "reading position", other: "reading positions" },
};

/** keep-both is meaningful ONLY for the id kinds (D9-14 — a minted id can
 * hold both records); on article/location kinds it behaves as skip, so the
 * option is not offered there (per Plan 09-03 semantics). Issue #211 adds
 * article notes to the id kinds — a minted row id holds both, the article
 * association riding unchanged. */
const KEEP_BOTH_KINDS: readonly ConflictKind[] = [
  "highlight-id",
  "note-id",
  "article-note-id",
  "bookmark-id",
];

/** Plain-word select labels for each PerKindOverride choice. */
const OVERRIDE_LABELS: Record<PerKindOverride, string> = {
  skip: "Skip",
  overwrite: "Overwrite",
  "keep-both": "Keep both",
};

/** "{n} {label}" with honest singular/plural agreement. */
function countWithLabel(n: number, labels: { one: string; other: string }): string {
  return `${n} ${n === 1 ? labels.one : labels.other}`;
}

/**
 * The summary sentence: incoming counts with the added counts when they
 * differ from incoming (e.g. "3 articles (1 new)"). Built as one plain
 * string so the whole sentence is a single text node (calm voice + simple
 * live-region/aria-describedby semantics).
 */
function summarySentence(preview: ImportPreviewData): string {
  const part = (incoming: number, added: number, one: string, other: string): string => {
    const base = `${incoming} ${incoming === 1 ? one : other}`;
    return incoming !== added ? `${base} (${added} new)` : base;
  };
  return (
    `This bundle contains ${part(preview.incoming.articles, preview.added.articles, "article", "articles")}, ` +
    `${part(preview.incoming.highlights, preview.added.highlights, "highlight", "highlights")}, ` +
    `${part(preview.incoming.notes, preview.added.notes, "note", "notes")}, ` +
    `${part(preview.incoming.articleNotes, preview.added.articleNotes, "article note", "article notes")}, ` +
    // Older backups have none; the sentence stays as short as it can.
    `${preview.incoming.bookmarks > 0 ? `${part(preview.incoming.bookmarks, preview.added.bookmarks, "bookmark", "bookmarks")}, ` : ""}` +
    `${part(preview.incoming.locations, preview.added.locations, "reading position", "reading positions")}, and ` +
    `${part(preview.incoming.collections, preview.added.collections, "list", "lists")}.`
  );
}

export function ImportPreviewDialog({
  open,
  preview,
  onProceed,
  onCancel,
}: ImportPreviewDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  // Capture the previously-focused element on open so the close handler can
  // restore focus (Pitfall 1 — same discipline as WipeConfirm + RemoveConfirm).
  const triggerRef = useRef<HTMLElement | null>(null);
  // Mirror the `open` prop at event time so the `close` listener can tell an
  // ESC-originated close (open still true — the parent doesn't know yet, so
  // the listener must route cleanup via onCancel) from the CONTROLLED close
  // (open already false — the Proceed/Cancel handler already ran its own
  // cleanup; calling onCancel again would wipe the Proceed status message).
  const openRef = useRef(open);
  openRef.current = open;

  // The D9-14 bulk per-kind override choices + the D9-12 preferences choice.
  const [overrides, setOverrides] = useState<Overrides>(DEFAULT_OVERRIDES);
  const [applyPreferences, setApplyPreferences] = useState(false);
  // Phase 17 (17-04, D17-11): the per-article take-incoming choices (article
  // ids toggled to "Use imported") + the disclosure state of the per-item
  // list. Default empty/collapsed; reset on EVERY open alongside the other
  // choices (the 09-06 close-path lesson — a prior canceled import never
  // leaks into the next one).
  const [metadataTakeIncoming, setMetadataTakeIncoming] = useState<ReadonlySet<string>>(new Set());
  const [metadataExpanded, setMetadataExpanded] = useState(false);
  // Issue #249 — the per-collection conflict choices: ids resolved
  // use-imported / keep-both (keep-mine is both sets lacking the id — the
  // safe default). Default empty/collapsed; reset on EVERY open alongside
  // the other choices (the 09-06 close-path lesson).
  const [collectionUseImported, setCollectionUseImported] = useState<ReadonlySet<string>>(
    new Set(),
  );
  const [collectionKeepBoth, setCollectionKeepBoth] = useState<ReadonlySet<string>>(new Set());
  const [collectionsExpanded, setCollectionsExpanded] = useState(false);

  /** The row's current three-way choice, read from the two payload sets. */
  const collectionChoice = (id: string): CollectionChoice =>
    collectionKeepBoth.has(id)
      ? "keep-both"
      : collectionUseImported.has(id)
        ? "use-imported"
        : "keep-mine";

  /** The three-option select moves the id BETWEEN the sets — mutually
   * exclusive by construction, and migrating never leaves the id in both. */
  const setCollectionChoice = (id: string, choice: CollectionChoice): void => {
    const useImported = new Set(collectionUseImported);
    const keepBoth = new Set(collectionKeepBoth);
    useImported.delete(id);
    keepBoth.delete(id);
    if (choice === "use-imported") useImported.add(id);
    if (choice === "keep-both") keepBoth.add(id);
    setCollectionUseImported(useImported);
    setCollectionKeepBoth(keepBoth);
  };

  // Sync the `open` prop with the underlying <dialog> state.
  useEffect(() => {
    const dlg = ref.current;
    if (!dlg) return;
    if (open && !dlg.open) {
      triggerRef.current = document.activeElement as HTMLElement | null;
      dlg.showModal(); // browser: focus→first focusable, trap, inert backdrop, Esc closes
      // Cross-engine focus management (Pitfall 1 + WebKit quirk, same as
      // WipeConfirm/RemoveConfirm): explicitly focus the [data-initial-focus]
      // element so the focus trap and the initial reading position are
      // predictable in WebKit. The CANCEL button carries the marker —
      // focusing the destructive action by default would risk an accidental
      // Enter importing over local data. The reader must move focus to
      // "Import" deliberately.
      const initial =
        dlg.querySelector<HTMLElement>("[data-initial-focus]") ??
        dlg.querySelector<HTMLElement>(
          "button, [href], input, select, textarea, [tabindex]:not([tabindex='-1'])",
        ) ??
        dlg;
      initial.focus();
      // Fresh choices on every open: skip-by-default overrides (D9-14), the
      // preview's D9-12 fresh-device preferences default, and the Phase 17
      // per-item metadata state (empty set, collapsed disclosure). A prior
      // canceled import never leaks into the next one.
      setOverrides({ ...DEFAULT_OVERRIDES });
      setApplyPreferences(preview?.applyPreferencesDefault ?? false);
      setMetadataTakeIncoming(new Set());
      setMetadataExpanded(false);
      setCollectionUseImported(new Set());
      setCollectionKeepBoth(new Set());
      setCollectionsExpanded(false);
    } else if (!open && dlg.open) {
      dlg.close();
    }
    // NOTE: `preview` is read only for the open-transition reset above; it
    // does not re-run the modal sync when it changes while already open.
  }, [open, preview]);

  // Register the `close` event listener (with cleanup). Restore focus to the
  // captured trigger (Pitfall 1), and — when the close was ESC-originated
  // (the open prop still says open) — route cleanup through onCancel so the
  // parent's import state machine and file input reset on EVERY close path
  // (the 09-05 same-file-retry guarantee; Esc must not be the hole).
  useEffect(() => {
    const dlg = ref.current;
    if (!dlg) return;
    const handleClose = () => {
      triggerRef.current?.focus();
      if (openRef.current) onCancel();
    };
    // A click whose target IS the dialog element itself is the dimmed
    // ::backdrop (padding: 0 + the .import-preview-inner wrapper mean the
    // dialog border box == the visible card, so clicks on visible content
    // always target descendants). Route it through the SAME onCancel path
    // the Cancel import button uses — the parent flips the open prop, the
    // sync effect calls dlg.close(), and the close listener's openRef
    // check then skips its own onCancel (no double-cancel). Never
    // dlg.close() from here (the 09-06 wedge lesson).
    const handleScrimClick = (e: MouseEvent) => {
      if (e.target === dlg) onCancel();
    };
    dlg.addEventListener("close", handleClose);
    dlg.addEventListener("click", handleScrimClick);
    return () => {
      dlg.removeEventListener("close", handleClose);
      dlg.removeEventListener("click", handleScrimClick);
    };
  }, [onCancel]);

  // ── PITFALL 8 LOAD-BEARING HANDLER ──────────────────────────────────────
  // The ONLY place `onProceed` is invoked (the parent routes it to
  // resolveImportPlan + applyImport). It lives in the Import button's
  // onClick — never in a catch block, effect, or the file-pick handler.
  // The reader must click "Import" to fire this; nothing else triggers it.
  // The per-item take-incoming set rides the third argument (17-04, D17-11).
  const onImportClick = () => {
    onProceed(
      overrides,
      applyPreferences,
      metadataTakeIncoming,
      collectionUseImported,
      collectionKeepBoth,
    );
  };

  return (
    <dialog
      ref={ref}
      className="import-preview"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="import-preview-title"
      aria-describedby="import-preview-body"
    >
      <div className="import-preview-inner">
        <h2 id="import-preview-title">Import this bundle?</h2>
        {preview !== null && (
          <div id="import-preview-body" className="import-preview-body">
            <p className="import-preview-summary">{summarySentence(preview)}</p>
            {preview.conflicts.length > 0 && (
              <ul className="import-preview-conflicts">
                {preview.conflicts.map((c) => (
                  <li key={c.kind} className="import-preview-conflict">
                    <span>
                      {c.count} conflicting{" "}
                      {c.count === 1 ? KIND_LABELS[c.kind].one : KIND_LABELS[c.kind].other}
                    </span>
                    <select
                      aria-label={`Import choice for ${KIND_LABELS[c.kind].other}`}
                      value={overrides[c.kind]}
                      onChange={(e) =>
                        setOverrides({
                          ...overrides,
                          [c.kind]: e.target.value as PerKindOverride,
                        })
                      }
                    >
                      <option value="skip">{OVERRIDE_LABELS.skip}</option>
                      <option value="overwrite">{OVERRIDE_LABELS.overwrite}</option>
                      {KEEP_BOTH_KINDS.includes(c.kind) && (
                        <option value="keep-both">{OVERRIDE_LABELS["keep-both"]}</option>
                      )}
                    </select>
                    {/* Phase 17 (17-04, D17-11): the per-article choice — a
                      disclosure list under the metadata conflict row. EVERY
                      conflicted article renders here (the summarize
                      sampleIds cap of 5 is display-only), each showing the
                      local effective name → the incoming name with a
                      Keep mine / Use imported pair (keep-LOCAL default). */}
                    {c.kind === "article-metadata-override" && (
                      <div className="import-preview-metadata">
                        <button
                          type="button"
                          className="import-preview-metadata-toggle"
                          aria-expanded={metadataExpanded}
                          aria-controls="import-preview-metadata-list"
                          onClick={() => setMetadataExpanded(!metadataExpanded)}
                        >
                          {metadataExpanded ? "Hide articles" : "Show articles"}
                        </button>
                        {metadataExpanded && (
                          <ul
                            id="import-preview-metadata-list"
                            className="import-preview-metadata-list"
                          >
                            {preview.metadataConflicts.map((d) => (
                              <li key={d.id} className="import-preview-metadata-item">
                                <span className="import-preview-metadata-names">
                                  <span className="import-preview-metadata-local">
                                    {d.localName}
                                  </span>
                                  <span aria-hidden="true"> → </span>
                                  <span className="import-preview-metadata-incoming">
                                    {d.incomingName}
                                  </span>
                                  {d.coverDiffers === true && (
                                    <span className="import-preview-metadata-cover">
                                      {" "}
                                      (a different cover)
                                    </span>
                                  )}
                                </span>
                                <select
                                  aria-label={`Import choice for ${d.localName}`}
                                  value={
                                    metadataTakeIncoming.has(d.id) ? "use-imported" : "keep-mine"
                                  }
                                  onChange={(e) => {
                                    const next = new Set(metadataTakeIncoming);
                                    if (e.target.value === "use-imported") {
                                      next.add(d.id);
                                    } else {
                                      next.delete(d.id);
                                    }
                                    setMetadataTakeIncoming(next);
                                  }}
                                >
                                  <option value="keep-mine">Keep mine</option>
                                  <option value="use-imported">Use imported</option>
                                </select>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {/* Issue #249 — the per-collection conflict choice: one row per
              conflicted arrangement pair, keep-mine default, three explicit
              options (never an order merge, never a quiet entry drop). An
              invalid local arm shows WHY, so keep-mine is chosen with eyes
              open and revise/cancel stays safe. */}
            {preview.collectionConflicts.length > 0 && (
              <div className="import-preview-collections">
                <button
                  type="button"
                  className="import-preview-collections-toggle"
                  aria-expanded={collectionsExpanded}
                  aria-controls="import-preview-collections-list"
                  onClick={() => setCollectionsExpanded(!collectionsExpanded)}
                >
                  {collectionsExpanded ? "Hide lists" : "Show lists"}
                </button>
                {collectionsExpanded && (
                  <ul
                    id="import-preview-collections-list"
                    className="import-preview-collections-list"
                  >
                    {preview.collectionConflicts.map((d) => (
                      <li key={d.id} className="import-preview-collections-item">
                        <span className="import-preview-collections-names">
                          <span className="import-preview-collections-local">
                            {d.localName} ({d.localEntryCount})
                          </span>
                          <span aria-hidden="true"> → </span>
                          <span className="import-preview-collections-incoming">
                            {d.incomingName} ({d.incomingEntryCount})
                          </span>
                        </span>
                        {!d.localValid && d.localInvalidReason !== undefined && (
                          <p className="import-preview-collections-reason">
                            Can't keep yours as is: {d.localInvalidReason}.
                          </p>
                        )}
                        <select
                          aria-label={`Import choice for ${d.localName}`}
                          value={collectionChoice(d.id)}
                          onChange={(e) =>
                            setCollectionChoice(d.id, e.target.value as CollectionChoice)
                          }
                        >
                          <option value="keep-mine">Keep mine</option>
                          <option value="use-imported">Use imported</option>
                          <option value="keep-both">Keep both</option>
                        </select>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
            {(preview.resolution.ambiguous > 0 ||
              preview.resolution.orphan > 0 ||
              preview.fixtureBackedHighlights > 0 ||
              preview.danglingAssetArticles > 0 ||
              preview.detachedArticleNotes > 0 ||
              preview.detachedBookmarks > 0 ||
              preview.unverifiedLocations > 0 ||
              preview.unresolvedCollections > 0 ||
              preview.conflictingCollections > 0 ||
              preview.corrections.notApplied > 0 ||
              preview.corrections.setAside > 0) && (
              <ul className="import-preview-warnings">
                {preview.danglingAssetArticles > 0 && (
                  <li>
                    {/* Phase 20 (20-05, IMG-04): the no-broken-refs gate's
                     * honest disclosure — 20-UI-SPEC §Copywriting verbatim
                     * (singular + plural templates). Assets ride article
                     * records (D9-14), so this is a WARNING entry only —
                     * no new row/choice/ConflictKind. */}
                    {preview.danglingAssetArticles === 1
                      ? "1 article will be skipped because its images aren't included in the bundle."
                      : `${preview.danglingAssetArticles} articles will be skipped because their images aren't included in the bundle.`}
                  </li>
                )}
                {preview.detachedArticleNotes > 0 && (
                  <li>
                    {/* Issue #211: the no-detached-notes gate's honest
                     * disclosure (the dangling-assets shape). An article
                     * note without its article can never render, so the
                     * gate skips it — the count says so up front. */}
                    {preview.detachedArticleNotes === 1
                      ? "1 article note will be skipped because its article isn't available."
                      : `${preview.detachedArticleNotes} article notes will be skipped because their articles aren't available.`}
                  </li>
                )}
                {preview.detachedBookmarks > 0 && (
                  <li>
                    {preview.detachedBookmarks === 1
                      ? "1 bookmark will be skipped because its article isn't available."
                      : `${preview.detachedBookmarks} bookmarks will be skipped because their articles aren't available.`}
                  </li>
                )}
                {preview.unverifiedLocations > 0 && (
                  <li>
                    {/* Issue #144: a position whose text the bundle can't
                     * name (a legacy record at a revision the bundle doesn't
                     * carry) is refused, because offsets can't be re-matched
                     * like a quote. The count says so up front. */}
                    {preview.unverifiedLocations === 1
                      ? "1 reading position will be skipped because the bundle doesn't include the version of the article it was saved on."
                      : `${preview.unverifiedLocations} reading positions will be skipped because the bundle doesn't include the versions of the articles they were saved on.`}
                  </li>
                )}
                {preview.unresolvedCollections > 0 && (
                  <li>
                    {/* Issue #248: the boundary gate's honest disclosure —
                     * an invalid collection (missing/invalid target, or a
                     * corrupt arrangement) is refused WHOLE — entries are
                     * never silently dropped, and a valid local collection
                     * is never replaced by invalid data. No choice row: the
                     * #249 conflict workflow owns reader decisions. */}
                    {preview.unresolvedCollections === 1
                      ? "1 list will be skipped because one of its readings isn't available or its entries aren't valid."
                      : `${preview.unresolvedCollections} lists will be skipped because their readings aren't available or their entries aren't valid.`}
                  </li>
                )}
                {preview.conflictingCollections > 0 && (
                  <li>
                    {/* Issue #249: the explicit conflict — the reader chooses
                     * keep-local, use-imported, or keep-both per collection in
                     * the rows above; never a silent overwrite, never an
                     * order merge, never a quiet entry drop. */}
                    {preview.conflictingCollections === 1
                      ? "1 list in the bundle differs from your matching list — you'll choose for it."
                      : `${preview.conflictingCollections} lists in the bundle differ from your matching lists — you'll choose for each.`}
                  </li>
                )}
                {preview.corrections.notApplied > 0 && (
                  <li>
                    {/* Spec #68 / #77: corrections that don't fit their
                     * winning original are kept as not applied (never
                     * stripped) — said before the import, not only after. */}
                    {preview.corrections.notApplied === 1
                      ? "1 correction won't fit its article and will be kept as not applied."
                      : `${preview.corrections.notApplied} corrections won't fit their article and will be kept as not applied.`}
                  </li>
                )}
                {preview.corrections.setAside > 0 && (
                  <li>
                    {/* Spec #68 / #77: this device's copy wins and keeps its
                     * own corrections; the incoming ones are set aside. */}
                    {preview.corrections.setAside === 1
                      ? "Corrections for 1 article will be set aside: the copy on this device keeps its own corrections."
                      : `Corrections for ${preview.corrections.setAside} articles will be set aside: the copies on this device keep their own corrections.`}
                  </li>
                )}
                {preview.resolution.ambiguous > 0 && (
                  <li>
                    {countWithLabel(preview.resolution.ambiguous, {
                      one: "highlight",
                      other: "highlights",
                    })}{" "}
                    will import as ambiguous.
                  </li>
                )}
                {preview.resolution.orphan > 0 && (
                  <li>
                    {countWithLabel(preview.resolution.orphan, {
                      one: "highlight",
                      other: "highlights",
                    })}{" "}
                    will import as orphan.
                  </li>
                )}
                {preview.fixtureBackedHighlights > 0 && (
                  <li>
                    {countWithLabel(preview.fixtureBackedHighlights, {
                      one: "highlight",
                      other: "highlights",
                    })}{" "}
                    anchor to bundled sample articles.
                  </li>
                )}
              </ul>
            )}
            <label className="import-preview-preferences">
              <input
                type="checkbox"
                checked={applyPreferences}
                onChange={(e) => setApplyPreferences(e.target.checked)}
              />
              Apply imported reading preferences
            </label>
          </div>
        )}
        <div className="dialog-actions import-preview-actions">
          {/* Destructive action — Pitfall 8: onProceed (the parent's
              applyImport bulk write) fires ONLY in onImportClick above. The
              button label names the consequence unambiguously. */}
          <button
            type="button"
            className="btn btn-destructive import-preview-proceed"
            onClick={onImportClick}
          >
            Import
          </button>
          {/* Cancel — names the actual outcome: nothing is written, local
              data is untouched. Carries [data-initial-focus] so the explicit
              focus call lands here on open (NOT on the destructive button —
              safer default per Pitfall 8). */}
          <button
            type="button"
            className="btn btn-quiet import-preview-cancel"
            onClick={onCancel}
            data-initial-focus
          >
            Cancel import
          </button>
        </div>
      </div>
    </dialog>
  );
}
