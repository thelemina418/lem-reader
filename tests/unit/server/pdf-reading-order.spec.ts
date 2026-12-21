// tests/unit/server/pdf-reading-order.spec.ts
// Issue #120 / ADR 0016 — orderPage: one page's reading order rebuilt from
// where its text sits. Hand-built item layouts (no pdf.js), each expected
// order written down from the layout a reader sees — down each column, then
// the next column or full-width element; a spread's left page before its
// right; and the pages the rebuild is unsure of flagged, never refused.
import { describe, expect, it } from "vitest";
import type { StructuredTextItem } from "unpdf";
import { orderPage } from "../../../server/pdfReadingOrder";

/** One text item; width ≈ 0.5em per character. */
function item(str: string, x: number, y: number, fontSize = 10): StructuredTextItem {
  return {
    str,
    x,
    y,
    width: str.length * fontSize * 0.5,
    height: fontSize,
    fontSize,
    fontFamily: "serif",
    dir: "ltr",
    hasEOL: false,
  };
}

/** A column of `count` body lines named `${label}1..n`, padded to ~30 chars
 * (150pt wide at 10pt), starting at baseline `top`, 12pt apart. */
function column(label: string, x: number, top: number, count: number): StructuredTextItem[] {
  return Array.from({ length: count }, (_, i) =>
    item(`${label}${i + 1} `.padEnd(30, "x"), x, top - i * 12),
  );
}

/** The reading order as each region's item labels (first word), in order. */
function order(regions: StructuredTextItem[][]): string[][] {
  return regions.map((region) =>
    [...region]
      .sort((a, b) => b.y - a.y || a.x - b.x)
      .map((it) => it.str.split(" ")[0]!.replace(/x+$/, "")),
  );
}

const A4 = { width: 595, height: 842 };

describe("orderPage — columns read down one at a time (ADR 0016)", () => {
  it("a single-column page is one region holding every item, in plain top-to-bottom order", () => {
    const items = column("P", 60, 740, 8);
    const result = orderPage(items, A4);
    expect(result.regions).toEqual([items]);
    expect(result.uncertain).toBe(false);
  });

  it("two columns under a full-width title: title and left column, then the right column", () => {
    const items = [
      item("A title running across both columns of the page", 60, 780, 20),
      ...column("L", 60, 740, 10),
      ...column("R", 240, 740, 10),
    ];
    const result = orderPage(items, A4);
    expect(order(result.regions)).toEqual([
      ["A", "L1", "L2", "L3", "L4", "L5", "L6", "L7", "L8", "L9", "L10"],
      ["R1", "R2", "R3", "R4", "R5", "R6", "R7", "R8", "R9", "R10"],
    ]);
    expect(result.uncertain).toBe(false);
  });

  it("columns whose baselines are offset (neighbouring columns rarely share a grid) still split", () => {
    const items = [...column("L", 60, 740, 10), ...column("R", 240, 737.5, 10)];
    expect(order(orderPage(items, A4).regions)).toEqual([
      ["L1", "L2", "L3", "L4", "L5", "L6", "L7", "L8", "L9", "L10"],
      ["R1", "R2", "R3", "R4", "R5", "R6", "R7", "R8", "R9", "R10"],
    ]);
  });

  it("a paragraph break lining up across both columns never turns into a cross-column split", () => {
    const items = [
      ...column("L", 60, 740, 4),
      ...column("M", 60, 676, 4), // a paragraph gap at the same height in both
      ...column("R", 240, 740, 4),
      ...column("S", 240, 676, 4),
    ];
    expect(order(orderPage(items, A4).regions)).toEqual([
      ["L1", "L2", "L3", "L4", "M1", "M2", "M3", "M4"],
      ["R1", "R2", "R3", "R4", "S1", "S2", "S3", "S4"],
    ]);
  });

  it("a full-width headline between two column groups is read between them", () => {
    const items = [
      ...column("A", 60, 740, 4),
      ...column("B", 240, 740, 4),
      item("A second article's headline across the page", 60, 670, 20),
      ...column("C", 60, 630, 4),
      ...column("D", 240, 630, 4),
    ];
    expect(order(orderPage(items, A4).regions)).toEqual([
      ["A1", "A2", "A3", "A4"],
      ["B1", "B2", "B3", "B4", "A", "C1", "C2", "C3", "C4"],
      ["D1", "D2", "D3", "D4"],
    ]);
  });

  it("a column that narrows around a photo is still one column", () => {
    const narrowing = [
      ...column("L", 60, 740, 4),
      // four short lines wrapping a photo at the column's right edge
      ...Array.from({ length: 4 }, (_, i) => item(`N${i + 1} short`, 60, 692 - i * 12)),
      ...column("M", 60, 644, 4),
    ];
    const items = [...narrowing, ...column("R", 240, 740, 12)];
    const result = orderPage(items, A4);
    expect(order(result.regions)).toEqual([
      ["L1", "L2", "L3", "L4", "N1", "N2", "N3", "N4", "M1", "M2", "M3", "M4"],
      ["R1", "R2", "R3", "R4", "R5", "R6", "R7", "R8", "R9", "R10", "R11", "R12"],
    ]);
    expect(result.uncertain).toBe(false);
  });

  it("a short caption beside a column, on nearly the same leading, is read whole — never woven into the column", () => {
    const caption = [
      item("Above: an etching of the weavers", 30, 517, 9),
      item("revolt, from a series made in 1893", 30, 505, 9),
      item("Opposite: places the author lived", 30, 493, 9),
    ];
    // a long column: the caption holds well under a sixth of the text
    const body = Array.from({ length: 30 }, (_, i) =>
      item(`B${i + 1} `.padEnd(32, "x"), 212, 517 - i * 11.4, 9.5),
    );
    const result = orderPage([...caption, ...body], A4);
    expect(order(result.regions)).toEqual([
      ["Above:", "revolt,", "Opposite:"],
      Array.from({ length: 30 }, (_, i) => `B${i + 1}`),
    ]);
    expect(result.uncertain).toBe(false);
  });

  it("a headline set at the top of a later column, above the columns to its left, opens the page", () => {
    const items = [
      item("Headline", 240, 790, 30),
      item("over a photo", 240, 760, 30),
      ...column("L", 60, 700, 8),
      ...column("R", 240, 700, 8),
    ];
    expect(order(orderPage(items, A4).regions).flat()).toEqual([
      "Headline",
      "over",
      ...["L1", "L2", "L3", "L4", "L5", "L6", "L7", "L8"],
      ...["R1", "R2", "R3", "R4", "R5", "R6", "R7", "R8"],
    ]);
  });
});

describe("orderPage — what is NOT a column pair", () => {
  it("dates beside job titles (a row structure) are read row by row", () => {
    const items = [
      item("Senior editor, Example Press", 60, 740),
      item("2019–2024", 480, 740),
      item("Led the long-form desk and its readers", 72, 728),
      item("Ran the style guide and the copy desk", 72, 716),
      item("Staff writer, Example Weekly", 60, 692),
      item("2015–2019", 480, 692),
      item("Wrote features about reading and attention", 72, 680),
      item("Covered libraries and public archives", 72, 668),
    ];
    const result = orderPage(items, A4);
    expect(result.regions).toEqual([items]);
    expect(result.uncertain).toBe(false);
  });

  it("a numbered table inside running text is read row by row and stays confident", () => {
    const labels = [
      "Special relativity",
      "General relativity",
      "Cosmology",
      "Planck-scale failure",
      "Wavefunctions",
      "Particles",
      "Amplitudes",
      "Entanglement",
    ];
    const table = labels.flatMap((label, r) => {
      const y = 628 - r * 37.66; // three description lines, then a row gap
      return [
        item(`${r + 1}`, 87, y),
        item(label, 104, y),
        item("A description running to the edge of", 289, y),
        item("the table, wrapped over a second line", 289, y - 11.95),
        item("and a third.", 289, y - 23.91), // producers drift by 0.01pt
      ];
    });
    const items = [
      ...Array.from({ length: 4 }, (_, i) =>
        item(`Body${i + 1} `.padEnd(84, "x"), 87, 700 - i * 11.95),
      ),
      ...table,
      ...Array.from({ length: 4 }, (_, i) =>
        item(`Tail${i + 1} `.padEnd(84, "x"), 87, 320 - i * 11.95),
      ),
    ];
    const result = orderPage(items, A4);
    expect(result.regions).toEqual([items]);
    expect(result.uncertain).toBe(false);
  });

  it("a date above a title is read top to bottom, never as a column beside it", () => {
    const items = [
      item("June 2, 2026", 460, 780),
      item("A Title Set Large", 60, 700, 24),
      item("A subtitle beneath it", 60, 670, 16),
      ...column("P", 60, 630, 6),
    ];
    const result = orderPage(items, A4);
    expect(result.regions).toEqual([items]);
  });
});

describe("orderPage — two-page spreads", () => {
  const SPREAD = { width: 842, height: 595 };

  it("reads the left printed page before the right one, even when the right page starts higher", () => {
    const items = [...column("R", 470, 560, 6), ...column("L", 60, 500, 6)];
    expect(order(orderPage(items, SPREAD).regions)).toEqual([
      ["L1", "L2", "L3", "L4", "L5", "L6"],
      ["R1", "R2", "R3", "R4", "R5", "R6"],
    ]);
  });

  it("a landscape page whose lines run across the middle is one page, read line by line and not flagged", () => {
    // producers emit a line as several runs; here each line's second run
    // starts past the middle of the page
    const items = Array.from({ length: 10 }, (_, i) => [
      item(`Line${i + 1} `.padEnd(70, "x"), 60, 540 - i * 12),
      item("and the rest of the same line, continued".padEnd(70, "y"), 412, 540 - i * 12),
    ]).flat();
    const result = orderPage(items, SPREAD);
    expect(result.regions).toEqual([items]);
    expect(result.uncertain).toBe(false);
  });

  it("a headline crossing the fold is uncertain", () => {
    const items = [
      item("A headline that runs right across the fold of the spread", 260, 560, 24),
      ...column("L", 60, 500, 6),
      ...column("R", 470, 500, 6),
    ];
    const result = orderPage(items, SPREAD);
    expect(result.uncertain).toBe(true);
    expect(result.reasons).toContain("text-across-fold");
  });
});

describe("orderPage — uncertain pages are flagged, never refused", () => {
  it("text set over other text is uncertain", () => {
    const items = [
      ...column("P", 60, 740, 4),
      item("A headline set over a photograph", 60, 600),
      item("with a caption printed on top of it", 64, 602),
    ];
    const result = orderPage(items, A4);
    expect(result.uncertain).toBe(true);
    expect(result.reasons).toContain("overlapping-text");
  });

  it("two streams side by side with something crossing their gutter are uncertain", () => {
    const items = [
      ...column("L", 60, 740, 6),
      ...column("R", 240, 740, 6),
      // a line that bridges the gutter, so no clean vertical gap exists
      item("A pull quote set straight across the gutter", 150, 704.5),
    ];
    const result = orderPage(items, A4);
    expect(result.uncertain).toBe(true);
    expect(result.reasons).toContain("no-clean-gutter");
  });

  it("two streams whose gutter is crossed every few rows are still uncertain (#251)", () => {
    // Crossed after every second row, the side-by-side runs are only two
    // rows long — as short as a résumé's header pairs — but the right side
    // is a column of running text, not right-aligned labels.
    const items = [0, 1, 2, 3].flatMap((block) => {
      const top = 740 - block * 36;
      return [
        ...column(`L${block}-`, 60, top, 2),
        ...column(`R${block}-`, 240, top, 2),
        item("A line that bridges the gutter between the columns", 60, top - 24),
      ];
    });
    const result = orderPage(items, A4);
    expect(result.uncertain).toBe(true);
    expect(result.reasons).toContain("no-clean-gutter");
  });

  it("equation scripts and short marks beside their lines never make a page uncertain", () => {
    const items = [
      ...column("P", 60, 740, 4),
      item("x", 200, 694),
      item("k=0", 204, 690, 7),
      item("n", 206, 698, 7),
      ...column("Q", 60, 670, 4),
    ];
    expect(orderPage(items, A4).uncertain).toBe(false);
  });
});

describe("orderPage — drop caps", () => {
  it("a display-size initial joins its paragraph's first line", () => {
    const items = [
      item("L", 60, 716, 40),
      item("ike a bad hangover, many would", 84, 740),
      item("rather forget the crisis years", 84, 728),
      item("when millions lost their homes", 84, 716),
      item("and the banks were bailed out.", 60, 704),
    ];
    const [region] = orderPage(items, A4).regions;
    const first = [...region!].sort((a, b) => b.y - a.y)[0]!;
    expect(first.str).toBe("Like a bad hangover, many would");
    expect(region!.some((it) => it.str === "L")).toBe(false);
  });
});
