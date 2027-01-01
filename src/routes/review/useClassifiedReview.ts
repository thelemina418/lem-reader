// src/routes/review/useClassifiedReview.ts
// Issue #102 — the Annotations destination's CLASSIFY half
// (classifyReviewEntries: one quote resolution per highlight), computed once
// per set of snapshot rows and never as one long main-thread task.
//
//   - Keyed by the rows' identities: a snapshot load hands fresh arrays (every
//     curation commit invalidates the snapshot), so a commit always gets a
//     fresh classification; an unrelated re-render (a keystroke, a dialog)
//     reuses the settled one.
//   - The first slice runs during render, so a typical library is classified
//     before its first paint exactly as before. A library that does not fit
//     one slice continues in short background tasks (a few ms each) and the
//     page stays responsive meanwhile.
//   - A reload (every curation commit) reuses the last settled
//     classification for each unchanged row (classifyReviewEntriesInSteps'
//     `previous`), so it normally completes in the in-render slice: the
//     fresh rows are on screen in the same render as the fresh snapshot.
//   - Should a reload still spill past the slice (new anchors on a long
//     article), the hook shows the job's progress — fresh rows already
//     classified — and `pending`; never the previous classification, so a
//     removed or edited row is never shown as current (spec #100). Before
//     any classification has settled the hook reports `classified: null`;
//     the view treats that as still loading.
//   - The last settled classification outlives the mount (the session
//     classification): coming back to the Notebook reuses it exactly as a
//     reload does, so only rows whose anchor or article text changed are
//     resolved again.
//   - A first classification (nothing to reuse) resolves the rows the
//     reader will see first (`resolveFirst`) ahead of the rest, and shows
//     them — fully classified — as soon as they are, with `pending` while
//     the rest resolve.
import { useEffect, useMemo, useRef, useState } from "react";
import type { ArticleNote } from "../../persistence/articleNotesStore";
import type { CanonicalArticle, HighlightRecord, NoteRecord } from "../../content/schema";
import {
  classifyReviewEntriesInSteps,
  type ClassificationProgress,
  type ClassifiedReview,
} from "./reviewFilter";
import { onForgetSession } from "../../ui/sessionMemory";

// The session classification (see the header). Module state: it belongs to
// the page session, not to any one Notebook visit.
let sessionClassified: ClassifiedReview | null = null;

onForgetSession(() => {
  sessionClassified = null;
});

/** Time budget per main-thread slice (ms) — well under the 50 ms long-task
 * line, leaving room for React's own work in the same task. */
const DEFAULT_SLICE_MS = 12;

type Steps = Generator<ClassificationProgress, ClassifiedReview, void>;

interface Job {
  readonly steps: Steps;
  /** Set when the in-render first slice finished the whole job. */
  readonly result: ClassifiedReview | null;
  /** A reload's fresh rows classified by the end of the in-render slice —
   * shown while the job finishes (null on the first classification, which
   * shows the loading copy instead). */
  readonly progress: ClassifiedReview | null;
  /** Set (by the job itself) once a first classification's first rows are
   * resolved (see FirstRows). */
  readonly firstRows: { resolved: boolean };
}

/** Advance the job for up to `budgetMs` (at least one step). */
function runSlice(
  steps: Steps,
  budgetMs: number,
): { done: true; value: ClassifiedReview } | { done: false; value: ClassificationProgress } {
  const deadline = performance.now() + budgetMs;
  for (;;) {
    const step = steps.next();
    if (step.done) return { done: true, value: step.value };
    if (performance.now() >= deadline) return { done: false, value: step.value };
  }
}

/** Queue `run` as a fresh macrotask without setTimeout's nested-timer clamp. */
function scheduleTask(run: () => void): () => void {
  if (typeof MessageChannel === "undefined") {
    const id = setTimeout(run, 0);
    return () => clearTimeout(id);
  }
  // Closing the port is not enough to cancel: Firefox can still deliver a
  // message already queued, so the flag is what stops a cancelled run.
  let cancelled = false;
  const channel = new MessageChannel();
  channel.port1.onmessage = () => {
    channel.port1.close();
    if (!cancelled) run();
  };
  channel.port2.postMessage(null);
  return () => {
    cancelled = true;
    channel.port1.close();
  };
}

export function useClassifiedReview(
  articles: readonly CanonicalArticle[],
  highlights: readonly HighlightRecord[],
  notes: readonly NoteRecord[],
  articleNotes: readonly ArticleNote[],
  options?: {
    readonly sliceMs?: number;
    /** The highlight ids of the rows the reader will see first, given a
     * provisional classification (FirstRows.pick); null shows nothing
     * before the whole classification settles. Read when a first
     * classification starts — it never restarts one. */
    readonly resolveFirst?: (provisional: ClassifiedReview) => readonly string[] | null;
  },
): { classified: ClassifiedReview | null; pending: boolean } {
  const sliceMs = options?.sliceMs ?? DEFAULT_SLICE_MS;
  const resolveFirstRef = useRef(options?.resolveFirst);
  resolveFirstRef.current = options?.resolveFirst;
  // The most recently SETTLED classification and the job it came from. A
  // job finished in render needs no state (and must not set any: rows that
  // change identity on every render would otherwise re-render forever); it
  // is only remembered as the base a later job reuses unchanged rows from.
  const lastSettled = useRef<{ job: Job; classified: ClassifiedReview } | null>(null);
  const job = useMemo<Job>(() => {
    // The ref holds a settled, immutable value; the job only READS it, to
    // reuse unchanged rows' results (content-checked, never by identity).
    // An empty classification (the placeholder snapshot before the first
    // load, or a library with no annotations yet) is no basis: the first
    // real classification is a first open, shown with the loading copy.
    const settled = lastSettled.current?.classified ?? sessionClassified;
    const previous = settled !== null && settled.entries.length > 0 ? settled : null;
    const resolveFirst = resolveFirstRef.current;
    const firstRows = { resolved: false };
    const steps = classifyReviewEntriesInSteps(
      articles,
      highlights,
      notes,
      articleNotes,
      previous,
      previous === null && resolveFirst !== undefined
        ? {
            pick: resolveFirst,
            onResolved: () => {
              firstRows.resolved = true;
            },
          }
        : undefined,
    );
    const first = runSlice(steps, sliceMs);
    if (first.done) return { steps, result: first.value, progress: null, firstRows };
    const early = previous !== null || firstRows.resolved;
    return { steps, result: null, progress: early ? first.value() : null, firstRows };
  }, [articles, highlights, notes, articleNotes, sliceMs]);
  // Bumped when a background job finishes, to re-render with its result.
  const [, setBackgroundDone] = useState<Job | null>(null);
  // A first classification's first rows, once resolved: shown while the
  // rest resolve (one re-render, not one per slice).
  const [firstRowsView, setFirstRowsView] = useState<{
    job: Job;
    progress: ClassifiedReview;
  } | null>(null);

  useEffect(() => {
    if (job.result !== null) {
      lastSettled.current = { job, classified: job.result };
      sessionClassified = job.result;
      return;
    }
    if (lastSettled.current?.job === job) return;
    let cancel = () => {};
    let firstRowsShown = job.progress !== null;
    const run = () => {
      // A job's steps run once: a finished generator would hand back
      // `undefined` as its result.
      if (lastSettled.current?.job === job) return;
      const slice = runSlice(job.steps, sliceMs);
      if (!slice.done) {
        if (!firstRowsShown && job.firstRows.resolved) {
          firstRowsShown = true;
          setFirstRowsView({ job, progress: slice.value() });
        }
        cancel = scheduleTask(run);
        return;
      }
      lastSettled.current = { job, classified: slice.value };
      sessionClassified = slice.value;
      setBackgroundDone(job);
    };
    cancel = scheduleTask(run);
    return () => cancel();
  }, [job, sliceMs]);

  // Reading the settled ref in render only picks up a background job's
  // result (the state bump above re-renders for it).
  const settled = lastSettled.current;
  const current = job.result ?? (settled?.job === job ? settled.classified : null);
  const early = job.progress ?? (firstRowsView?.job === job ? firstRowsView.progress : null);
  return { classified: current ?? early, pending: current === null };
}
