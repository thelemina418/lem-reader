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
//   - While a fresh classification completes, the previous one stays on
//     screen — the snapshot's own stale-while-revalidate rule (a reload never
//     rewinds the panel to empty). Before any classification has settled the
//     hook reports `classified: null`; the view treats that as still loading.
import { useEffect, useMemo, useRef, useState } from "react";
import type { ArticleNote } from "../../persistence/articleNotesStore";
import type { CanonicalArticle, HighlightRecord, NoteRecord } from "../../content/schema";
import { classifyReviewEntriesInSteps, type ClassifiedReview } from "./reviewFilter";

/** Time budget per main-thread slice (ms) — well under the 50 ms long-task
 * line, leaving room for React's own work in the same task. */
const DEFAULT_SLICE_MS = 12;

type Steps = Generator<void, ClassifiedReview, void>;

interface Job {
  readonly steps: Steps;
  /** Set when the in-render first slice finished the whole job. */
  readonly result: ClassifiedReview | null;
}

/** Advance the job for up to `budgetMs` (at least one step). */
function runSlice(steps: Steps, budgetMs: number): ClassifiedReview | null {
  const deadline = performance.now() + budgetMs;
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
    if (performance.now() >= deadline) return null;
  }
}

/** Queue `run` as a fresh macrotask without setTimeout's nested-timer clamp. */
function scheduleTask(run: () => void): () => void {
  if (typeof MessageChannel === "undefined") {
    const id = setTimeout(run, 0);
    return () => clearTimeout(id);
  }
  const channel = new MessageChannel();
  channel.port1.onmessage = () => {
    channel.port1.close();
    run();
  };
  channel.port2.postMessage(null);
  return () => channel.port1.close();
}

export function useClassifiedReview(
  articles: readonly CanonicalArticle[],
  highlights: readonly HighlightRecord[],
  notes: readonly NoteRecord[],
  articleNotes: readonly ArticleNote[],
  options?: { readonly sliceMs?: number },
): { classified: ClassifiedReview | null; pending: boolean } {
  const sliceMs = options?.sliceMs ?? DEFAULT_SLICE_MS;
  const job = useMemo<Job>(() => {
    const steps = classifyReviewEntriesInSteps(articles, highlights, notes, articleNotes);
    return { steps, result: runSlice(steps, sliceMs) };
  }, [articles, highlights, notes, articleNotes, sliceMs]);

  // The most recently SETTLED classification and the job it came from. A
  // job finished in render needs no state (and must not set any: rows that
  // change identity on every render would otherwise re-render forever); it
  // is only remembered as the fallback for a later job still in progress.
  const lastSettled = useRef<{ job: Job; classified: ClassifiedReview } | null>(null);
  // Bumped when a background job finishes, to re-render with its result.
  const [, setBackgroundDone] = useState<Job | null>(null);

  useEffect(() => {
    if (job.result !== null) {
      lastSettled.current = { job, classified: job.result };
      return;
    }
    if (lastSettled.current?.job === job) return;
    let cancel = () => {};
    const run = () => {
      const result = runSlice(job.steps, sliceMs);
      if (result === null) {
        cancel = scheduleTask(run);
        return;
      }
      lastSettled.current = { job, classified: result };
      setBackgroundDone(job);
    };
    cancel = scheduleTask(run);
    return () => cancel();
  }, [job, sliceMs]);

  // The ref holds a settled, immutable value; reading it in render only
  // chooses what to show while a newer job is still running.
  const settled = lastSettled.current;
  const current = job.result ?? (settled?.job === job ? settled.classified : null);
  return {
    classified: current ?? settled?.classified ?? null,
    pending: current === null,
  };
}
