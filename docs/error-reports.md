# Error reports: what Keepbook collects

Issue #164. This page is the source the privacy policy quotes. If the report shape changes, update this page in the same change. The shape is defined once, in `ErrorReportSchema` (`src/monitoring/errorReport.ts`).

## In short

When something breaks, Keepbook records that it broke and where in Keepbook's own code. It never records what you were reading. Error reports contain no article URLs, titles, text, highlights, notes, tags or library contents, and no web address of any page. They are sent only to Keepbook's own server, not to a third-party error-tracking service. No third-party script is loaded to collect them.

## When a report is made

- **In the app:** when an error is not caught anywhere in the app's code (an uncaught exception or an unhandled promise rejection). Each page load sends at most 5 reports, and sends each distinct failure only once. Reports are sent only by the deployed app, not by a local development server.
- **On the ingest server:** when adding an article fails because of a fault on our side, which the reader sees as a server error. A refusal is not a failure and is never reported. Examples of refusals: a page with no readable text, an address that is blocked for safety, a file that is too large.

## What a report contains

Each report contains these fields and nothing else:

| Field     | Example                                                        | What it is                                                                                                                                                                                                                           |
| --------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `v`       | `1`                                                            | Version of the report format.                                                                                                                                                                                                        |
| `source`  | `client` or `ingest`                                           | Whether the failure happened in the app or on the ingest server.                                                                                                                                                                     |
| `trigger` | `uncaught-error`, `unhandled-rejection` or `ingest-failure`    | How the failure surfaced.                                                                                                                                                                                                            |
| `version` | `2.2.0`                                                        | Keepbook's release version.                                                                                                                                                                                                          |
| `commit`  | `bc3fb55`                                                      | Short ID of the source code build.                                                                                                                                                                                                   |
| `kind`    | `TypeError`                                                    | The type of error, taken from a fixed list of standard error names such as `TypeError`, `QuotaExceededError` and `AbortError`. Any other name is recorded as `Other`. A thrown value that is not an error is recorded as `NonError`. |
| `frames`  | `[{ "file": "index-B4x9_kQ1.js", "line": 12, "column": 345 }]` | Up to 10 positions in Keepbook's own code where the error passed: the file name of Keepbook's own script, a line number and a column number.                                                                                         |

## What a report never contains

These are dropped without being read, because any of them can carry content:

- the error message
- function names
- extra data attached to the error, and the error's cause
- any stack frame that is not in Keepbook's own script files. This includes frames at an article's address, from another site, from browser extensions and `blob:` URLs, and any frame whose address has a query string.
- the address of the page you were on. The report is sent with no `Referer` header, no cookies and no query string.
- the address of the article being added. On the ingest server, neither the request body nor its address is logged.
- article titles, text, highlights, notes, tags, reading positions and settings

Positions are reported only by file name, never by full address. The file names are the app's build files (for example `index-B4x9_kQ1.js`) or the server's function files (`api/ingest.js`, `api/report.js`).

## How it is enforced

- Reports are **built from the allowlist above**, not cleaned up from a whole error (`buildErrorReport`).
- The endpoint that receives reports (`POST /api/report`) checks the body against the same strict schema. If anything is off the allowlist, such as an unknown field, a file name that looks like an address, or a free-text kind, the report is refused and nothing in it is logged. Bodies over 4 KB are refused. Reports claiming to come from the ingest server are refused.
- Automated tests feed in errors that carry article URLs, titles and text, and check that none of it appears in what is sent or logged: `tests/unit/monitoring/` and `tests/unit/server/error-reporting.spec.ts`.

## Where reports go and how long they are kept

- Reports go only to Keepbook's own server (`/api/report`), which is hosted on Vercel like the rest of the app. No error-tracking SDK and no third-party script is loaded. Nothing outside Keepbook runs while an article is being read, in line with [ADR 0015](adr/0015-embeds-as-captured-cards.md).
- Each accepted report is written as one line of the server's function log, starting with `keepbook-error-report `. Ingest-server failures are written the same way.
- How long the logs are kept depends on the Vercel plan (`vercel.com/docs/logs/runtime#log-retention`). Nothing else stores the reports.
- **What the host records:** like any web request, the host's request log records the request itself: time, path (`/api/report` or `/api/ingest`), status, and the network metadata Vercel keeps for every request, which can include the IP address and the browser's user agent. Keepbook does not add these to the report and does not combine them with it. The privacy policy should describe this host logging in the same place as other hosting logs.

## Human steps (not done by the code)

- To be told about errors rather than reading the logs, set up a Vercel log drain or alert filtered on `keepbook-error-report`, in the Vercel dashboard. The tool that receives the drain becomes a recipient of the reports. Name it in the privacy policy.
- `/api/report` has no rate limit of its own beyond the 5 reports per page load sent by the app. If it is abused, the firewall rate-limit rule in [`ingest-limits.md`](ingest-limits.md) covers it, along with the other API routes.
