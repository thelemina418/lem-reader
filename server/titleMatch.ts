// server/titleMatch.ts
// The ONE home of the D11-09 fuzzy-title algebra, shared by every consumer
// that needs a case/separator-insensitive title comparison key:
//   - ingest.ts consumeDuplicatedTitle (the PDF filename-fallback doubled-
//     title consume — D11-09),
//   - transcriptToBlocks.ts restatesVideoTitle (the #39 duplicate-0:00
//     chapter edge rule — decision #26 rule 3).
// Forked normalizers here would drift (one side learns a new separator, the
// other doesn't) and the two rules would silently disagree about what
// "the same title" means — hence one exported key function.
//
// Pure string algebra — no DOM, no I/O.

// Issue #208 — the algebra lives in src/content/titleMatch.ts so the
// browser-side PDF book split (a chapter's own title heading) compares titles
// by the same key. Re-exported for the server consumers above.
export { normalizeForTitleMatch } from "../src/content/titleMatch";
