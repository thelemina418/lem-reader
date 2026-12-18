// src/routes/legacyHash.ts
// Destination renames keep old links working: a legacy destination hash is
// rewritten (replaceState, never a new history entry) to its canonical form.

/**
 * The canonical form of a legacy destination hash, or null when the hash is
 * already canonical (or not a destination alias). The Notebook's former
 * names (#/annotations, #/highlights, #/review) keep their query; the
 * Feed's former #/discover is a closed literal. The retired library views
 * #/unread and #/in-progress (issue #240) land on Unfinished, #/.
 */
export function canonicalLegacyHash(hash: string): string | null {
  if (hash === "#/discover") return "#/feed";
  if (hash === "#/unread" || hash === "#/in-progress") return "#/";
  const legacy = /^#\/(?:annotations|highlights|review)((?:\?.*)?)$/.exec(hash);
  return legacy ? `#/notebook${legacy[1]}` : null;
}
