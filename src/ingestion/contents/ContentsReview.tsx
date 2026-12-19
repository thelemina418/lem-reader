// src/ingestion/contents/ContentsReview.tsx
// Issue #208 (CONTEXT.md "Contents review") — the one step between reading
// a PDF or EPUB and saving it: the Contents it will have, as a tree, with
// the reader's edits. Keyboard and screen-reader first: nested lists with an
// Edit disclosure on each row, every change a plain button (no drag), and
// each change announced. Edits are held by the host (the Add dialog, or
// Reprocess book for a PDF book already in the library); this component
// renders the tree for them and reports changes.
//
// A long book can list a hundred entries, so the common changes are one
// step: each chapter row has Merge up, each heading of a PDF book has Make
// chapter, and while a row's Edit button has focus, M and S do the same
// (keys active only on the focused row, WCAG 2.1.4), arrows move between
// rows, and Undo (Ctrl+Z) takes back the last change.
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { StatusRegion } from "../../ui/StatusRegion";
import {
  blockKey,
  lineCandidates,
  reviewTree,
  type ChapterRow,
  type HeadingEdit,
  type HeadingLevel,
  type HeadingRow,
  type ReviewDocument,
  type ReviewEdits,
} from "./contentsReviewModel";
import type { ChapterLevel } from "./chapterLevels";
import { effectiveBookTitle } from "../library/effectiveMetadata";
import "./contentsReview.css";

export interface ContentsReviewProps {
  readonly doc: ReviewDocument;
  readonly edits: ReviewEdits;
  readonly onChange: (edits: ReviewEdits) => void;
  /** Why the review opened by itself, when it did. */
  readonly reason: string | null;
  readonly disabled?: boolean;
  /** The heading, focused when the review opens. */
  readonly headingRef?: React.Ref<HTMLHeadingElement>;
  /** Offer heading changes (rename, level, remove, make a line a heading)?
   * Off for a book already in the library, whose heading changes are
   * corrections made in the correction view; chapter changes stay. */
  readonly headingEdits?: boolean;
  /** What the opening paragraph says the document will be saved as. */
  readonly about?: string;
}

const UNDO_LIMIT = 200;
const isMac = (): boolean =>
  typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

/** "Level 1" is the top of the Contents (an h2). */
const levelName = (level: number): string => `Level ${level - 1}`;

const CHAPTER_LEVEL_LABEL: Record<ChapterLevel, string> = {
  1: "Level 1",
  2: "Level 2",
  3: "Level 3",
};

interface Node {
  readonly row: HeadingRow;
  readonly children: Node[];
}

/** Rows with depths → nested nodes (a skipped level nests one deeper). */
function nest(rows: readonly HeadingRow[]): Node[] {
  const roots: Node[] = [];
  const stack: { depth: number; node: Node }[] = [];
  for (const row of rows) {
    const node: Node = { row, children: [] };
    while (stack.length > 0 && stack[stack.length - 1]!.depth >= row.depth) stack.pop();
    const parent = stack[stack.length - 1];
    (parent ? parent.node.children : roots).push(node);
    stack.push({ depth: row.depth, node });
  }
  return roots;
}

function withHeading(edits: ReviewEdits, key: string, patch: HeadingEdit | null): ReviewEdits {
  const headings = new Map(edits.headings);
  if (patch === null) headings.delete(key);
  else {
    const merged: HeadingEdit = { ...headings.get(key), ...patch };
    const clean = Object.fromEntries(
      Object.entries(merged).filter(([, v]) => v !== undefined && v !== false),
    ) as HeadingEdit;
    if (Object.keys(clean).length === 0) headings.delete(key);
    else headings.set(key, clean);
  }
  return { ...edits, headings };
}

const count = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? "" : "s"}`;

const toggled = <T,>(set: ReadonlySet<T>, value: T, on: boolean): Set<T> => {
  const next = new Set(set);
  if (on) next.add(value);
  else next.delete(value);
  return next;
};

export function ContentsReview({
  doc,
  edits,
  onChange,
  reason,
  disabled = false,
  headingRef,
  headingEdits = true,
  about,
}: ContentsReviewProps) {
  const ids = useId();
  const tree = useMemo(() => reviewTree(doc, edits), [doc, edits]);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const [query, setQuery] = useState("");
  const [showHeadings, setShowHeadings] = useState(true);
  const sectionRef = useRef<HTMLElement>(null);
  // Undo: the edits before each change, with what the change was.
  const [history, setHistory] = useState<readonly { edits: ReviewEdits; message: string }[]>([]);
  useEffect(() => setHistory([]), [doc]);
  const isBook = tree.kind === "book";
  const isPdfBook = doc.kind === "pdf" && doc.asBook;
  const title = doc.kind === "pdf" ? doc.article.provenance.title : effectiveBookTitle(doc.book);

  /** Apply a change, announce it, and put focus where the reader can go
   * on: `focusId` names a control by its data-focus-id (a row's Edit
   * button is its key; an action is `key|action`). A row that moved in the
   * tree remounts, so focus is found again after the render. */
  const change = (next: ReviewEdits, message: string, focusId?: string) => {
    setHistory((h) => [...h.slice(-(UNDO_LIMIT - 1)), { edits, message }]);
    apply(next, message, focusId);
  };
  const undo = () => {
    const last = history[history.length - 1];
    if (last === undefined || disabled) return;
    setHistory(history.slice(0, -1));
    const focused = document.activeElement as HTMLElement | null;
    apply(last.edits, `Undone: ${last.message}`, focused?.dataset.focusId);
  };
  const apply = (next: ReviewEdits, message: string, focusId?: string) => {
    onChange(next);
    setAnnouncement(message);
    requestAnimationFrame(() => {
      if (focusId === undefined) return;
      const section = sectionRef.current;
      const target = section?.querySelector<HTMLElement>(
        `[data-focus-id="${CSS.escape(focusId)}"]`,
      );
      if (target && !(target as HTMLButtonElement).disabled) target.focus();
      else {
        const row = section?.querySelector<HTMLElement>(
          `[data-focus-id="${CSS.escape(focusId.split("|")[0]!)}"]`,
        );
        (row ?? section?.querySelector<HTMLElement>("h3"))?.focus();
      }
    });
  };

  const shown = (text: string, fallback: string) => (text.trim().length > 0 ? text : fallback);

  const editButton = (key: string, label: string) => (
    <button
      type="button"
      className="btn btn-quiet contents-review-edit"
      aria-expanded={openKey === key}
      aria-controls={`${ids}-panel-${key}`}
      aria-label={`Edit ${label}`}
      disabled={disabled}
      data-focus-id={key}
      data-row={key}
      aria-keyshortcuts={shortcuts.get(key)}
      onClick={() => setOpenKey(openKey === key ? null : key)}
    >
      Edit
    </button>
  );

  const chapterLabel = (c: ChapterRow) => shown(c.title, c.defaultTitle);

  /** Merge chapter `n` into the one before it; focus goes to `focusId`. */
  const mergeUp = (n: number, focusId: string) => {
    const chapter = tree.chapters[n]!;
    const previous = tree.chapters[n - 1]!;
    const block = chapter.startBlock!;
    setOpenKey(null);
    change(
      {
        ...edits,
        startsAdded: toggled(edits.startsAdded, block, false),
        startsRemoved: toggled(edits.startsRemoved, block, true),
      },
      `${chapterLabel(chapter)} is now part of ${chapterLabel(previous)}.`,
      focusId,
    );
  };
  const canMergeUp = (n: number): boolean => {
    const chapter = tree.chapters[n];
    return chapter !== undefined && chapter.canMerge && chapter.startBlock !== null && n > 0;
  };
  /** Focus after a quick merge: the chapter that came next, so the reader
   * can go on down the list; at the end, the chapter merged into. */
  const afterMerge = (n: number): string => tree.chapters[n + 1]?.key ?? tree.chapters[n - 1]!.key;

  const startChapter = (row: HeadingRow) => {
    setOpenKey(null);
    change(
      {
        ...edits,
        startsAdded: toggled(edits.startsAdded, row.block, true),
        startsRemoved: toggled(edits.startsRemoved, row.block, false),
      },
      `A chapter now starts at ${shown(row.text, row.originalText)}.`,
      `s${row.block}`,
    );
  };
  const startBlocks = new Set(tree.chapters.map((c) => c.startBlock));
  const canStart = (row: HeadingRow): boolean =>
    isPdfBook && row.canStartChapter && !startBlocks.has(row.block);

  // Every row's key → what a single key does on it.
  const rowActions = new Map<string, { merge?: number; start?: HeadingRow }>();
  tree.chapters.forEach((chapter, n) => {
    if (canMergeUp(n)) rowActions.set(chapter.key, { merge: n });
    for (const row of chapter.headings) if (canStart(row)) rowActions.set(row.key, { start: row });
  });
  const shortcuts = new Map<string, string>();
  for (const [key, action] of rowActions)
    shortcuts.set(key, action.merge !== undefined ? "M" : "S");

  const onTreeKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const target = e.target as HTMLElement;
    const key = target.dataset.row;
    if (key === undefined || disabled) return;
    const rows = [...(sectionRef.current?.querySelectorAll<HTMLElement>("[data-row]") ?? [])];
    const at = rows.indexOf(target);
    const go = (i: number) => {
      e.preventDefault();
      rows[Math.max(0, Math.min(rows.length - 1, i))]?.focus();
    };
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === "ArrowDown") return go(at + 1);
    if (e.key === "ArrowUp") return go(at - 1);
    if (e.key === "Home") return go(0);
    if (e.key === "End") return go(rows.length - 1);
    const action = rowActions.get(key);
    const letter = e.key.toLowerCase();
    if (letter === "m" && action?.merge !== undefined) {
      e.preventDefault();
      mergeUp(action.merge, afterMerge(action.merge));
    } else if (letter === "s" && action?.start !== undefined) {
      e.preventDefault();
      startChapter(action.start);
    }
  };

  const onSectionKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const target = e.target as HTMLElement;
    if (target.matches("input[type=text], textarea")) return; // native undo
    if (e.key.toLowerCase() === "z" && (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey) {
      if (history.length === 0) return;
      e.preventDefault();
      undo();
    }
  };

  function headingItem(node: Node): ReactNode {
    const { row } = node;
    const label = shown(row.text, row.originalText);
    const isStart = isPdfBook && tree.chapters.some((c) => c.startBlock === row.block);
    return (
      <li key={row.key} className={row.removed ? "is-removed" : undefined}>
        <div className="contents-review-row">
          <span className="contents-review-text">
            <span className="contents-review-title">{label}</span>
            <span className="contents-review-meta">
              {row.removed
                ? "Not in Contents"
                : [
                    levelName(row.level),
                    row.added ? "made a heading" : null,
                    row.text !== row.originalText && row.text.trim().length > 0 ? "renamed" : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
            </span>
          </span>
          {canStart(row) && (
            <button
              type="button"
              className="btn btn-quiet contents-review-quick"
              disabled={disabled}
              aria-label={`Start a chapter at ${label}`}
              aria-keyshortcuts="S"
              onClick={() => startChapter(row)}
            >
              Make chapter
            </button>
          )}
          {editButton(row.key, label)}
        </div>
        {openKey === row.key && (
          <div
            className="contents-review-panel"
            id={`${ids}-panel-${row.key}`}
            role="group"
            aria-label={`Edit ${label}`}
          >
            {headingEdits && !row.removed && (
              <>
                <label htmlFor={`${ids}-name-${row.key}`}>Heading text</label>
                <input
                  id={`${ids}-name-${row.key}`}
                  type="text"
                  autoComplete="off"
                  value={edits.headings.get(row.key)?.text ?? row.originalText}
                  disabled={disabled}
                  onChange={(e) => {
                    const text = e.target.value;
                    onChange(
                      withHeading(edits, row.key, {
                        text: text === row.originalText ? undefined : text,
                      }),
                    );
                  }}
                  onBlur={() => {
                    if (row.text !== row.originalText) {
                      setAnnouncement(`Heading renamed to ${shown(row.text, row.originalText)}.`);
                    }
                  }}
                />
              </>
            )}
            <div className="contents-review-actions">
              {headingEdits && !row.removed && (
                <>
                  <button
                    type="button"
                    className="btn btn-quiet"
                    disabled={disabled || row.level <= 2}
                    data-focus-id={`${row.key}|raise`}
                    onClick={() => {
                      const level = (row.level - 1) as HeadingLevel;
                      change(
                        withHeading(edits, row.key, {
                          level: level === row.originalLevel ? undefined : level,
                        }),
                        `${label} is now ${levelName(level)}.`,
                        `${row.key}|raise`,
                      );
                    }}
                  >
                    Raise level
                  </button>
                  <button
                    type="button"
                    className="btn btn-quiet"
                    disabled={disabled || row.level >= 6}
                    data-focus-id={`${row.key}|lower`}
                    onClick={() => {
                      const level = (row.level + 1) as HeadingLevel;
                      change(
                        withHeading(edits, row.key, {
                          level: level === row.originalLevel ? undefined : level,
                        }),
                        `${label} is now ${levelName(level)}.`,
                        `${row.key}|lower`,
                      );
                    }}
                  >
                    Lower level
                  </button>
                </>
              )}
              {!headingEdits ? null : row.added ? (
                <button
                  type="button"
                  className="btn btn-quiet"
                  disabled={disabled}
                  onClick={() => {
                    setOpenKey(null);
                    change(
                      withHeading(edits, row.key, null),
                      `${label} is a line again, not a heading.`,
                      "",
                    );
                  }}
                >
                  Make it a line again
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn-quiet"
                  disabled={disabled || (isStart && !row.removed)}
                  data-focus-id={`${row.key}|remove`}
                  aria-describedby={isStart && !row.removed ? `${ids}-start-${row.key}` : undefined}
                  onClick={() =>
                    change(
                      withHeading(edits, row.key, { removed: !row.removed }),
                      row.removed
                        ? `${label} is back in the Contents.`
                        : `${label} is out of the Contents. Its text stays in the reading.`,
                      `${row.key}|remove`,
                    )
                  }
                >
                  {row.removed ? "Put back in Contents" : "Remove from Contents"}
                </button>
              )}
              {canStart(row) && (
                <button
                  type="button"
                  className="btn btn-quiet"
                  disabled={disabled}
                  onClick={() => startChapter(row)}
                >
                  Start a chapter here
                </button>
              )}
            </div>
            {!headingEdits && !canStart(row) && (
              <p className="contents-review-note">
                Rename headings or change their levels in the correction view.
              </p>
            )}
            {headingEdits && isStart && !row.removed && (
              <p className="contents-review-note" id={`${ids}-start-${row.key}`}>
                A chapter starts here. Merge the chapter to take it out of the Contents.
              </p>
            )}
          </div>
        )}
        {node.children.length > 0 && <ul>{node.children.map(headingItem)}</ul>}
      </li>
    );
  }

  function chapterItem(chapter: ChapterRow, n: number): ReactNode {
    const label = shown(chapter.title, chapter.defaultTitle);
    const previous = tree.chapters[n - 1];
    return (
      <li key={chapter.key} className={chapter.leftOut ? "is-removed" : undefined}>
        <div className="contents-review-row contents-review-chapter">
          <span className="contents-review-text">
            <span className="contents-review-title">{label}</span>
            <span className="contents-review-meta">
              {chapter.leftOut
                ? "Left out of the book"
                : chapter.title !== chapter.defaultTitle
                  ? `Chapter · renamed from ${chapter.defaultTitle}`
                  : "Chapter"}
            </span>
          </span>
          {canMergeUp(n) && previous && (
            <button
              type="button"
              className="btn btn-quiet contents-review-quick"
              disabled={disabled}
              aria-label={`Merge ${label} into ${chapterLabel(previous)}`}
              aria-keyshortcuts="M"
              onClick={() => mergeUp(n, afterMerge(n))}
            >
              Merge up
            </button>
          )}
          {editButton(chapter.key, label)}
        </div>
        {openKey === chapter.key && (
          <div
            className="contents-review-panel"
            id={`${ids}-panel-${chapter.key}`}
            role="group"
            aria-label={`Edit ${label}`}
          >
            {!chapter.leftOut && (
              <>
                <label htmlFor={`${ids}-name-${chapter.key}`}>Chapter name</label>
                <input
                  id={`${ids}-name-${chapter.key}`}
                  type="text"
                  autoComplete="off"
                  value={edits.chapterTitles.get(chapter.key) ?? chapter.defaultTitle}
                  disabled={disabled}
                  onChange={(e) => {
                    const titles = new Map(edits.chapterTitles);
                    if (e.target.value === chapter.defaultTitle) titles.delete(chapter.key);
                    else titles.set(chapter.key, e.target.value);
                    onChange({ ...edits, chapterTitles: titles });
                  }}
                  onBlur={() => {
                    if (chapter.title !== chapter.defaultTitle) {
                      setAnnouncement(`Chapter renamed to ${label}.`);
                    }
                  }}
                />
              </>
            )}
            <div className="contents-review-actions">
              {canMergeUp(n) && previous && (
                <button
                  type="button"
                  className="btn btn-quiet"
                  disabled={disabled}
                  onClick={() => mergeUp(n, previous.key)}
                >
                  Merge into previous chapter
                </button>
              )}
              {chapter.canLeaveOut && (
                <button
                  type="button"
                  className="btn btn-quiet"
                  disabled={disabled}
                  data-focus-id={`${chapter.key}|leave`}
                  onClick={() =>
                    change(
                      { ...edits, leftOut: toggled(edits.leftOut, chapter.key, !chapter.leftOut) },
                      chapter.leftOut
                        ? `${label} is back in the book.`
                        : `${label} is left out. It won't be saved.`,
                      `${chapter.key}|leave`,
                    )
                  }
                >
                  {chapter.leftOut ? "Include in book" : "Leave out of book"}
                </button>
              )}
            </div>
            {!chapter.canLeaveOut && (
              <p className="contents-review-note">A book keeps at least one chapter.</p>
            )}
          </div>
        )}
        {showHeadings && chapter.headings.length > 0 && !chapter.leftOut && (
          <ul>{nest(chapter.headings).map(headingItem)}</ul>
        )}
      </li>
    );
  }

  const candidates = lineCandidates(doc, edits, query);

  return (
    <section
      className="contents-review"
      aria-labelledby={`${ids}-title`}
      ref={sectionRef}
      aria-describedby={`${ids}-about`}
      onKeyDown={onSectionKeyDown}
    >
      <h3 id={`${ids}-title`} tabIndex={-1} ref={headingRef}>
        Review contents
      </h3>
      <div id={`${ids}-about`} className="contents-review-about">
        {reason !== null && <p className="contents-review-reason">{reason}</p>}
        <p className="meta">
          {about ??
            `${title} will be added as ${isBook ? "a book" : "an article"}. Changes to headings are saved as corrections, so you can undo them later with Restore original.`}
        </p>
      </div>

      {isPdfBook && tree.levels.length > 1 && (
        <fieldset className="contents-review-levels" disabled={disabled}>
          <legend>Chapters from</legend>
          <div className="contents-review-segments">
            {tree.levels.map((level) => (
              <label key={level} className="contents-review-segment">
                <input
                  type="radio"
                  name={`${ids}-level`}
                  value={level}
                  checked={tree.level === level}
                  onChange={() =>
                    change(
                      {
                        ...edits,
                        level,
                        startsAdded: new Set(),
                        startsRemoved: new Set(),
                        chapterTitles: new Map(),
                        leftOut: new Set(),
                      },
                      `Chapters now start at outline ${CHAPTER_LEVEL_LABEL[level].toLowerCase()}.`,
                    )
                  }
                />
                <span>{CHAPTER_LEVEL_LABEL[level]}</span>
              </label>
            ))}
          </div>
        </fieldset>
      )}

      <div className="contents-review-toolbar">
        <p className="contents-review-count" aria-live="off">
          {isBook ? count(tree.chapters.filter((c) => !c.leftOut).length, "chapter") : null}
          {isBook ? " · " : null}
          {count(
            isBook
              ? tree.chapters.reduce((n, c) => n + c.headings.length, 0)
              : tree.headings.length,
            "heading",
          )}
        </p>
        {isBook && (
          <label className="contents-review-toggle">
            <input
              type="checkbox"
              checked={showHeadings}
              onChange={(e) => setShowHeadings(e.target.checked)}
            />
            Show headings inside chapters
          </label>
        )}
        <button
          type="button"
          className="btn btn-quiet"
          disabled={disabled || history.length === 0}
          aria-keyshortcuts={isMac() ? "Meta+Z" : "Control+Z"}
          aria-describedby={`${ids}-keys`}
          onClick={undo}
        >
          Undo
        </button>
        <p className="contents-review-keys meta" id={`${ids}-keys`}>
          On a row: ↑ ↓ move
          {isPdfBook
            ? ", M merges a chapter into the one before, S starts a chapter at a heading"
            : ""}
          . {isMac() ? "⌘Z" : "Ctrl+Z"} undoes.
        </p>
      </div>

      {isBook ? (
        <ol className="contents-review-tree" aria-label="Chapters" onKeyDown={onTreeKeyDown}>
          {tree.chapters.map(chapterItem)}
        </ol>
      ) : tree.headings.length > 0 ? (
        <ul className="contents-review-tree" aria-label="Contents" onKeyDown={onTreeKeyDown}>
          {nest(tree.headings).map(headingItem)}
        </ul>
      ) : (
        <p className="meta">No headings were found. Turn a line into a heading below.</p>
      )}

      {headingEdits && (
        <details className="contents-review-lines">
          <summary>Turn a line into a heading</summary>
          <label htmlFor={`${ids}-find`}>Find a line</label>
          <input
            id={`${ids}-find`}
            type="text"
            autoComplete="off"
            value={query}
            disabled={disabled}
            aria-describedby={`${ids}-find-help`}
            onChange={(e) => setQuery(e.target.value)}
          />
          <p className="meta" id={`${ids}-find-help`}>
            Type words from a short line, such as a title the PDF printed as plain text.
          </p>
          {query.trim().length > 0 && candidates.length === 0 && (
            <p className="meta">No short line has those words.</p>
          )}
          {candidates.length > 0 && (
            <ul className="contents-review-candidates" aria-label="Lines found">
              {candidates.map((line) => {
                const key = blockKey(line.doc, line.block);
                return (
                  <li key={key} className="contents-review-row">
                    <span className="contents-review-title">{line.text}</span>
                    <button
                      type="button"
                      className="btn btn-quiet"
                      disabled={disabled}
                      aria-label={`Make “${line.text}” a heading`}
                      onClick={() => {
                        setQuery("");
                        change(
                          withHeading(edits, key, { added: true, level: 2 }),
                          `${line.text} is now a heading at Level 1.`,
                          key,
                        );
                      }}
                    >
                      Make heading
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </details>
      )}
      <StatusRegion className="contents-review-status">{announcement}</StatusRegion>
    </section>
  );
}
