import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { parseDeck } from "../src/parser/parseDeck";
import {
  findSlideRanges,
  readSlideNotes,
  replaceSlideNotes,
  resolveTargetSlideRange,
} from "../src/parser/editSlideNotes";
import { slideIndexFromCursor } from "../src/parser/slideIndexFromCursor";
import { sourceLineForSlide } from "../src/parser/slideSourceLine";

interface ConsistencyCase {
  name: string;
  md: string;
  autoH1Breaks?: boolean;
  expectedCount: number;
  /** Expected text of the first non-blank line for each horizontal slide (v=0). */
  expectedFirstLines: string[];
  /** Optional check on parsed frontmatter for specific slide indices. */
  expectedFrontmatter?: Record<number, Record<string, unknown>>;
}

const CONSISTENCY_CASES: ConsistencyCase[] = [
  {
    name: "basic 3-slide deck with top frontmatter",
    md: [
      "---",
      "theme: black",
      "---",
      "",
      "# Slide 0",
      "",
      "---",
      "",
      "# Slide 1",
      "",
      "---",
      "",
      "# Slide 2",
      "",
    ].join("\n"),
    expectedCount: 3,
    expectedFirstLines: ["# Slide 0", "# Slide 1", "# Slide 2"],
    expectedFrontmatter: { 0: { theme: "black" } },
  },
  {
    name: "missing blank line after --- shows the slide instead of swallowing it",
    md: [
      "# Slide 0",
      "",
      "---",
      "## Who am I",
      "",
      "- 10 years building backend systems",
      "- 4 companies, 2 continents",
      "",
      "---",
      "",
      "## Today's agenda",
      "",
    ].join("\n"),
    expectedCount: 3,
    expectedFirstLines: ["# Slide 0", "## Who am I", "## Today's agenda"],
    expectedFrontmatter: { 1: {}, 2: {} },
  },
  {
    name: "real per-slide settings (layout + image + slides-ng-*) work and all counters agree",
    md: [
      "# S0",
      "",
      "---",
      "layout: center",
      "---",
      "",
      "# S1",
      "",
      "---",
      "layout: image-left",
      "image: assets/photo.png",
      "slides-ng-hide-panels: [picker, scenes]",
      "slides-ng-fit: false",
      "---",
      "",
      "# S2",
      "",
    ].join("\n"),
    expectedCount: 3,
    expectedFirstLines: ["# S0", "# S1", "# S2"],
    expectedFrontmatter: {
      1: { layout: "center" },
      2: {
        layout: "image-left",
        image: "assets/photo.png",
        "slides-ng-hide-panels": ["picker", "scenes"],
        "slides-ng-fit": false,
      },
    },
  },
  {
    name: "unknown plausible custom setting keys (structured/single-token values) work as settings",
    md: [
      "# S0",
      "",
      "---",
      "custom-flag: true",
      "slide_id: intro-1",
      "priority: 2",
      "tags: [demo, live]",
      "---",
      "",
      "# S1",
    ].join("\n"),
    expectedCount: 2,
    expectedFirstLines: ["# S0", "# S1"],
    expectedFrontmatter: {
      1: {
        "custom-flag": true,
        slide_id: "intro-1",
        priority: 2,
        tags: ["demo", "live"],
      },
    },
  },
  {
    name: "prose with colons (Note:, Warning:, Step 1:, lowercase note: sentence) shows as normal slides",
    md: [
      "# S0",
      "",
      "---",
      "Note: remember this",
      "---",
      "Warning: do not deploy on Friday",
      "---",
      "Step 1: install dependencies",
      "Step 2: run tests",
      "---",
      "note: remember to pause before the live demo",
      "---",
      "Agenda: Part 1: Intro",
      "---",
      "# Final",
    ].join("\n"),
    expectedCount: 7,
    expectedFirstLines: [
      "# S0",
      "Note: remember this",
      "Warning: do not deploy on Friday",
      "Step 1: install dependencies",
      "note: remember to pause before the live demo",
      "Agenda: Part 1: Intro",
      "# Final",
    ],
  },
  {
    name: "heading followed by key:value is not swallowed as YAML comments + settings",
    md: [
      "# S0",
      "",
      "---",
      "## Config",
      "",
      "port: 8080",
      "---",
      "layout: center",
      "",
      "# Forgotten closing separator",
      "---",
      "# S3",
    ].join("\n"),
    expectedCount: 4,
    expectedFirstLines: ["# S0", "## Config", "layout: center", "# S3"],
  },
  {
    name: "top-of-file frontmatter keeps accepting any keys (including capitalized and custom)",
    md: [
      "---   ",
      "Note: Top-level Obsidian property",
      "My Custom Key: Hello World",
      "tags: [slides, work]",
      "---",
      "",
      "# Slide 0",
      "",
      "---",
      "",
      "# Slide 1",
    ].join("\n"),
    expectedCount: 2,
    expectedFirstLines: ["# Slide 0", "# Slide 1"],
    expectedFrontmatter: {
      0: {
        Note: "Top-level Obsidian property",
        "My Custom Key": "Hello World",
        tags: ["slides", "work"],
      },
    },
  },
  {
    name: "pipe-less GFM table (--- | ---) is not a slide break",
    md: [
      "# Table slide",
      "",
      "Col A | Col B",
      "--- | ---",
      "val 1 | val 2",
      "",
      "---",
      "",
      "# Slide 2",
    ].join("\n"),
    expectedCount: 2,
    expectedFirstLines: ["# Table slide", "# Slide 2"],
  },
  {
    name: "--- inside ~~~ tilde code fence is not a slide break",
    md: [
      "# Code",
      "",
      "~~~markdown",
      "---",
      "foo: bar",
      "---",
      "~~~",
      "",
      "After",
    ].join("\n"),
    expectedCount: 1,
    expectedFirstLines: ["# Code"],
  },
  {
    name: "--- inside 4-backtick code fence is not closed by 3 backticks",
    md: [
      "# Nested code",
      "",
      "````markdown",
      "```",
      "---",
      "```",
      "````",
      "",
      "Still slide 0",
    ].join("\n"),
    expectedCount: 1,
    expectedFirstLines: ["# Nested code"],
  },
  {
    name: "inline triple backticks at start of line do not swallow subsequent --- breaks",
    md: [
      "# Slide 0",
      "",
      "```inline```",
      "",
      "---",
      "",
      "# Slide 1",
    ].join("\n"),
    expectedCount: 2,
    expectedFirstLines: ["# Slide 0", "# Slide 1"],
  },
  {
    name: "--- inside multi-line HTML comment is not a slide break",
    md: [
      "# Slide 0",
      "",
      "<!--",
      "Part 1",
      "---",
      "Part 2",
      "-->",
      "",
      "Visible",
    ].join("\n"),
    expectedCount: 1,
    expectedFirstLines: ["# Slide 0"],
  },
  {
    name: "---- four-dash lines stay horizontal breaks and all counters agree",
    md: [
      "# Slide 0",
      "",
      "----",
      "",
      "## Slide 1",
      "",
      "----",
      "",
      "## Slide 2",
    ].join("\n"),
    expectedCount: 3,
    expectedFirstLines: ["# Slide 0", "## Slide 1", "## Slide 2"],
  },
  {
    name: "Setext underline --- keeps splitting, shows following text, and counters agree",
    md: [
      "Heading",
      "---",
      "Body text",
      "",
      "---",
      "",
      "## Next slide",
    ].join("\n"),
    expectedCount: 3,
    expectedFirstLines: ["Heading", "Body text", "## Next slide"],
  },
  {
    name: "last slide immediately after --- with later inline --- is not swallowed",
    md: [
      "# Slide 0",
      "",
      "---",
      "Look at this---right here",
    ].join("\n"),
    expectedCount: 2,
    expectedFirstLines: ["# Slide 0", "Look at this---right here"],
  },
  {
    name: "adjacent ---\\n--- creates consistent empty slide like ---\\n\\n---",
    md: ["# S0", "", "---", "---", "", "# S2"].join("\n"),
    expectedCount: 3,
    expectedFirstLines: ["# S0", "---", "# S2"],
  },
  {
    name: "trailing --- with newline does not create an extra phantom slide",
    md: "# S0\n\n---\n",
    expectedCount: 1,
    expectedFirstLines: ["# S0"],
  },
  {
    name: "trailing --- without newline does not create an extra phantom slide",
    md: "# S0\n\n---",
    expectedCount: 1,
    expectedFirstLines: ["# S0"],
  },
  {
    name: "autoH1Breaks off ignores multiple H1 headings",
    md: "# One\n\nBody\n\n# Two\n\nMore",
    autoH1Breaks: false,
    expectedCount: 1,
    expectedFirstLines: ["# One"],
  },
  {
    name: "autoH1Breaks on via frontmatter (even with trailing space on line 0 ---)",
    md: [
      "---   ",
      "slides-ng-auto-h1-breaks: true",
      "---",
      "",
      "# One",
      "",
      "~~~python",
      "# python comment",
      "x = 1",
      "~~~",
      "",
      "# Two",
      "",
      "---",
      "layout: center",
      "---",
      "",
      "# Three",
    ].join("\n"),
    autoH1Breaks: false,
    expectedCount: 3,
    expectedFirstLines: ["# One", "# Two", "# Three"],
    expectedFrontmatter: { 2: { layout: "center" } },
  },
  {
    name: "autoH1Breaks on via global option (frontmatter absent)",
    md: "# One\n\nBody\n\n# Two\n\nBody\n\n# Three",
    autoH1Breaks: true,
    expectedCount: 3,
    expectedFirstLines: ["# One", "# Two", "# Three"],
  },
  {
    name: "slides-ng-auto-h1-breaks: false in frontmatter overrides global autoH1Breaks: true",
    md: [
      "---",
      "slides-ng-auto-h1-breaks: false",
      "---",
      "",
      "# One",
      "",
      "# Two",
    ].join("\n"),
    autoH1Breaks: true,
    expectedCount: 1,
    expectedFirstLines: ["# One"],
  },
  {
    name: "slide 0 starting with a fenced code block followed by --",
    md: [
      "```ts",
      "const a = 1;",
      "```",
      "",
      "--",
      "",
      "# Sub-slide 1",
      "",
      "---",
      "",
      "# Slide 1",
    ].join("\n"),
    expectedCount: 2,
    expectedFirstLines: ["```ts", "# Slide 1"],
  },
  {
    name: "leading empty -- sub-slide is skipped consistently",
    md: ["--", "", "# First real v0", "", "---", "", "# Slide 1"].join("\n"),
    expectedCount: 2,
    expectedFirstLines: ["# First real v0", "# Slide 1"],
  },
];

describe("table-driven agreement across parseDeck, findSlideRanges, slideIndexFromCursor, and sourceLineForSlide", () => {
  for (const tc of CONSISTENCY_CASES) {
    for (const variant of ["lf", "crlf", "no-trailing-nl"] as const) {
      const md =
        variant === "lf"
          ? tc.md
          : variant === "crlf"
            ? tc.md.replace(/\r?\n/g, "\r\n")
            : tc.md.replace(/(?:\r?\n)+$/, "");
      // Skip no-trailing-nl variant if stripping newline changes trailing-`---` semantics test already covered
      if (variant === "no-trailing-nl" && tc.name.includes("trailing ---")) {
        continue;
      }

      test(`${tc.name} [${variant}]`, () => {
        const opts =
          tc.autoH1Breaks !== undefined
            ? { autoH1Breaks: tc.autoH1Breaks }
            : {};
        const deck = parseDeck(md, "test.md", opts);
        const ranges = findSlideRanges(md, opts);

        expect(deck.slides.length).toBe(tc.expectedCount);
        expect(ranges.length).toBe(tc.expectedCount);

        const rawLines = md.split("\n").map((l) => l.replace(/\r$/, ""));

        for (let h = 0; h < tc.expectedCount; h++) {
          const line = sourceLineForSlide(md, h, 0, opts);
          const expectedLineText = tc.expectedFirstLines[h];
          // For empty slides (expected "---"), just verify round-trip stays within slide bounds.
          if (expectedLineText !== "---") {
            expect(rawLines[line]).toBe(expectedLineText);
          }
          expect(slideIndexFromCursor(md, line, opts)).toBe(h);
        }

        if (tc.expectedFrontmatter) {
          for (const [idxStr, expectedFm] of Object.entries(
            tc.expectedFrontmatter
          )) {
            expect(deck.slides[Number(idxStr)].frontmatter).toEqual(expectedFm);
          }
        }
      });
    }
  }
});

describe("real deck regressions", () => {
  test("e2e-vault/Decks/01-conference-talk.md includes 'Who am I' and all counters agree on 10 slides", () => {
    const md = readFileSync("e2e-vault/Decks/01-conference-talk.md", "utf8");
    const deck = parseDeck(md, "e2e-vault/Decks/01-conference-talk.md");
    const ranges = findSlideRanges(md);
    expect(deck.slides.length).toBe(10);
    expect(ranges.length).toBe(10);
    expect(deck.slides[1].content).toContain("## Who am I");
    expect(deck.slides[2].content).toContain("## Today's agenda");
    expect(deck.slides[2].frontmatter).toEqual({});

    const lines = md.split("\n");
    expect(lines[sourceLineForSlide(md, 1, 0)]).toBe("## Who am I");
    expect(lines[sourceLineForSlide(md, 2, 0)]).toBe("## Today's agenda");
    expect(slideIndexFromCursor(md, sourceLineForSlide(md, 1, 0))).toBe(1);
    expect(slideIndexFromCursor(md, sourceLineForSlide(md, 2, 0))).toBe(2);
  });

  test("Decks/fixtures/13-layouts.md keeps all 8 slides and all counters agree", () => {
    const md = readFileSync("Decks/fixtures/13-layouts.md", "utf8");
    const deck = parseDeck(md, "Decks/fixtures/13-layouts.md");
    const ranges = findSlideRanges(md);
    expect(deck.slides.length).toBe(8);
    expect(ranges.length).toBe(8);
    expect(deck.slides[1].frontmatter).toEqual({ layout: "center" });
    const lines = md.split("\n");
    expect(lines[sourceLineForSlide(md, 1, 0)]).toBe("## Center layout");
    expect(slideIndexFromCursor(md, sourceLineForSlide(md, 1, 0))).toBe(1);
  });

  test("Decks/07-kitchen-sink.md keeps 18 slides and all counters agree on ----", () => {
    const md = readFileSync("Decks/07-kitchen-sink.md", "utf8");
    const deck = parseDeck(md, "Decks/07-kitchen-sink.md");
    const ranges = findSlideRanges(md);
    expect(deck.slides.length).toBe(18);
    expect(ranges.length).toBe(18);
  });
});

describe("note-editing safety with per-slide settings, global autoH1Breaks, and vertical slides", () => {
  test("replaceSlideNotes on a slide with per-slide settings writes into slide body, not into settings block", () => {
    const md = [
      "# S0",
      "",
      "---",
      "layout: center",
      "---",
      "",
      "# S1",
      "",
      "---",
      "",
      "# S2",
    ].join("\n");

    const updated = replaceSlideNotes(md, 1, "Note for S1");
    // Settings block must stay untouched
    expect(updated).toContain("---\nlayout: center\n---");
    // Note must land between # S1 and # S2
    const s1Idx = updated.indexOf("# S1");
    const noteIdx = updated.indexOf("<!-- Note for S1 -->");
    const s2Idx = updated.indexOf("# S2");
    expect(noteIdx).toBeGreaterThan(s1Idx);
    expect(noteIdx).toBeLessThan(s2Idx);
    // Re-parsing must preserve layout: center and 3 slides
    const reparsed = parseDeck(updated);
    expect(reparsed.slides.length).toBe(3);
    expect(reparsed.slides[1].frontmatter).toEqual({ layout: "center" });
    expect(reparsed.slides[1].note).toBe("Note for S1");
  });

  test("readSlideNotes / replaceSlideNotes respect global autoH1Breaks option", () => {
    const md = "# A\n\nBody A\n\n# B\n\nBody B\n\n# C\n\nBody C";
    const updated = replaceSlideNotes(md, 1, "Note B", { autoH1Breaks: true });

    expect(updated).toContain("<!-- Note B -->");
    const bodyBIdx = updated.indexOf("Body B");
    const noteIdx = updated.indexOf("<!-- Note B -->");
    const slideCIdx = updated.indexOf("# C");
    expect(noteIdx).toBeGreaterThan(bodyBIdx);
    expect(noteIdx).toBeLessThan(slideCIdx);
    expect(readSlideNotes(updated, 1, { autoH1Breaks: true })).toBe("Note B");
  });

  test("readSlideNotes / replaceSlideNotes target the active vertical sub-slide instead of always the last one", () => {
    const md = [
      "# Top (v=0)",
      "",
      "Top body",
      "",
      "<!-- v0 note -->",
      "",
      "--",
      "",
      "# Bottom (v=1)",
      "",
      "Bottom body",
      "",
      "<!-- v1 note -->",
    ].join("\n");

    expect(readSlideNotes(md, 0, { verticalIdx: 0 })).toBe("v0 note");
    expect(readSlideNotes(md, 0, { verticalIdx: 1 })).toBe("v1 note");

    const updatedV0 = replaceSlideNotes(md, 0, "updated v0", { verticalIdx: 0 });
    expect(updatedV0).toContain("<!-- updated v0 -->");
    expect(updatedV0).not.toContain("<!-- v0 note -->");
    expect(updatedV0).toContain("<!-- v1 note -->");
    expect(updatedV0.indexOf("<!-- updated v0 -->")).toBeLessThan(
      updatedV0.indexOf("\n--\n")
    );

    const updatedV1 = replaceSlideNotes(md, 0, "updated v1", { verticalIdx: 1 });
    expect(updatedV1).toContain("<!-- v0 note -->");
    expect(updatedV1).toContain("<!-- updated v1 -->");
    expect(updatedV1).not.toContain("<!-- v1 note -->");
    expect(updatedV1.indexOf("<!-- updated v1 -->")).toBeGreaterThan(
      updatedV1.indexOf("\n--\n")
    );
  });

  test("resolveTargetSlideRange refuses to resolve when file and preview counts diverge or sub-slide is missing", () => {
    const md = "# A\n\n---\n\n# B\n\n--\n\n## B1";
    // Matches preview (2 horizontal, 3 total)
    expect(
      resolveTargetSlideRange(md, 1, {
        verticalIdx: 1,
        expectedHorizontalCount: 2,
        expectedTotalSlides: 3,
      }).range
    ).not.toBeNull();
    // Horizontal count mismatch (preview thought 3 slides, disk has 2)
    const hMismatch = resolveTargetSlideRange(md, 1, {
      verticalIdx: 0,
      expectedHorizontalCount: 3,
      expectedTotalSlides: 4,
    });
    expect(hMismatch.range).toBeNull();
    expect(hMismatch.reason).toBeDefined();
    // Vertical sub-slide out of range
    const vOutOfRange = resolveTargetSlideRange(md, 0, {
      verticalIdx: 1,
      expectedHorizontalCount: 2,
      expectedTotalSlides: 3,
    });
    expect(vOutOfRange.range).toBeNull();
    expect(vOutOfRange.reason).toBeDefined();
    // Out-of-range verticalIdx in replaceSlideNotes writes nothing
    expect(replaceSlideNotes(md, 0, "should not write", { verticalIdx: 5 })).toBe(
      md
    );
  });
});
