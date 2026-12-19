# PDFs are capped at 100 MB

Printed pages (ADR 0027, printed pages keep the PDF beside its text) is for documents whose design is part of the reading, such as magazines, and magazine issues are commonly 20–100 MB. A 10 MB cap turned most of them away. Staging large uploads in private Blob storage (ADR 0026) had already removed the host's request-body limit, so the cap had become a choice rather than a constraint. We decided that **a PDF may be up to 100 MB**, one cap whether or not printed pages keeps the file, enforced everywhere from one constant (`PDF_MAX_BYTES`): the Add dialog, reprocessing, the repair panel, the upload token, the server's checks, and import. A PDF over the cap is refused as `pdf-too-large` with its size and the limit named ("This PDF is 140 MB; the limit is 100 MB.").

The server receives the whole file whether or not it is kept, so the cost of extracting it is the same either way; a second, higher cap for kept files would only have added copy and confusion. Extraction time follows page count, not bytes (`PDF_MAX_PAGES` still bounds it), so the real cost of large files is memory. Staged uploads were converted back to base64 on the server so they could reuse the direct path. They now reach extraction as bytes: both upload paths meet at one bytes entry, pdf.js takes those bytes without another copy, and the document id still hashes the file's base64 text, computed in pieces so the whole string is never held, so no existing id moves. Measured with `scripts/measure-ingest-memory.ts`, a 100 MB PDF through the staged path raised peak RSS by 480 MB (4.8× the file) before and by about 240 MB (2.4×) after. The ingest function's memory is set to 2048 MB in `vercel.json` (`functions["api/ingest.js"].memory`) rather than left to the platform default, because one function instance can serve several requests at once. JSON holds no comments, so this ADR is that setting's note: it is sized against `PDF_MAX_BYTES`, and the two change together.

## Considered options

- **50 MB** (rejected): safer for memory, but it still turns away the larger magazine issues this is for.
- **200 MB** (rejected): too close to the function's memory with two requests sharing an instance, and heavier than browsers comfortably hold for printed pages.
- **A higher cap only for PDFs kept for printed pages** (rejected): the server does the same work for both, and the kept files are the ones that use local storage, so the split pointed the wrong way.
- **Raise the EPUB cap too** (deferred): EPUBs take a different path (unzip, per-entry caps), and the need here is magazines. EPUB stays at 10 MB until a reader needs more. Staged EPUBs also reach the pipeline as bytes now, since they share the staged read.

## Consequences

- An export bundle holding a kept PDF over 10 MB can't be imported by a build from before this change. Keepbook is a hosted app, so that means a stale tab or an offline copy, and reloading fixes it. A build that meets a kept PDF over its cap refuses the bundle, as import refuses any bad kept-file entry, but reports it as a file larger than this version accepts and asks for a reload, never as corruption.
- Kept PDFs can now use up to 100 MB each of browser storage. There's no check before saving: a full store is caught when the write fails, rolled back, and reported calmly.
- Printed pages loads the whole kept file into browser memory. A 100 MB file can be too much for a low-memory phone; range loading and render caps are separate work (#252).
- Sync, when built (ADR 0018), carries kept PDFs, so it must plan for files up to 100 MB each.
- Results are still bounded by the host's 4.5 MB response cap and still refused as `pdf-too-large` above it. A magazine's text is small compared with its file, so this cap rarely meets that one.
- Lowering the cap later would strand files readers have already kept and bundles they have already exported; raise it again only with the memory figures re-measured.
