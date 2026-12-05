// src/monitoring/errorReport.ts
// Issue #164 — the error report: the one shape an error may take when it
// leaves the device (client) or is logged by the ingest server. It is BUILT
// from an allowlist, never scrubbed from a whole error: the message, the
// error's own properties, its cause, function names and every stack frame
// outside the app's own bundle are dropped without being read, because any
// of them can carry an article URL, title, text, highlight or note.
//
// What is collected is written down for the privacy policy in
// docs/error-reports.md; keep the two in step.
//
// Shared by the browser (src/monitoring/clientReporting.ts) and the server
// (server/errorReporting.ts), so it touches no DOM or Node API.
import { z } from "zod";

/** Error names that are reported as themselves; any other name is "Other"
 * (an error's name is settable, so it is never passed through as text). */
export const ERROR_KINDS = [
  "Error",
  "TypeError",
  "RangeError",
  "ReferenceError",
  "SyntaxError",
  "EvalError",
  "URIError",
  "AggregateError",
  "AbortError",
  "TimeoutError",
  "QuotaExceededError",
  "NotFoundError",
  "InvalidStateError",
  "DataError",
  "DataCloneError",
  "SecurityError",
  "NotAllowedError",
  "IngestionError",
  "ZodError",
] as const;

/** Most frames kept per report — enough to locate a failure. */
export const MAX_FRAMES = 10;

const MAX_POSITION = 10_000_000;
const FRAME_FILE = /^(?:api\/)?[A-Za-z0-9_-]{1,64}\.js$/;
const VERSION = /^[0-9A-Za-z.+-]{1,32}$/;
const COMMIT = /^(?:[0-9a-f]{7}|dev)$/;

const FrameSchema = z.strictObject({
  /** The app's own bundle file name, never a full URL or path. */
  file: z.string().regex(FRAME_FILE),
  line: z.number().int().min(0).max(MAX_POSITION),
  column: z.number().int().min(0).max(MAX_POSITION),
});

export const ErrorReportSchema = z.strictObject({
  v: z.literal(1),
  source: z.enum(["client", "ingest"]),
  trigger: z.enum(["uncaught-error", "unhandled-rejection", "ingest-failure"]),
  version: z.union([z.string().regex(VERSION), z.literal("unknown")]),
  commit: z.union([z.string().regex(COMMIT), z.literal("unknown")]),
  kind: z.enum([...ERROR_KINDS, "NonError", "Other"]),
  frames: z.array(FrameSchema).max(MAX_FRAMES),
});

export type ErrorReport = z.infer<typeof ErrorReportSchema>;
export type ErrorReportFrame = z.infer<typeof FrameSchema>;

/**
 * Maps a stack frame's location (a URL or file path) to the app's own file
 * name, or null when the frame is not the app's own code. A null frame is
 * dropped from the report.
 */
export type OwnFile = (location: string) => string | null;

/** The browser: same-origin `/assets/<name>.js` with no query or hash — the
 * Vite build's own chunks. Article URLs, other origins and blob: frames are
 * not the app's code. */
export function clientOwnFile(appOrigin: string): OwnFile {
  return (location) => {
    let url: URL;
    try {
      url = new URL(location);
    } catch {
      return null;
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (url.origin !== appOrigin || url.search !== "" || url.hash !== "") return null;
    const match = /^\/assets\/([A-Za-z0-9_-]{1,64}\.js)$/.exec(url.pathname);
    return match?.[1] ?? null;
  };
}

/** The ingest server: only the bundled function files (`api/ingest.js`,
 * `api/report.js`). Dependencies are bundled into them, so this keeps every
 * frame of the deployed function while dropping any other path. */
export const serverOwnFile: OwnFile = (location) => {
  const match = /(?:^|[/\\])api[/\\](ingest|report)\.js$/.exec(location);
  return match ? `api/${match[1]}.js` : null;
};

export interface ErrorReportInput {
  source: ErrorReport["source"];
  trigger: ErrorReport["trigger"];
  /** The thrown value. Only its name and stack are read, never its message. */
  error: unknown;
  ownFile: OwnFile;
  version: string;
  commit: string;
}

/** Build a report that passes ErrorReportSchema from any thrown value. */
export function buildErrorReport(input: ErrorReportInput): ErrorReport {
  const { error } = input;
  const isError = error instanceof Error;
  return {
    v: 1,
    source: input.source,
    trigger: input.trigger,
    version: VERSION.test(input.version) ? input.version : "unknown",
    commit: COMMIT.test(input.commit) ? input.commit : "unknown",
    kind: isError ? kindOf(error.name) : "NonError",
    frames: isError ? ownFrames(error.stack, input.ownFile) : [],
  };
}

function kindOf(name: unknown): ErrorReport["kind"] {
  return (ERROR_KINDS as readonly unknown[]).includes(name)
    ? (name as (typeof ERROR_KINDS)[number])
    : "Other";
}

/**
 * The location of each stack line, read from its end: `…(location:L:C)`
 * (V8) or `fn@location:L:C` / `at location:L:C`. The first line of a V8
 * stack is the message; it never has a location in this form at its end
 * unless the message itself ends that way, and then the location must still
 * pass `ownFile` — an article URL never does.
 */
function ownFrames(stack: unknown, ownFile: OwnFile): ErrorReportFrame[] {
  if (typeof stack !== "string") return [];
  const frames: ErrorReportFrame[] = [];
  for (const line of stack.split("\n")) {
    if (frames.length >= MAX_FRAMES) break;
    const location = frameLocation(line.trim());
    if (!location) continue;
    const file = ownFile(location.where);
    // Frames from anywhere but the app's own bundle are dropped on purpose:
    // their location may be an article URL. The report keeps the rest.
    if (file === null || !FRAME_FILE.test(file)) continue;
    frames.push({ file, line: location.line, column: location.column });
  }
  return frames;
}

function frameLocation(line: string): { where: string; line: number; column: number } | null {
  const inParens = /\(([^()]*):(\d+):(\d+)\)$/.exec(line);
  const bare = inParens ?? /(?:^at |@)(\S*):(\d+):(\d+)$/.exec(line);
  if (!bare) return null;
  const lineNumber = Number(bare[2]);
  const column = Number(bare[3]);
  // A position the schema would refuse drops the frame, not the report.
  if (lineNumber > MAX_POSITION || column > MAX_POSITION) return null;
  return { where: bare[1] ?? "", line: lineNumber, column };
}
