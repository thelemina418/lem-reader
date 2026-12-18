// src/persistence/libraryNameStore.ts
// Issue #243 (CONTEXT.md "Library name") — the persistence seam for the name
// the reader gives their library. The name belongs to the LIBRARY, not the
// device (GLOSSARY.md "Library" lists it), so it is its own row in the Dexie
// `settings` store, beside the starter-article choice — never inside the
// reader-prefs record, whose import is the reader's optional "apply
// preferences" choice. It rides export/import as the bundle's `libraryName`
// field (src/portability/bundle.ts, v18). `settings` is keyed by `key`
// already, so the row needs no Dexie version bump.
//
// The default ("My library") is never stored: an unnamed library has no row.
// That absence is what import reads as "no choice made here" (see
// libraryNameToImport).
import { db } from "./db";
import {
  DEFAULT_LIBRARY_NAME,
  LIBRARY_NAME_MAX_LENGTH,
  LibraryNameSchema,
} from "../content/schema";
import type { LibraryName } from "../content/schema";

export const LIBRARY_NAME_KEY = "library-name";

/**
 * normalizeLibraryName — the one rule for what a typed name becomes: trimmed;
 * blank, or the default itself, means "no name" (null — the library reads as
 * the default). A longer name keeps its first LIBRARY_NAME_MAX_LENGTH
 * characters: the drop is intended, and the masthead input never lets the
 * reader type past the cap (it says so beside the field), so only a
 * programmatic caller can reach the cut.
 */
export function normalizeLibraryName(raw: string): LibraryName | null {
  const trimmed = raw.trim().slice(0, LIBRARY_NAME_MAX_LENGTH).trim();
  if (trimmed === "" || trimmed === DEFAULT_LIBRARY_NAME) return null;
  return trimmed;
}

/**
 * loadLibraryName — the stored name, or null when the library has none. A
 * row that fails validation reads as no name: the masthead falls back to the
 * default and the next rename replaces the row. (A name is not worth the
 * WipeConfirm route reader-prefs takes for a corrupt record.)
 */
export async function loadLibraryName(): Promise<LibraryName | null> {
  const row = await db.settings.get(LIBRARY_NAME_KEY);
  const parsed = LibraryNameSchema.safeParse(row?.value);
  return parsed.success ? parsed.data : null;
}

/**
 * saveLibraryName — store the normalized name, or remove the row when the
 * name resets to the default. Returns what the library is now named (null =
 * the default). Throws propagate to the caller, which admits the failure.
 */
export async function saveLibraryName(raw: string): Promise<LibraryName | null> {
  const name = normalizeLibraryName(raw);
  if (name === null) {
    await db.settings.delete(LIBRARY_NAME_KEY);
  } else {
    await db.settings.put({ key: LIBRARY_NAME_KEY, value: name });
  }
  return name;
}

/**
 * libraryNameToImport — the name an import should write, or undefined to
 * write nothing. A library the reader has already named keeps its name; an
 * unnamed one adopts the incoming name (the starter-choice precedent: an
 * existing choice wins). Runs inside the import transaction.
 */
export async function libraryNameToImport(
  incoming: LibraryName | undefined,
): Promise<LibraryName | undefined> {
  if (incoming === undefined) return undefined;
  if ((await loadLibraryName()) !== null) return undefined;
  return incoming;
}
