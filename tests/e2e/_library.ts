// tests/e2e/_library.ts
// Issue #243 — the library page's h1 is the reader's Library name: "My
// library" until they rename it. Specs that wait on or assert the library
// heading read it from here, so a fresh library's name has one source (the
// app's own default) instead of a literal in every spec.
import { DEFAULT_LIBRARY_NAME } from "../../src/content/schema";

export const LIBRARY_HEADING = DEFAULT_LIBRARY_NAME;
