// src/portability/manifest.ts
// Plan 09-01 Task 3 — the D9-03 deterministic SHA-256 integrity manifest.
// manifest.json carries one SHA-256 hex digest per record block; the
// importer recomputes and refuses the bundle on any mismatch (the atomic
// transaction never starts). The manifest is a corruption/tampering
// DETECTION surface, not a security boundary (no encryption/signing —
// deferred to v3 alongside accounts).
//
// Hashing uses the Web Crypto platform primitive ONLY (V6 — never
// hand-roll); the crypto.subtle call + hex encoding copy the
// server/safeFetch.ts L91-99 precedent exactly. NOTE: no "sha256:" prefix
// here — that prefix is the Provenance/originalHtmlHash convention, not
// the manifest's.
import type { ExportBundle } from "./bundle";

/** SHA-256 hex digest of `bytes` via Web Crypto (server/safeFetch.ts
 * precedent; no algorithm prefix — see module header). The ArrayBuffer
 * backing is part of the signature: BufferSource requires an
 * ArrayBuffer-backed view, and TextEncoder.encode() (the sole producer of
 * hashed bytes on both export and import sides) yields exactly that. */
export async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  const view = new Uint8Array(digest);
  let hex = "";
  for (const b of view) hex += b.toString(16).padStart(2, "0");
  return hex;
}

export type Manifest = {
  algorithm: "sha256";
  blocks: Record<
    | "articles"
    | "highlights"
    | "notes"
    | "articleNotes"
    | "locations"
    | "preferences"
    | "assets"
    | "readingSessions"
    | "subscriptions"
    | "starterRemoved"
    | "collections"
    | "completions"
    | "collectionActiveEntries"
    | "corrections"
    | "keptFiles"
    | "libraryName"
    | "bookmarks",
    string
  >;
};

// ── DETERMINISM CONTRACT (load-bearing — RESEARCH Pitfall 2 / A4) ────────────
// BOTH export and import hash JSON.stringify of the Zod-parsed block —
// never raw file bytes, never the pre-parse object. Zod constructs output
// keys in schema order on both sides, and JSON round-trips preserve
// string-key insertion order, so the hashed byte stream is a function of
// the schema alone. Hashing anything else (exporter-object order vs
// parse-order) would false-positive a valid bundle as "corrupted".
//
// Phase 20 (Plan 20-05): the `assets` block hashes
// JSON.stringify(bundle.assets ?? []) — the metadata array ONLY (raw bytes
// ride the zip and carry their own per-asset sha256 inside that array).
// v1/v2/v3 claimed manifests predate the key: validateBundle reads an
// absent claimed assets key as the empty-array hash so old bundles never
// false-positive as corrupted (a v4 bundle with actual assets still
// mismatches — tampering stays detected).
//
// Issue #37: the `readingSessions` block joins on the same shape —
// JSON.stringify(bundle.readingSessions ?? []); v1..v4 claimed manifests
// predate the key and are read as the empty-array hash (the assets
// precedent).
//
// Issue #121: the `subscriptions` block joins on the same shape —
// JSON.stringify(bundle.subscriptions ?? []); v1..v5 claimed manifests
// predate the key and are read as the empty-array hash (the
// readingSessions precedent).
//
// Issue #211: the `articleNotes` block joins on the same shape —
// JSON.stringify(bundle.articleNotes ?? []); v1..v7 claimed manifests
// predate the key and are read as the empty-array hash (the
// subscriptions precedent).
//
// Issue #248: the `collections`, `completions`, and
// `collectionActiveEntries` blocks join on the same shape —
// JSON.stringify(bundle.collections ?? []) and twins; v1..v9 claimed
// manifests predate the keys and are read as the empty-array hash (the
// articleNotes precedent).
//
// Issue #77: the `corrections` block joins on the same shape —
// JSON.stringify(bundle.corrections ?? []); v1..v11 claimed manifests
// predate the key and are read as the empty-array hash (the collections
// precedent).
//
// Issue #234: the `keptFiles` block joins on the same shape —
// JSON.stringify(bundle.keptFiles ?? []), the metadata array only (the PDF
// bytes ride the zip with their own sha256); v1..v17 claimed manifests
// predate the key and are read as the empty-array hash.
//
// Issue #243: the `libraryName` block hashes
// JSON.stringify(bundle.libraryName ?? []) — the empty-array hash stands for
// an unnamed library; v1..v18 claimed manifests predate the key and are read
// as the empty-array hash (the corrections precedent).
//
// Bookmarks: JSON.stringify(bundle.bookmarks ?? []); v1..v20 claimed manifests
// predate the key and are read as the empty-array hash.

/** The hash of an ABSENT block — `sha256("[]")`, the single derivation
 * both fallbacks share: computeManifest's `block ?? []` arms and
 * validateBundle's absent-claimed-key shim for bundles exported before a
 * block existed (assets since 20-05, readingSessions since issue #37,
 * subscriptions since issue #121). The known-answer test in manifest.test.ts
 * pins the value independently. */
export async function emptyBlockHash(): Promise<string> {
  return await sha256Hex(new TextEncoder().encode(JSON.stringify([])));
}

export async function computeManifest(bundle: ExportBundle): Promise<Manifest> {
  const entry = async (block: unknown): Promise<string> =>
    await sha256Hex(new TextEncoder().encode(JSON.stringify(block)));
  return {
    algorithm: "sha256",
    blocks: {
      articles: await entry(bundle.articles),
      highlights: await entry(bundle.highlights),
      notes: await entry(bundle.notes),
      articleNotes: await entry(bundle.articleNotes ?? []),
      locations: await entry(bundle.locations),
      preferences: await entry(bundle.preferences),
      assets: await entry(bundle.assets ?? []),
      readingSessions: await entry(bundle.readingSessions ?? []),
      subscriptions: await entry(bundle.subscriptions ?? []),
      starterRemoved: await entry(bundle.starterRemoved ?? []),
      collections: await entry(bundle.collections ?? []),
      completions: await entry(bundle.completions ?? []),
      collectionActiveEntries: await entry(bundle.collectionActiveEntries ?? []),
      corrections: await entry(bundle.corrections ?? []),
      keptFiles: await entry(bundle.keptFiles ?? []),
      libraryName: await entry(bundle.libraryName ?? []),
      bookmarks: await entry(bundle.bookmarks ?? []),
    },
  };
}
