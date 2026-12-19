// src/ingestion/library/libraryOrder.ts
// Issue #114 — the ONE pure Recently-added order for the mixed library list;
// issue #115 extends the same module with the Title and Recently-opened
// orders (the ONE ordering home — no consumer forks a comparator). The
// orders are written over one merged article + book list; since issue #241
// the library orders its Books and Articles sections separately through
// orderBooks / orderArticles, each by its own persisted choice. Chapters
// never enter these lists (they stay inside their BookRow, the D12-01
// partition — the caller passes standalone articles only).
//
// The store-seam discipline (readingState.ts/bookProgress.ts): zero React,
// zero Dexie — the caller owns the reads (LibraryView renders from the
// LibrarySnapshot), this module owns the algebra. Search/tag filters stay
// upstream of it and preserve relative order (Array.filter), so narrowing a
// view can never change its order.
//
// Recently-added policy edges pinned by tests/unit/library/library-order.test.ts:
//   - Dated items (articles with addedAt; books always — BookSchema requires
//     the field) sort by addedAt DESCENDING (newest first).
//   - Instants compare chronologically, not raw-lexicographically: Zod's
//     `.datetime()` admits variable-precision fractions (".5Z" vs ".55Z"),
//     so each stamp's fraction is zero-padded to a fixed width BEFORE the
//     string compare — one normalization per entry, none per comparison.
//     First-party stamps are always `toISOString()` (3-digit ms); padding
//     covers foreign/crafted bundle rows too.
//   - Equal instants keep stable relative order (ES2019+ Array.sort is
//     stable): within a kind, input order; across kinds, articles before
//     books (the merged input order) — deterministic, never layout- or
//     locale-dependent.
//   - Undated rows (legacy articles + bundled fixtures) follow ALL dated
//     items in stable relative order. No historical date is invented — the
//     honest "we don't know when this entered" degrades to the list tail,
//     exactly the ContinueReadingStrip/classic ordering lesson: never
//     restore something that isn't true.
//
// Title order (#115): reader-visible EFFECTIVE titles ascending — the
// effectiveTitle derivation (override wins, D17-09/META-02), never the
// canonical identity the reader no longer sees; books sort by their (only)
// title. localeCompare gives the reader-expected dictionary order (the
// markdown.ts/tagStats precedent). Deterministic ties: equal titles fall
// through to the Recently-added comparator (addedAt descending, undated
// last), and full ties keep stable input order (articles before books).
//
// Recently-opened order (#115): each entry's latest reading activity — an
// article's latest saved location (the snapshot's ONE latest-location fold)
// and a book's latest chapter location (max savedAt across its chapters) —
// most recent first. Presence is the "opened" predicate, never progress: a
// location at offset ZERO counts as opened, matching the Unread membership
// rule (D14-18: ANY location, even offset 0, means started). Never-opened
// items follow ALL opened ones in the Recently-added order (the library
// default — no second tail policy to drift). Equal stamps tie stably
// (articles before books, input order within a kind — the resumeTarget
// discipline). The reader sees this order as "Recently read" (issue #241).
//
// Issue #241 — each library section sorts on its own (Books and Articles
// are ordered separately; orderBooks / orderArticles), and two orders join:
//   - Author: the author as shown (the effective author; a book's joined
//     author line), case-insensitive, in locale order; readings without an
//     author follow every authored one. Ties by title.
//   - Source (articles only — CONTEXT.md "Source"): the site, named by its
//     hostname without a leading "www.", in locale order; articles from
//     files follow every site, by file kind (PDF, EPUB, Markdown, HTML),
//     then pasted articles, then samples. Ties by title.
// Both orders group (articleGroups / bookGroups): the section shows a small
// heading over each run of one author or source.
import type {
  ArticleSort,
  Book,
  BookSort,
  CanonicalArticle,
  LocationRecord,
} from "../../content/schema";
import {
  effectiveAuthor,
  effectiveBookAuthor,
  effectiveBookTitle,
  effectiveSourceUrl,
  effectiveTitle,
} from "./effectiveMetadata";
import { domainOf } from "./libraryFilter";

/**
 * Every order the library offers (issue #241: the Articles section's set,
 * which holds the Books section's) — DERIVED from the persisted schema
 * enums, so a widening surfaces here as a type error, never a silent drift.
 */
export type LibrarySortKind = ArticleSort;

/**
 * The reads the Recently-opened order consumes. ONE fold — the snapshot's
 * `latestLocationByArticleId` (max savedAt per article id, chapters
 * included) — passed whole; this module never re-folds raw rows (Issue #8).
 */
export interface RecentlyOpenedContext {
  latestLocationByArticleId: ReadonlyMap<string, LocationRecord>;
}

/**
 * One render entry of the merged library list: either a standalone article
 * (a LibraryRow) or a book (a BookRow with its chapters nested inside).
 */
export type LibraryListEntry =
  { kind: "article"; article: CanonicalArticle } | { kind: "book"; book: Book };

/** Sort-pair: the entry beside its PRE-COMPUTED fixed-width stamp (the
 * normalization runs once per entry, never inside the comparator). */
interface DatedEntry {
  at: string;
  entry: LibraryListEntry;
}

/**
 * normalizedStamp — fixed-width descending-comparable form of an ISO-8601
 * Zulu datetime. Zod's `.datetime()` default admits `…T00:00:00Z`,
 * `…T00:00:00.5Z`, `…T00:00:00.000Z`… whose raw strings sort wrong (".5Z"
 * > ".55Z" because Z > 5). Padding every fraction to 9 digits makes plain
 * string order equal chronological order. The trailing Z is contract
 * (offsets are not in the Zod default), so the slice arithmetic is safe.
 */
function normalizedStamp(iso: string): string {
  const dot = iso.indexOf(".");
  if (dot === -1) return `${iso.slice(0, -1)}.000000000Z`;
  const digits = iso.slice(dot + 1, -1);
  return `${iso.slice(0, dot + 1)}${digits.padEnd(9, "0")}Z`;
}

/**
 * orderLibraryEntries — the ONE merged library order, dispatched on the
 * reader's sort choice (issue #115). The two-argument call is the shipped
 * Recently-added order (issue #114) byte-stable — every existing call site
 * and test keeps its behavior.
 *
 * @param articles Standalone (non-chapter) articles of one view — dated and
 *                 undated rows mixed.
 * @param books    The view's Book rows (every row carries addedAt).
 * @param sort     The persisted LibrarySortKind. Default (and the defensive
 *                 degrade when "recently-opened" arrives without its
 *                 context) is "recently-added" — never a crash, never a
 *                 silent third order.
 * @param opened   The latest-location fold; required ONLY by
 *                 "recently-opened".
 * @returns A new array (inputs not mutated) in the chosen order.
 */
export function orderLibraryEntries(
  articles: readonly CanonicalArticle[],
  books: readonly Book[],
  sort: LibrarySortKind = "recently-added",
  opened?: RecentlyOpenedContext,
): LibraryListEntry[] {
  if (sort === "title") return orderByKey(articles, books, compareByTitle);
  if (sort === "recently-opened") {
    return orderByRecentlyOpened(articles, books, opened);
  }
  if (sort === "author") return orderByKey(articles, books, compareByAuthor);
  if (sort === "source") return orderByKey(articles, books, compareBySource);
  return orderByRecentlyAdded(articles, books);
}

/** Issue #241 — the Articles section's order. */
export function orderArticles(
  articles: readonly CanonicalArticle[],
  sort: ArticleSort,
  opened?: RecentlyOpenedContext,
): CanonicalArticle[] {
  return orderLibraryEntries(articles, [], sort, opened).flatMap((entry) =>
    entry.kind === "article" ? [entry.article] : [],
  );
}

/** Issue #241 — the Books section's order (books have no Source order). */
export function orderBooks(
  books: readonly Book[],
  sort: BookSort,
  opened?: RecentlyOpenedContext,
): Book[] {
  return orderLibraryEntries([], books, sort, opened).flatMap((entry) =>
    entry.kind === "book" ? [entry.book] : [],
  );
}

/** Case-insensitive locale order for authors and sites (accents still
 * count: "Ångström" is not "Angstrom"). */
const NAME_COLLATOR = new Intl.Collator(undefined, { sensitivity: "accent" });

/** The author as shown, or undefined when there is none to show. */
function entryAuthor(entry: LibraryListEntry): string | undefined {
  const author =
    entry.kind === "article" ? effectiveAuthor(entry.article) : effectiveBookAuthor(entry.book);
  const trimmed = author?.trim();
  return trimmed === undefined || trimmed === "" ? undefined : trimmed;
}

/**
 * Where an article came from, as the Source order ranks and names it: a
 * site (rank 0, named by hostname without "www."), else the kind of file
 * or input it was added from, in the fixed rank order below.
 */
export interface ArticleSource {
  rank: number;
  /** The group's stable identity (the hostname, or the input kind). */
  key: string;
  /** The group heading. */
  label: string;
  /** Issue #242 — the source as one reading's line (a Continue reading
   * card): the hostname, or the kind of input in the singular. */
  name: string;
}

/** The non-site sources, in the order they follow the sites. */
const NON_SITE_SOURCES: ReadonlyArray<{
  kinds: readonly string[];
  key: string;
  label: string;
  name: string;
}> = [
  { kinds: ["pdf"], key: "pdf", label: "PDF files", name: "PDF file" },
  { kinds: ["epub-chapter"], key: "epub", label: "EPUB files", name: "EPUB file" },
  { kinds: ["markdown"], key: "markdown", label: "Markdown files", name: "Markdown file" },
  { kinds: ["html-upload"], key: "html", label: "HTML files", name: "HTML file" },
  { kinds: ["paste", "url", "youtube"], key: "pasted", label: "Pasted", name: "Pasted" },
  { kinds: ["fixture"], key: "samples", label: "Samples", name: "Sample" },
];

/** Issue #241 (CONTEXT.md "Source") — an article's source. A URL- or
 * YouTube-sourced article always carries a source URL; the "Pasted" rank
 * also catches one whose URL the reader cleared, rather than inventing a
 * site. */
export function articleSource(article: CanonicalArticle): ArticleSource {
  const host = domainOf(effectiveSourceUrl(article)).replace(/^www\./, "");
  if (host !== "") return { rank: 0, key: `site:${host}`, label: host, name: host };
  const kind = article.ingestionMeta?.source ?? "fixture";
  const index = NON_SITE_SOURCES.findIndex((source) => source.kinds.includes(kind));
  const source = NON_SITE_SOURCES[index]!;
  return { rank: index + 1, key: source.key, label: source.label, name: source.name };
}

/** A book has no source; under the Source order (offered for articles
 * only) books would follow every article. */
function entrySource(entry: LibraryListEntry): ArticleSource {
  return entry.kind === "article"
    ? articleSource(entry.article)
    : { rank: NON_SITE_SOURCES.length + 1, key: "books", label: "Books", name: "Book" };
}

/** Author ascending (case-insensitive), authorless last; ties by title. */
function compareByAuthor(a: LibraryListEntry, b: LibraryListEntry): number {
  const aa = entryAuthor(a);
  const bb = entryAuthor(b);
  if (aa === undefined || bb === undefined) {
    if (aa !== bb) return aa === undefined ? 1 : -1;
  } else {
    const byAuthor = NAME_COLLATOR.compare(aa, bb);
    if (byAuthor !== 0) return byAuthor;
  }
  return compareByTitle(a, b);
}

/** Sites ascending, then file kinds in rank order; ties by title. */
function compareBySource(a: LibraryListEntry, b: LibraryListEntry): number {
  const sa = entrySource(a);
  const sb = entrySource(b);
  if (sa.rank !== sb.rank) return sa.rank - sb.rank;
  const bySite = NAME_COLLATOR.compare(sa.label, sb.label);
  if (bySite !== 0) return bySite;
  return compareByTitle(a, b);
}

/** Merge both halves and sort them with `compare` (stable: full ties keep
 * input order, articles before books). */
function orderByKey(
  articles: readonly CanonicalArticle[],
  books: readonly Book[],
  compare: (a: LibraryListEntry, b: LibraryListEntry) => number,
): LibraryListEntry[] {
  const merged: LibraryListEntry[] = [
    ...articles.map((article): LibraryListEntry => ({ kind: "article", article })),
    ...books.map((book): LibraryListEntry => ({ kind: "book", book })),
  ];
  return merged.sort(compare);
}

/** One run of a grouped order: its heading and its readings, in order. */
export interface LibraryGroup<T> {
  key: string;
  label: string;
  items: T[];
}

/** The heading for a run of one author ("No author" for the authorless). */
function authorGroup(entry: LibraryListEntry): { key: string; label: string } {
  const author = entryAuthor(entry);
  return author === undefined
    ? { key: "no-author", label: "No author" }
    : { key: `author:${author.toLocaleLowerCase()}`, label: author };
}

/** Split an ordered list into runs of one group. Adjacent members compare
 * equal by the order's own key, so each group is one contiguous run. */
function groupRuns<T>(
  items: readonly T[],
  groupOf: (item: T) => { key: string; label: string },
  sameGroup: (a: T, b: T) => boolean,
): LibraryGroup<T>[] {
  const groups: LibraryGroup<T>[] = [];
  let previous: T | undefined;
  for (const item of items) {
    const last = groups[groups.length - 1];
    if (last !== undefined && previous !== undefined && sameGroup(previous, item)) {
      last.items.push(item);
    } else {
      groups.push({ ...groupOf(item), items: [item] });
    }
    previous = item;
  }
  return groups;
}

function sameAuthor(a: LibraryListEntry, b: LibraryListEntry): boolean {
  const aa = entryAuthor(a);
  const bb = entryAuthor(b);
  if (aa === undefined || bb === undefined) return aa === bb;
  return NAME_COLLATOR.compare(aa, bb) === 0;
}

/**
 * Issue #241 — the Articles section's groups under the Author and Source
 * orders (each a heading over its run); null under every other order (no
 * group headings). `ordered` is the section's already-ordered list.
 */
export function articleGroups(
  ordered: readonly CanonicalArticle[],
  sort: ArticleSort,
): LibraryGroup<CanonicalArticle>[] | null {
  const entry = (article: CanonicalArticle): LibraryListEntry => ({ kind: "article", article });
  if (sort === "author") {
    return groupRuns(
      ordered,
      (a) => authorGroup(entry(a)),
      (a, b) => sameAuthor(entry(a), entry(b)),
    );
  }
  if (sort === "source") {
    return groupRuns(
      ordered,
      (a) => articleSource(a),
      (a, b) => articleSource(a).key === articleSource(b).key,
    );
  }
  return null;
}

/** Issue #241 — the Books section's groups under the Author order; null
 * under every other order. */
export function bookGroups(ordered: readonly Book[], sort: BookSort): LibraryGroup<Book>[] | null {
  if (sort !== "author") return null;
  const entry = (book: Book): LibraryListEntry => ({ kind: "book", book });
  return groupRuns(
    ordered,
    (b) => authorGroup(entry(b)),
    (a, b) => sameAuthor(entry(a), entry(b)),
  );
}

/**
 * compareIsoDesc — descending chronological compare over two ALREADY-
 * normalized stamps (the one descending-instant expression every order
 * shares — the #114 comparator, named once).
 */
function compareIsoDesc(a: string, b: string): number {
  return a < b ? 1 : a > b ? -1 : 0;
}

/** The #114 descending-addedAt order, verbatim (the default). */
function orderByRecentlyAdded(
  articles: readonly CanonicalArticle[],
  books: readonly Book[],
): LibraryListEntry[] {
  const dated: DatedEntry[] = [];
  const undated: LibraryListEntry[] = [];
  // Articles: the kind split. An absent addedAt is the legacy/fixture state —
  // never invented on (issue #114: "no historical date is invented").
  for (const article of articles) {
    if (article.addedAt !== undefined) {
      dated.push({
        at: normalizedStamp(article.addedAt),
        entry: { kind: "article", article },
      });
    } else {
      undated.push({ kind: "article", article });
    }
  }
  // Books: addedAt is REQUIRED by BookSchema, so every book is dated.
  for (const book of books) {
    dated.push({
      at: normalizedStamp(book.addedAt),
      entry: { kind: "book", book },
    });
  }
  // Descending instant; the stable sort keeps exact ties in input order
  // (articles before books).
  dated.sort((a, b) => compareIsoDesc(a.at, b.at));
  return dated.map((d) => d.entry).concat(undated);
}

/** The reader-visible sort key of a list entry (D17-09 — the override IS
 * the title; a book has exactly one). */
function entryTitle(entry: LibraryListEntry): string {
  return entry.kind === "article" ? effectiveTitle(entry.article) : effectiveBookTitle(entry.book);
}

/** The entry's addedAt (articles optional; books REQUIRED by BookSchema). */
function entryAddedAt(entry: LibraryListEntry): string | undefined {
  return entry.kind === "article" ? entry.article.addedAt : entry.book.addedAt;
}

/** The #115 Title order's comparator: effective title ascending
 * (localeCompare), ties through the Recently-added comparator (addedAt
 * descending, undated last), full ties stable (articles before books —
 * merged input order). Also every grouped order's tie-break. */
function compareByTitle(a: LibraryListEntry, b: LibraryListEntry): number {
  const byTitle = entryTitle(a).localeCompare(entryTitle(b));
  if (byTitle !== 0) return byTitle;
  const aa = entryAddedAt(a);
  const bb = entryAddedAt(b);
  if (aa === undefined || bb === undefined) {
    // Undated follows dated (the #114 discipline; both-undefined → 0,
    // letting the stable sort keep input order).
    return aa === bb ? 0 : aa === undefined ? 1 : -1;
  }
  return compareIsoDesc(normalizedStamp(aa), normalizedStamp(bb));
}

/** A book's latest chapter activity — max savedAt across its chapter
 * locations (the D12-07/D8-10 book-aware key the resume rail uses),
 * undefined when no chapter was ever opened. */
function latestBookSavedAt(
  book: Book,
  latest: ReadonlyMap<string, LocationRecord>,
): string | undefined {
  let bestAt: string | undefined;
  let bestStamp: string | undefined;
  for (const chapterId of book.chapterArticleIds) {
    const savedAt = latest.get(chapterId)?.savedAt;
    if (savedAt === undefined) continue;
    const stamp = normalizedStamp(savedAt);
    if (bestStamp === undefined || stamp > bestStamp) {
      bestStamp = stamp;
      bestAt = savedAt;
    }
  }
  return bestAt;
}

/** The #115 Recently-opened order: opened entries by latest-activity
 * descending, never-opened entries following in the Recently-added order.
 * PRESENCE is the opened predicate — a location at offset 0 counts (the
 * D14-18 "ANY location means started" Unread parity). */
function orderByRecentlyOpened(
  articles: readonly CanonicalArticle[],
  books: readonly Book[],
  opened: RecentlyOpenedContext | undefined,
): LibraryListEntry[] {
  // Defensive degrade: the context is required for this order; its absence
  // is a caller bug — degrade to the shipped default, never crash.
  if (opened === undefined) return orderByRecentlyAdded(articles, books);
  const latest = opened.latestLocationByArticleId;
  const openedDated: DatedEntry[] = [];
  const neverArticles: CanonicalArticle[] = [];
  const neverBooks: Book[] = [];
  for (const article of articles) {
    const savedAt = latest.get(article.id)?.savedAt;
    if (savedAt === undefined) {
      neverArticles.push(article);
    } else {
      openedDated.push({
        at: normalizedStamp(savedAt),
        entry: { kind: "article", article },
      });
    }
  }
  for (const book of books) {
    const savedAt = latestBookSavedAt(book, latest);
    if (savedAt === undefined) {
      neverBooks.push(book);
    } else {
      openedDated.push({
        at: normalizedStamp(savedAt),
        entry: { kind: "book", book },
      });
    }
  }
  // Descending activity; the stable sort keeps equal stamps in input order
  // (articles before books — the resumeTarget discipline).
  openedDated.sort((a, b) => compareIsoDesc(a.at, b.at));
  // The never-opened tail rides the library default order (addedAt
  // descending, undated last, stable) — ONE tail policy, no drift.
  return openedDated.map((d) => d.entry).concat(orderByRecentlyAdded(neverArticles, neverBooks));
}
