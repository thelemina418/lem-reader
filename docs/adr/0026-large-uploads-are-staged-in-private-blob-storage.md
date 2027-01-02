# Large uploads are staged in private Blob storage

Production's host (Vercel) refuses a function request body over 4.5MB before our code runs, and PDF/EPUB uploads travel base64-in-JSON, so any file over about 3.3MB failed in production with only the generic "Something went wrong" copy. Book-length PDFs routinely pass that size. We decided that a file whose JSON body would pass `DIRECT_UPLOAD_MAX_BODY_CHARS` is **uploaded by the browser to a private Vercel Blob store**, and `/api/ingest` receives only `{ staged: { format, pathname } }`. The server reads the object back, deletes it, and runs the same pipeline with the same caps and refusals as a direct upload. Smaller files, and every deployment without a Blob store (including the dev server), still post directly.

We chose this because it is Vercel's documented way past the body cap, it keeps one ingestion pipeline, and the file is stored only for the seconds between upload and ingest.

## Considered options

- **Send raw bytes instead of base64** (rejected as the fix): it saves about a third, but the ceiling stays near 4.5MB, below the cap a reader is promised (10MB) and below the book that prompted this (4.7MB).
- **Extract PDFs in the browser and send the text** (rejected): it moves parsing out of the server's sanitize-once boundary and doubles the PDF engine.
- **Split one upload across several requests** (rejected): the functions are stateless, so the pieces would need storage anyway.

## Consequences

- The staged request names a **pathname, never a URL**. Both the token route and the ingest route accept only `ingest-uploads/<id>.(pdf|epub)`, and the extension must match the declared format, so the server never fetches an address the client chose (SSRF stays closed).
- The token route (`/api/ingest-upload`) signs one pathname at a time, limited to the format's media type and byte cap, valid for 10 minutes, with a one-day TTL. The route gives tokens only to the app's own page and limits how many each client gets ([`ingest-limits.md`](../ingest-limits.md)). A script can imitate the page, so the store can still receive objects that are never ingested. The TTL bounds what that costs.
- The browser's upload to the Blob API is ingestion's one cross-origin request. If a Content-Security-Policy is added, its `connect-src` must allow the Blob API.
- Staging needs a **private** Blob store connected to the Vercel project with `BLOB_READ_WRITE_TOKEN` set: client-upload tokens are signed with it. Without it the route reports `{ staging: false }` and large files fall back to the direct post (and the host's 413).
- Vercel's 4.5MB **response** cap still bounds what one ingest can return. A 1,020-page book returns about 2.7MB, which is part of why `PDF_MAX_PAGES` is 1500, not higher. Admitting larger uploads makes bigger results possible, such as an image-heavy EPUB whose pictures are budgeted at 150MB. The Vercel adapter therefore refuses any serialized result over `MAX_FUNCTION_RESPONSE_BYTES` with the request's own `pdf-too-large` / `epub-too-large` reason. Readers get the calm size refusal, not a generic failure after a full upload.
