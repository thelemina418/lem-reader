// src/reader/EmbedTranscriptNotice.tsx
// Issue #88 (spec #81) — the reader half of "Add transcript to library" on
// a YouTube embed card: the action's state, and the visible status region
// that reports it. Not a modal and not part of the article flow: a fixed
// notice at the foot of the reader, so neither the scroll position nor the
// current page moves while it reports progress, success (with an open
// link), "Already in your library" (with an open link), or a calm failure.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { CanonicalArticle } from "../content/schema";
import type { EmbedCard } from "../content/embedCard";
import type { EmbedCardActions } from "../content/render/EmbedCardActionsContext";
import {
  addCardTranscript,
  libraryArticleIdForVideo,
  transcriptVideoIdForCard,
} from "../content/embedTranscriptAction";
import { invalidateLibrarySnapshot } from "../ingestion/library/librarySnapshotBus";
import { StatusRegion } from "../ui/StatusRegion";

export type EmbedTranscriptNoticeState =
  | { kind: "progress" }
  | { kind: "added"; articleId: string }
  | { kind: "already"; articleId?: string }
  | { kind: "failed"; message: string };

export const TRANSCRIPT_PROGRESS = "Adding the transcript to your library…";
export const TRANSCRIPT_ADDED = "Transcript added to your library.";
export const TRANSCRIPT_ALREADY = "Already in your library.";

/**
 * The action's state machine. `articles` is the library snapshot the reader
 * already holds (the pre-press already-in-library check needs no request).
 * The notice clears when the reader moves to another article.
 */
export function useEmbedTranscriptAction(
  articles: readonly CanonicalArticle[] | undefined,
  currentArticleId: string,
): {
  actions: EmbedCardActions;
  notice: EmbedTranscriptNoticeState | null;
  dismiss: () => void;
} {
  const [notice, setNotice] = useState<EmbedTranscriptNoticeState | null>(null);
  const inFlightRef = useRef(false);
  const articlesRef = useRef(articles);
  articlesRef.current = articles;
  const generationRef = useRef(0);

  useEffect(() => {
    generationRef.current += 1;
    setNotice(null);
  }, [currentArticleId]);

  const addTranscript = useCallback((card: EmbedCard) => {
    const videoId = transcriptVideoIdForCard(card);
    if (videoId === null || inFlightRef.current) return;
    const existing = libraryArticleIdForVideo(articlesRef.current ?? [], videoId);
    if (existing !== undefined) {
      setNotice({ kind: "already", articleId: existing });
      return;
    }
    inFlightRef.current = true;
    const generation = generationRef.current;
    setNotice({ kind: "progress" });
    void addCardTranscript(card).then((outcome) => {
      inFlightRef.current = false;
      if (outcome.outcome !== "failed") invalidateLibrarySnapshot();
      // The reader left this article meanwhile: the save stands, the
      // stale notice does not.
      if (generation !== generationRef.current) return;
      if (outcome.outcome === "added") {
        setNotice({ kind: "added", articleId: outcome.articleId });
      } else if (outcome.outcome === "already-in-library") {
        setNotice(
          outcome.articleId !== undefined
            ? { kind: "already", articleId: outcome.articleId }
            : { kind: "already" },
        );
      } else {
        setNotice({ kind: "failed", message: outcome.message });
      }
    });
  }, []);

  const actions = useMemo(() => ({ addTranscript }), [addTranscript]);
  const dismiss = useCallback(() => setNotice(null), []);
  return { actions, notice, dismiss };
}

/** The visible status region. Always mounted (a live region must exist
 * before its text changes); idle, it is empty and takes no space. */
export function EmbedTranscriptNotice({
  notice,
  onDismiss,
  children,
}: {
  notice: EmbedTranscriptNoticeState | null;
  onDismiss: () => void;
  /** Other reader notices stacked in the same fixed column (#124). */
  children?: ReactNode;
}) {
  return (
    <div className="transcript-notice">
      {/* Idle collapse is CSS ([data-idle]), never `hidden` or an unmount:
          the live region stays in the accessibility tree. */}
      <div className="transcript-notice-card" data-idle={notice === null ? "" : undefined}>
        <StatusRegion className="transcript-notice-status">
          {notice === null ? null : <NoticeText notice={notice} />}
        </StatusRegion>
        {notice !== null && notice.kind !== "progress" ? (
          <button type="button" className="btn btn-quiet" onClick={onDismiss}>
            Dismiss
          </button>
        ) : null}
      </div>
      {children}
    </div>
  );
}

function NoticeText({ notice }: { notice: EmbedTranscriptNoticeState }) {
  switch (notice.kind) {
    case "progress":
      return <p>{TRANSCRIPT_PROGRESS}</p>;
    case "added":
      return (
        <p>
          {TRANSCRIPT_ADDED} <a href={`#/article/${notice.articleId}`}>Open the transcript</a>
        </p>
      );
    case "already":
      return (
        <p>
          {TRANSCRIPT_ALREADY}{" "}
          {notice.articleId !== undefined ? (
            <a href={`#/article/${notice.articleId}`}>Open the transcript</a>
          ) : null}
        </p>
      );
    case "failed":
      return <p>{notice.message}</p>;
  }
}
