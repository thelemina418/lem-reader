// src/ingestion/library/BookCover.tsx
// Issue #207 (CONTEXT.md "Cover") — the picture that stands for a book.
// The cover the book declared, read from the book's own stored asset (an
// object URL over the local Blob — never fetched from the web), or, when
// there is none, a typeset cover: the title and author set on a plain
// surface in the theme's colours. A cover that fails to load falls back to
// the typeset cover, so a broken image is never shown.
//
// The cover is decorative beside the title the reader can always read as
// text (below the tile, or the book page's h1): the image has empty alt
// text and the typeset cover is hidden from assistive technology, so a
// link wrapping a cover is named by its title alone.
import { useEffect, useState } from "react";
import type { Book } from "../../content/schema";
import { effectiveBookAuthor, effectiveBookTitle } from "./effectiveMetadata";
import { bulkGetAssets } from "../../persistence/assetsStore";

/** What a cover shows: the stored image, the typeset cover, or (briefly,
 * while the local read settles) nothing yet. */
export type CoverKind = "image" | "typeset" | "pending";

type CoverState =
  { kind: "none" } | { kind: "pending" } | { kind: "image"; url: string } | { kind: "failed" };

/**
 * useBookCoverUrl — the book's stored cover as an object URL, revoked on
 * unmount or when the cover changes. "none" when the book names no cover;
 * "failed" when its asset row is missing, corrupt, or unreadable.
 */
export function useBookCoverUrl(bookId: string, coverAssetId: string | undefined): CoverState {
  const [state, setState] = useState<CoverState>(
    coverAssetId === undefined ? { kind: "none" } : { kind: "pending" },
  );
  useEffect(() => {
    if (coverAssetId === undefined) {
      setState({ kind: "none" });
      return;
    }
    let cancelled = false;
    let url: string | null = null;
    setState({ kind: "pending" });
    void bulkGetAssets(bookId, [coverAssetId])
      .then((result) => {
        if (cancelled) return;
        const row = result.ok ? result.assets[0] : undefined;
        if (row === undefined) {
          setState({ kind: "failed" });
          return;
        }
        url = URL.createObjectURL(row.data);
        setState({ kind: "image", url });
      })
      .catch(() => {
        if (!cancelled) setState({ kind: "failed" });
      });
    return () => {
      cancelled = true;
      if (url !== null) URL.revokeObjectURL(url);
    };
  }, [bookId, coverAssetId]);
  return state;
}

/** The typeset cover: title and author on a plain surface. */
export function TypesetCover({ title, author }: { title: string; author: string | undefined }) {
  return (
    <span className="book-cover book-cover-typeset" aria-hidden="true">
      <span className="book-cover-typeset-frame">
        <span className="book-cover-typeset-title">{title}</span>
        {author !== undefined && <span className="book-cover-typeset-author">{author}</span>}
      </span>
    </span>
  );
}

export interface BookCoverProps {
  book: Pick<Book, "id" | "title" | "authors" | "coverAssetId" | "readerTitle" | "readerAuthor">;
  /** "tile" on the shelf, "large" on the book page. */
  size?: "tile" | "large";
  /** Told what the cover shows whenever that changes (the book page shows
   * its reprocess hint under a typeset cover). */
  onKindChange?: (kind: CoverKind) => void;
}

export function BookCover({ book, size = "tile", onKindChange }: BookCoverProps) {
  const cover = useBookCoverUrl(book.id, book.coverAssetId);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const kind = coverKind(cover, failedUrl);
  useEffect(() => {
    onKindChange?.(kind);
  }, [kind, onKindChange]);
  const sizeClass = size === "large" ? "book-cover-large" : "book-cover-tile";
  let body;
  if (cover.kind === "pending") {
    // The stored cover is a local read away: hold its place quietly rather
    // than flash the typeset cover first.
    body = <span className="book-cover book-cover-pending" aria-hidden="true" />;
  } else if (cover.kind === "image" && failedUrl !== cover.url) {
    body = (
      <span className="book-cover book-cover-image">
        <img
          src={cover.url}
          alt=""
          decoding="async"
          draggable={false}
          onError={() => setFailedUrl(cover.url)}
        />
      </span>
    );
  } else {
    body = <TypesetCover title={effectiveBookTitle(book)} author={effectiveBookAuthor(book)} />;
  }
  return (
    <span className={`book-cover-box ${sizeClass}`} data-cover={kind}>
      {body}
    </span>
  );
}

function coverKind(cover: CoverState, failedUrl: string | null): CoverKind {
  if (cover.kind === "image") return failedUrl === cover.url ? "typeset" : "image";
  if (cover.kind === "pending") return "pending";
  return "typeset";
}
