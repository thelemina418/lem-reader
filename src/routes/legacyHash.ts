// src/routes/legacyHash.ts
// Destination renames keep old links working: a legacy destination hash is
// rewritten (replaceState, never a new history entry) to its canonical form.

/**
 * The canonical form of a legacy destination hash, or null when the hash is
 * already canonical (or not a destination alias). The Notebook's former
 * names (#/annotations, #/highlights, #/review) keep their query; the
 * Feed's former #/discover is a closed literal.
 */
export function canonicalLegacyHash(hash: string): string | null {
  if (hash === "#/discover") return "#/feed";
  const legacy = /^#\/(?:annotations|highlights|review)((?:\?.*)?)$/.exec(hash);
  return legacy ? `#/notebook${legacy[1]}` : null;
}
