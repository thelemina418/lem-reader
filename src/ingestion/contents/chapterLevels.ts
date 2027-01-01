// src/ingestion/contents/chapterLevels.ts
// Issue #208 — where a PDF book's chapters begin by default, from its
// outline (or, with no outline, its headings): the "Chapters from: level 1 /
// 2 / 3" choice of Contents review. Pure.
//
// The default level is the outline's top level, one level further down while
// that level is a single entry (the document's own title wrapping
// everything) or only parts ("Part I", "Book One"): a part is a group of
// chapters, not a chapter. An entry above the chosen level that holds
// chapters gives its landing to its first chapter, so a part's title page
// opens that chapter instead of trailing the chapter before it; one that
// holds none (a preface beside the parts) is a chapter itself.

/** "Chapters from: level 1 / 2 / 3". */
export type ChapterLevel = 1 | 2 | 3;

export const CHAPTER_LEVELS: readonly ChapterLevel[] = [1, 2, 3];

/** One outline entry (or heading) as the level rules read it: where it
 * landed, its title, and its depth (top level = 0), in outline order. */
export interface LevelEntry {
  readonly blockIndex: number;
  readonly title: string;
  readonly depth: number;
}

/** A default chapter start: the block it begins at and its title. */
export interface ChapterStart {
  readonly blockIndex: number;
  readonly title: string;
}

const NUMBER_WORDS =
  "one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth";

/** "Part I", "PART 2", "Book One", "Volume III: The Return". */
const PART_TITLE = new RegExp(
  `^(part|book|volume|vol\\.)\\s+([ivxlcdm]+|\\d+|${NUMBER_WORDS})\\b`,
  "i",
);

export function isPartTitle(title: string): boolean {
  return PART_TITLE.test(title.trim());
}

/** The levels a reader can choose: those that have an entry (at most 3). */
export function availableLevels(entries: readonly LevelEntry[]): ChapterLevel[] {
  return CHAPTER_LEVELS.filter((level) => entries.some((e) => e.depth === level - 1));
}

/** The default "Chapters from" level (see the module header). */
export function defaultChapterLevel(
  entries: readonly { title: string; depth: number }[],
): ChapterLevel {
  let level: ChapterLevel = 1;
  while (level < 3) {
    const atLevel = entries.filter((e) => e.depth === level - 1);
    const deeper = entries.some((e) => e.depth >= level);
    if (!deeper) break;
    const wraps = atLevel.length <= 1;
    const onlyParts = atLevel.length > 0 && atLevel.every((e) => isPartTitle(e.title));
    if (!wraps && !onlyParts) break;
    level = (level + 1) as ChapterLevel;
  }
  return level;
}

/** Is a book suggested for a PDF with this outline? When its default level
 * holds several entries (issue #208: "several top-level entries", read
 * after the same single-entry / parts descent the default chapters use). */
export function suggestsBook(entries: readonly { title: string; depth: number }[]): boolean {
  const level = defaultChapterLevel(entries);
  return entries.filter((e) => e.depth === level - 1).length >= 2;
}

/**
 * The default chapter starts at `level`, in block order. Entries deeper
 * than the level never start a chapter. Two starts landing on one block
 * would make an empty chapter, so only the first (in outline order) is
 * kept — the later entry's title is then not a chapter name; the reader
 * still sees the block's own text. A start that lands before an earlier
 * one (an outline pointing backwards) is kept in block order, never as an
 * empty chapter.
 */
export function chapterStartsAt(
  entries: readonly LevelEntry[],
  level: ChapterLevel,
): ChapterStart[] {
  const target = level - 1;
  const starts: (ChapterStart & { order: number })[] = [];
  const open: { entry: LevelEntry; order: number; claimed: boolean; holds: boolean }[] = [];
  const close = (depth: number) => {
    while (open.length > 0 && open[open.length - 1]!.entry.depth >= depth) {
      const done = open.pop()!;
      if (!done.holds) {
        starts.push({
          blockIndex: done.entry.blockIndex,
          title: done.entry.title,
          order: done.order,
        });
      }
    }
  };
  entries.forEach((entry, order) => {
    if (entry.depth > target) return;
    close(entry.depth);
    if (entry.depth === target) {
      let blockIndex = entry.blockIndex;
      for (const ancestor of open) {
        ancestor.holds = true;
        if (!ancestor.claimed) {
          ancestor.claimed = true;
          blockIndex = Math.min(blockIndex, ancestor.entry.blockIndex);
        }
      }
      starts.push({ blockIndex, title: entry.title, order });
    } else {
      open.push({ entry, order, claimed: false, holds: false });
    }
  });
  close(-1);
  starts.sort((a, b) => a.blockIndex - b.blockIndex || a.order - b.order);
  const out: ChapterStart[] = [];
  for (const start of starts) {
    if (out.length > 0 && out[out.length - 1]!.blockIndex === start.blockIndex) continue;
    out.push({ blockIndex: start.blockIndex, title: start.title });
  }
  return out;
}
