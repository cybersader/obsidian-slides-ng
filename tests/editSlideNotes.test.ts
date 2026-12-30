import { test, expect, describe } from "bun:test";
import {
  findNotesSpan,
  findSlideRanges,
  readSlideNotes,
  replaceSlideNotes,
  replaceSlideNotesSafe,
  SlideNotesSaveError,
} from "../src/parser/editSlideNotes";
import { parseDeck } from "../src/parser/parseDeck";
import { renderDeck } from "../src/render/renderDeck";

const DECK = [
  "---",
  "theme: black",
  "---",
  "",
  "# Slide 1",
  "",
  "Content A",
  "",
  "<!-- note for slide 1 -->",
  "",
  "---",
  "",
  "# Slide 2",
  "",
  "Content B",
  "",
  "---",
  "",
  "# Slide 3",
  "",
  "Content C",
  "",
  "<!-- slide data-auto-animate -->",
  "<!-- last note -->",
  "",
].join("\n");

describe("findSlideRanges", () => {
  test("returns one range per slide (skipping frontmatter)", () => {
    const ranges = findSlideRanges(DECK);
    expect(ranges.length).toBe(3);
  });

  test("excludes the YAML frontmatter from the first slide's range", () => {
    const ranges = findSlideRanges(DECK);
    // Line 3 is the closing `---`; first slide starts at line 4.
    expect(ranges[0].startLine).toBe(3);
  });

  test("works without frontmatter", () => {
    const deck = "# A\n---\n# B";
    const ranges = findSlideRanges(deck);
    expect(ranges.length).toBe(2);
  });

  test("ignores `---` inside code fences", () => {
    const deck = "# Slide 1\n```\n---\n```\n# Still slide 1";
    const ranges = findSlideRanges(deck);
    expect(ranges.length).toBe(1);
  });
});

describe("readSlideNotes", () => {
  test("reads the trailing comment as notes", () => {
    expect(readSlideNotes(DECK, 0)).toBe("note for slide 1");
  });

  test("returns empty string for a slide with no notes", () => {
    expect(readSlideNotes(DECK, 1)).toBe("");
  });

  test("returns the LAST comment when annotations precede it", () => {
    expect(readSlideNotes(DECK, 2)).toBe("last note");
  });

  test("returns empty for out-of-range index", () => {
    expect(readSlideNotes(DECK, 99)).toBe("");
    expect(readSlideNotes(DECK, -1)).toBe("");
  });
});

describe("replaceSlideNotes — replace existing", () => {
  test("replaces the existing comment in-place", () => {
    const updated = replaceSlideNotes(DECK, 0, "new note");
    expect(updated).toContain("<!-- new note -->");
    expect(updated).not.toContain("<!-- note for slide 1 -->");
  });

  test("preserves all other slides verbatim", () => {
    const updated = replaceSlideNotes(DECK, 0, "X");
    expect(updated).toContain("# Slide 2");
    expect(updated).toContain("Content B");
    expect(updated).toContain("# Slide 3");
    expect(updated).toContain("<!-- last note -->");
  });

  test("trims leading/trailing whitespace in new notes", () => {
    const updated = replaceSlideNotes(DECK, 0, "   spaced  ");
    expect(updated).toContain("<!-- spaced -->");
  });

  test("preserves newlines via slidev multi-line comment format (v0.11.16)", () => {
    const updated = replaceSlideNotes(DECK, 0, "line one\nline two");
    // Multi-line input must NOT be flattened to a single line.
    expect(updated).not.toContain("<!-- line one line two -->");
    // It should be written as the slidev convention: opening `<!--`
    // on one line, content lines verbatim, closing `-->` on its own.
    expect(updated).toContain("<!--\nline one\nline two\n-->");
    // And the old single-line comment must be gone.
    expect(updated).not.toContain("<!-- note for slide 1 -->");
  });

  test("empty newNotes removes the comment line entirely", () => {
    const updated = replaceSlideNotes(DECK, 0, "");
    expect(updated).not.toContain("note for slide 1");
    // Slide 1 content should still be intact.
    expect(updated).toContain("# Slide 1");
    expect(updated).toContain("Content A");
  });
});

describe("replaceSlideNotes — insert new", () => {
  test("inserts a comment when no notes exist on the target slide", () => {
    const updated = replaceSlideNotes(DECK, 1, "added later");
    expect(updated).toContain("<!-- added later -->");
    // It should appear AFTER Content B and BEFORE the next `---`.
    const updatedLines = updated.split("\n");
    const noteIdx = updatedLines.findIndex((l) => l.trim() === "<!-- added later -->");
    const contentBIdx = updatedLines.findIndex((l) => l.trim() === "Content B");
    expect(noteIdx).toBeGreaterThan(contentBIdx);
  });

  test("does NOT touch the slide annotation comment when inserting near it", () => {
    const updated = replaceSlideNotes(DECK, 2, "replacement note");
    expect(updated).toContain("<!-- slide data-auto-animate -->");
    expect(updated).toContain("<!-- replacement note -->");
    expect(updated).not.toContain("<!-- last note -->");
  });

  test("inserting into a slide with no trailing newline still works", () => {
    const deck = "# Slide 1\nContent\n---\n# Slide 2\nMore";
    const updated = replaceSlideNotes(deck, 1, "tail note");
    expect(updated).toContain("<!-- tail note -->");
  });

  test("empty newNotes on a slide with no notes is a no-op", () => {
    const before = DECK;
    const after = replaceSlideNotes(DECK, 1, "");
    expect(after).toBe(before);
  });
});

describe("replaceSlideNotes — auto-h1-breaks decks (v0.11.14)", () => {
  // User-reported bug: editing notes on a deck that uses
  // `slides-ng-auto-h1-breaks: true` and no `---` separators
  // silently does nothing. Cause: findSlideRanges only counts `---`
  // separators and sees the whole deck as one slide, so any
  // currentIdx > 0 is out of range. Need to apply the auto-h1-
  // breaks transformation before slicing.
  const AUTO_DECK = [
    "---",
    "slides-ng-auto-h1-breaks: true",
    "---",
    "",
    "# Slide A",
    "",
    "body A",
    "",
    "# Slide B",
    "",
    "body B",
    "",
    "# Slide C",
    "",
    "body C",
  ].join("\n");

  test("inserts a note on the SECOND slide (idx 1) of an auto-h1-breaks deck", () => {
    const updated = replaceSlideNotes(AUTO_DECK, 1, "note for B");
    expect(updated).toContain("<!-- note for B -->");
    // The note must appear AFTER `body B` and BEFORE `# Slide C`.
    const lines = updated.split("\n");
    const noteIdx = lines.findIndex((l) => l.trim() === "<!-- note for B -->");
    const bodyBIdx = lines.findIndex((l) => l.trim() === "body B");
    const slideCIdx = lines.findIndex((l) => l.trim() === "# Slide C");
    expect(noteIdx).toBeGreaterThan(bodyBIdx);
    expect(noteIdx).toBeLessThan(slideCIdx);
  });

  test("inserts a note on the THIRD slide (idx 2) of an auto-h1-breaks deck", () => {
    const updated = replaceSlideNotes(AUTO_DECK, 2, "note for C");
    expect(updated).toContain("<!-- note for C -->");
    // The note must appear AFTER `body C` (at end of file).
    const lines = updated.split("\n");
    const noteIdx = lines.findIndex((l) => l.trim() === "<!-- note for C -->");
    const bodyCIdx = lines.findIndex((l) => l.trim() === "body C");
    expect(noteIdx).toBeGreaterThan(bodyCIdx);
  });

  test("readSlideNotes correctly extracts notes from an auto-h1-breaks deck slide", () => {
    const deckWithNote = [
      "---",
      "slides-ng-auto-h1-breaks: true",
      "---",
      "",
      "# A",
      "<!-- note A -->",
      "",
      "# B",
      "<!-- note B -->",
    ].join("\n");
    expect(readSlideNotes(deckWithNote, 0)).toBe("note A");
    expect(readSlideNotes(deckWithNote, 1)).toBe("note B");
  });
});

describe("replaceSlideNotes / readSlideNotes — multi-line notes (v0.11.16)", () => {
  test("round-trips a 3-line note: write multi-line, read it back intact", () => {
    const written = replaceSlideNotes(DECK, 1, "one\ntwo\nthree");
    expect(readSlideNotes(written, 1)).toBe("one\ntwo\nthree");
  });

  test("replacing an existing single-line note with multi-line replaces in-place", () => {
    // Slide 0 has the existing `<!-- note for slide 1 -->`.
    const updated = replaceSlideNotes(DECK, 0, "first\nsecond");
    // The old single-line comment is gone.
    expect(updated).not.toContain("<!-- note for slide 1 -->");
    // Multi-line block is present.
    expect(updated).toContain("<!--\nfirst\nsecond\n-->");
    // And reading it back gives the same multi-line content.
    expect(readSlideNotes(updated, 0)).toBe("first\nsecond");
  });

  test("replacing an existing multi-line note with single-line collapses back to single-line", () => {
    const ml = replaceSlideNotes(DECK, 0, "a\nb");
    const sl = replaceSlideNotes(ml, 0, "just one line");
    expect(sl).toContain("<!-- just one line -->");
    // No leftover multi-line comment block.
    expect(sl).not.toContain("<!--\na\nb\n-->");
  });

  test("reads a slidev-style multi-line note already in the file", () => {
    const deck = [
      "# A",
      "",
      "body",
      "",
      "<!--",
      "alpha",
      "beta",
      "gamma",
      "-->",
    ].join("\n");
    expect(readSlideNotes(deck, 0)).toBe("alpha\nbeta\ngamma");
  });

  test("empty multi-line note removes the comment block entirely", () => {
    const withMulti = replaceSlideNotes(DECK, 1, "first\nsecond");
    expect(withMulti).toContain("<!--\nfirst\nsecond\n-->");
    const cleared = replaceSlideNotes(withMulti, 1, "");
    expect(cleared).not.toContain("<!--\nfirst\nsecond\n-->");
    expect(cleared).not.toContain("alpha");
    expect(readSlideNotes(cleared, 1)).toBe("");
  });
});

describe("replaceSlideNotes — out-of-range indices", () => {
  test("idx ≥ slideCount refuses to save", () => {
    expect(() => replaceSlideNotes(DECK, 99, "x")).toThrow("Nothing was saved");
  });
  test("idx < 0 refuses to save", () => {
    expect(() => replaceSlideNotes(DECK, -1, "x")).toThrow("Nothing was saved");
  });
});

describe("safe note edits — data-loss regressions", () => {
  test("bug 1: earlier multi-line comment + body + note starting on <!-- line preserves body", () => {
    const md = [
      "# Slide 0",
      "",
      "<!--",
      "internal todo",
      "-->",
      "",
      "IMPORTANT SLIDE CONTENT",
      "MORE IMPORTANT CONTENT",
      "",
      "<!-- line 1 of note",
      "line 2 of note",
      "-->",
    ].join("\n");

    expect(readSlideNotes(md, 0)).toBe("line 1 of note\nline 2 of note");

    const updated = replaceSlideNotes(md, 0, "Updated note");
    expect(updated).toContain("<!--\ninternal todo\n-->");
    expect(updated).toContain("IMPORTANT SLIDE CONTENT\nMORE IMPORTANT CONTENT");
    expect(updated).toContain("<!-- Updated note -->");
    expect(updated).not.toContain("line 1 of note");
    expect(readSlideNotes(updated, 0)).toBe("Updated note");
  });

  test("bug 2: two comments on one line preserves visible text between them", () => {
    const md = "# Slide 0\n\n<!-- a --> IMPORTANT VISIBLE TEXT <!-- b -->";
    expect(readSlideNotes(md, 0)).toBe("b");

    const updated = replaceSlideNotes(md, 0, "Updated note");
    expect(updated).toContain("<!-- a --> IMPORTANT VISIBLE TEXT");
    expect(updated).toContain("<!-- Updated note -->");
    expect(readSlideNotes(updated, 0)).toBe("Updated note");

    const cleared = replaceSlideNotes(updated, 0, "");
    expect(cleared).toContain("<!-- a --> IMPORTANT VISIBLE TEXT");
    expect(cleared).not.toContain("Updated note");
    expect(readSlideNotes(cleared, 0)).toBe("");
  });

  test("bug 3: colon-form slide and element annotations are never shown or overwritten as notes", () => {
    const slideAnn = '# Slide 0\n\nBody\n\n<!-- slide: class="hero" -->';
    expect(readSlideNotes(slideAnn, 0)).toBe("");
    const savedSlide = replaceSlideNotes(slideAnn, 0, "Real speaker note");
    expect(savedSlide).toContain('<!-- slide: class="hero" -->');
    expect(savedSlide).toContain("<!-- Real speaker note -->");
    expect(readSlideNotes(savedSlide, 0)).toBe("Real speaker note");

    const clearedSlide = replaceSlideNotes(slideAnn, 0, "");
    expect(clearedSlide).toBe(slideAnn);

    const elemAnn = '# Slide 0\n\nParagraph\n<!-- element: class="fragment" -->';
    expect(readSlideNotes(elemAnn, 0)).toBe("");
    const savedElem = replaceSlideNotes(elemAnn, 0, "Elem slide note");
    expect(savedElem).toContain('<!-- element: class="fragment" -->');
    expect(savedElem).toContain("<!-- Elem slide note -->");
    expect(readSlideNotes(savedElem, 0)).toBe("Elem slide note");
  });

  test("annotation following an earlier note loses neither comment and matches renderer", () => {
    const md = [
      "# Demo",
      "",
      "Body",
      "",
      "<!-- earlier note -->",
      '<!-- slide: class="hero" -->',
    ].join("\n");

    // Renderer today sees last comment as slide annotation -> no active note.
    const parsedBefore = parseDeck(md);
    expect(parsedBefore.slides[0].note).toBeUndefined();
    expect(readSlideNotes(md, 0)).toBe("");

    const updated = replaceSlideNotes(md, 0, "New trailing note");
    expect(updated).toContain("<!-- earlier note -->");
    expect(updated).toContain('<!-- slide: class="hero" -->');
    expect(updated).toContain("<!-- New trailing note -->");
    expect(readSlideNotes(updated, 0)).toBe("New trailing note");
    expect(parseDeck(updated).slides[0].note).toBe("New trailing note");
  });

  test("slide: notes=... annotation reads the same note the renderer shows and preserves other attrs", () => {
    const md = [
      "# Hero",
      "",
      "Body",
      "",
      '<!-- slide: class="hero" notes="Welcome audience" -->',
    ].join("\n");

    expect(readSlideNotes(md, 0)).toBe("Welcome audience");
    // Unchanged save must leave file byte-for-byte identical.
    expect(replaceSlideNotes(md, 0, "Welcome audience")).toBe(md);

    // Updating keeps the annotation untouched and overrides via trailing note.
    const updated = replaceSlideNotes(md, 0, "Updated welcome");
    expect(updated).toContain('<!-- slide: class="hero" notes="Welcome audience" -->');
    expect(updated).toContain("<!-- Updated welcome -->");
    expect(readSlideNotes(updated, 0)).toBe("Updated welcome");
    const html = renderDeck(updated, "deck.md");
    expect(html).toContain("Updated welcome");
    expect(html).toContain('class="hero"');

    // Clearing removes only the notes attr and keeps class="hero".
    const cleared = replaceSlideNotes(updated, 0, "");
    expect(cleared).toContain('<!-- slide: class="hero" -->');
    expect(cleared).not.toContain("Updated welcome");
    expect(cleared).not.toContain("Welcome audience");
    expect(readSlideNotes(cleared, 0)).toBe("");
    const clearedHtml = renderDeck(cleared, "deck.md");
    expect(clearedHtml).not.toContain('<aside class="notes">');
    expect(clearedHtml).toContain('class="hero"');
  });

  test("code fences containing <!-- or comments are skipped when finding notes", () => {
    const md = [
      "# Code",
      "",
      "```html",
      "<!--",
      "unclosed inside fence",
      "```",
      "",
      "Visible body",
      "",
      "<!-- start on first line",
      "second line",
      "-->",
    ].join("\n");

    expect(readSlideNotes(md, 0)).toBe("start on first line\nsecond line");
    const updated = replaceSlideNotes(md, 0, "updated");
    expect(updated).toContain("<!--\nunclosed inside fence\n```");
    expect(updated).toContain("Visible body");
    expect(updated).toContain("<!-- updated -->");

    const fenceAtEnd = [
      "# Code only",
      "",
      "~~~html",
      "<!-- comment inside tilde fence -->",
      "~~~",
    ].join("\n");
    expect(readSlideNotes(fenceAtEnd, 0)).toBe("");
    const withNote = replaceSlideNotes(fenceAtEnd, 0, "added");
    expect(withNote).toContain("<!-- comment inside tilde fence -->");
    expect(readSlideNotes(withNote, 0)).toBe("added");

    const unclosedFence = [
      "# Unclosed",
      "",
      "```html",
      "<!-- comment inside unclosed fence -->",
    ].join("\n");
    expect(readSlideNotes(unclosedFence, 0)).toBe("");
  });

  test("existing <!-- slide into the demo slowly --> matches current renderer reclassification", () => {
    const md = "# Demo\n\nBody\n\n<!-- slide into the demo slowly -->";
    // Today parseDeck reclassifies lowercase `slide ...` as an annotation (note === undefined).
    expect(parseDeck(md).slides[0].note).toBeUndefined();
    expect(readSlideNotes(md, 0)).toBe("");

    // Saving a new note starting with lowercase `slide ` round-trips safely without leaking to <section>.
    const base = "# Demo\n\nBody";
    const saved = replaceSlideNotes(base, 0, "slide into the demo slowly");
    expect(readSlideNotes(saved, 0)).toBe("slide into the demo slowly");
    const parsed = parseDeck(saved);
    expect(parsed.slides).toHaveLength(1);
    expect(parsed.slides[0].note).toBeDefined();
    const html = renderDeck(saved, "deck.md");
    expect(html).toContain('<aside class="notes">');
    expect(html).not.toContain("<section into");
  });

  test("bug 4: notes containing -->, ---, and -- round-trip without leaking or splitting slides", () => {
    const base = "# Slide 0\n\nBody\n\n---\n\n# Slide 1\n\nSecond";

    // -->
    const withArrow = replaceSlideNotes(base, 0, "Explain a --> b transition");
    expect(readSlideNotes(withArrow, 0)).toBe("Explain a --> b transition");
    const parsedArrow = parseDeck(withArrow);
    expect(parsedArrow.slides).toHaveLength(2);
    expect(parsedArrow.slides[0].content).not.toContain("b transition");
    const htmlArrow = renderDeck(withArrow, "deck.md");
    expect(htmlArrow).toContain("<aside class=\"notes\">");
    expect(htmlArrow).toContain("Explain a --&gt; b transition");

    // --- on its own line
    const withHr = replaceSlideNotes(base, 0, "First point\n---\nSecond point");
    expect(readSlideNotes(withHr, 0)).toBe("First point\n---\nSecond point");
    expect(parseDeck(withHr).slides).toHaveLength(2);
    expect(findSlideRanges(withHr)).toHaveLength(2);
    expect(renderDeck(withHr, "deck.md")).toContain("<aside class=\"notes\">");

    // -- on its own line
    const withVert = replaceSlideNotes(base, 0, "Top\n--\nBottom");
    expect(readSlideNotes(withVert, 0)).toBe("Top\n--\nBottom");
    expect(parseDeck(withVert).slides).toHaveLength(2);
    const htmlVert = renderDeck(withVert, "deck.md");
    expect(htmlVert).not.toMatch(/<section>\s*<section/);
    expect(htmlVert).toContain("<aside class=\"notes\">");
  });

  test("bug 6: CRLF files keep pure CRLF endings (no bare LF introduced) and preserve EOF", () => {
    const crlfWithEof = "# Slide 1\r\n\r\nBody\r\n\r\n---\r\n\r\n# Slide 2\r\n";
    const inserted = replaceSlideNotes(crlfWithEof, 0, "line 1\nline 2");
    // No bare \n anywhere in the file.
    expect(inserted.replace(/\r\n/g, "")).not.toContain("\n");
    expect(inserted.endsWith("\r\n")).toBe(true);
    expect(readSlideNotes(inserted, 0)).toBe("line 1\nline 2");

    // CRLF file WITHOUT trailing newline at EOF.
    const crlfNoEof = "# Slide 1\r\n\r\nBody";
    const insertedNoEof = replaceSlideNotes(crlfNoEof, 0, "line 1\nline 2");
    expect(insertedNoEof.replace(/\r\n/g, "")).not.toContain("\n");
    expect(insertedNoEof.endsWith("\r\n")).toBe(false);
    expect(insertedNoEof.endsWith("\r")).toBe(false);
    expect(readSlideNotes(insertedNoEof, 0)).toBe("line 1\nline 2");

    // Clearing at EOF on CRLF file without trailing newline leaves no dangling \r.
    const clearedNoEof = replaceSlideNotes(insertedNoEof, 0, "");
    expect(clearedNoEof.replace(/\r\n/g, "")).not.toContain("\n");
    expect(clearedNoEof.endsWith("\r")).toBe(false);
    expect(readSlideNotes(clearedNoEof, 0)).toBe("");
  });

  test("saving an unchanged note leaves the file byte-for-byte unchanged", () => {
    const md = "# Slide 1\r\n\r\nBody\r\n\r\n<!--\r\n  single line in block  \r\n-->\r\n";
    expect(readSlideNotes(md, 0)).toBe("single line in block");
    expect(replaceSlideNotes(md, 0, "single line in block")).toBe(md);
  });

  test("refuses to save notes that cannot be stored safely without breaking slides", () => {
    const twoSlides = "# Slide 1\n\nBody 1\n\n---\n\n# Slide 2\n\n```js\nconst x = 1;\n```";
    expect(() =>
      replaceSlideNotes(twoSlides, 0, "Note with unclosed fence\n```js\nx = 1")
    ).toThrow(SlideNotesSaveError);
    const fenceRes = replaceSlideNotesSafe(
      twoSlides,
      0,
      "Note with unclosed fence\n```js\nx = 1"
    );
    expect(fenceRes.ok).toBe(false);
    if (!fenceRes.ok) {
      expect(fenceRes.reason).toContain("code fence");
    }

    const autoH1 = [
      "---",
      "slides-ng-auto-h1-breaks: true",
      "---",
      "",
      "# Slide 1",
      "",
      "Body 1",
    ].join("\n");
    expect(() => replaceSlideNotes(autoH1, 0, "Line 1\n# Accidental H1")).toThrow(
      SlideNotesSaveError
    );
    const h1Res = replaceSlideNotesSafe(autoH1, 0, "Line 1\n# Accidental H1");
    expect(h1Res.ok).toBe(false);
    if (!h1Res.ok) {
      expect(h1Res.reason).toContain("automatic slide breaks");
    }
  });

  test("findNotesSpan handles trailing multi-line notes that start on the <!-- line", () => {
    const lines = ["# Slide", "", "<!-- first", "second", "-->"];
    const span = findNotesSpan(lines, { startLine: 0, endLine: lines.length });
    expect(span).not.toBeNull();
    expect(span!.startLine).toBe(2);
    expect(span!.endLine).toBe(4);
    expect(span!.content).toBe("first\nsecond");
  });

  test("randomised (fixed seed): outside text unchanged, note round-trips, slide count preserved", () => {
    let state = 0x1337c0de;
    const next = (): number => {
      state = (state + 0x6d2b79f5) | 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const pick = <T>(arr: readonly T[]): T => arr[Math.floor(next() * arr.length)];
    const int = (min: number, max: number): number =>
      min + Math.floor(next() * (max - min + 1));

    const notePool = [
      "",
      "Simple note",
      "Line 1\nLine 2\nLine 3",
      "Explain a --> b transition",
      "First\n---\nSecond",
      "Top\n--\nBottom",
      "Indented\n  --  \n  ---\nEnd",
      "Multiple --> arrows --> here and ---> too",
      "Already escaped --\\> and\n\\---\nand\n\\--",
      "slide into the demo slowly",
      "element of surprise: pause",
      "Slide capitalized is fine",
      "Nested <!-- inner --> example",
      "----\n--- | ---\n--- foo",
    ];

    for (let iter = 0; iter < 150; iter++) {
      const eol = next() < 0.4 ? "\r\n" : "\n";
      const trailingEol = next() < 0.6;
      const hasFm = next() < 0.5;
      const slideCount = int(1, 3);

      const slideChunks: string[] = [];
      const preservedTokensPerSlide: string[][] = [];

      for (let s = 0; s < slideCount; s++) {
        const lines: string[] = [];
        const tokens: string[] = [];

        const title = `# Slide ${iter}-${s}`;
        lines.push(title);
        tokens.push(title);
        lines.push("");

        // Optional earlier comment (single or multi-line)
        if (next() < 0.5) {
          if (next() < 0.5) {
            const c = `<!-- earlier comment ${iter}-${s} -->`;
            lines.push(c);
            tokens.push(c);
          } else {
            lines.push("<!--", `earlier block ${iter}-${s}`, "-->");
            tokens.push(`earlier block ${iter}-${s}`);
          }
          lines.push("");
        }

        // Optional fenced code block with tricky content
        if (next() < 0.5) {
          const fence = next() < 0.5 ? "```" : "~~~";
          lines.push(`${fence}html`);
          const fakeComment = `<!-- fake comment ${iter}-${s} -->`;
          lines.push(fakeComment);
          tokens.push(fakeComment);
          if (fence === "```") {
            lines.push("---");
          }
          lines.push(fence);
          lines.push("");
        }

        // Body text (sometimes with inline code or inline comment)
        const body =
          next() < 0.35
            ? `Body ${iter}-${s} with \`<!--\` inline`
            : `Body paragraph ${iter}-${s}`;
        lines.push(body);
        tokens.push(body);

        // Optional annotation (space or colon form, slide or element)
        const annKind = pick(["none", "slide-space", "slide-colon", "elem-colon"] as const);
        if (annKind !== "none") {
          lines.push("");
          const ann =
            annKind === "slide-space"
              ? `<!-- slide class="cls-${s}" -->`
              : annKind === "slide-colon"
              ? `<!-- slide: class="cls-${s}" -->`
              : `<!-- element: class="frag-${s}" -->`;
          lines.push(ann);
          tokens.push(ann);
        }

        // Optional trailing note (various formats)
        const noteStyle = pick([
          "none",
          "single",
          "multiline",
          "multiline-opening",
          "inline-two-comments",
          "note-then-annotation",
        ] as const);

        if (noteStyle === "single") {
          lines.push("", `<!-- initial note ${iter}-${s} -->`);
        } else if (noteStyle === "multiline") {
          lines.push("", "<!--", `ml1 ${iter}-${s}`, `ml2 ${iter}-${s}`, "-->");
        } else if (noteStyle === "multiline-opening") {
          lines.push("", `<!-- open1 ${iter}-${s}`, `open2 ${iter}-${s}`, "-->");
        } else if (noteStyle === "inline-two-comments") {
          const keep = `<!-- a${s} --> KEEP-${iter}-${s}`;
          lines.push("", `${keep} <!-- tail ${iter}-${s} -->`);
          tokens.push(keep);
        } else if (noteStyle === "note-then-annotation") {
          const keptNote = `<!-- kept-before-ann ${iter}-${s} -->`;
          const keptAnn = `<!-- slide: data-id="id-${s}" -->`;
          lines.push("", keptNote, keptAnn);
          tokens.push(keptNote, keptAnn);
        }

        slideChunks.push(lines.join(eol));
        preservedTokensPerSlide.push(tokens);
      }

      const parts: string[] = [];
      if (hasFm) {
        parts.push(["---", "slides-ng-theme: black", "---"].join(eol));
      }
      parts.push(slideChunks.join(`${eol}${eol}---${eol}${eol}`));
      const deck = parts.join(`${eol}${eol}`) + (trailingEol ? eol : "");

      const beforeSlides = parseDeck(deck).slides.length;
      const beforeRanges = findSlideRanges(deck);
      const beforeRawLines = deck.split("\n");
      const targetIdx = int(0, slideCount - 1);
      const newNote = next() < 0.15 ? readSlideNotes(deck, targetIdx) : pick(notePool);

      const updated = replaceSlideNotes(deck, targetIdx, newNote);

      // 1. Everything outside the note is unchanged (including byte-for-byte
      //    check on all lines outside the target slide, EOLs, and preserved tokens).
      if (newNote.trim() === readSlideNotes(deck, targetIdx)) {
        expect(updated).toBe(deck);
      }
      const afterRanges = findSlideRanges(updated);
      expect(afterRanges.length).toBe(beforeRanges.length);
      const afterRawLines = updated.split("\n");
      // Lines before the target slide are byte-for-byte identical.
      expect(afterRawLines.slice(0, afterRanges[targetIdx].startLine)).toEqual(
        beforeRawLines.slice(0, beforeRanges[targetIdx].startLine)
      );
      // Lines after the target slide are byte-for-byte identical.
      expect(afterRawLines.slice(afterRanges[targetIdx].endLine)).toEqual(
        beforeRawLines.slice(beforeRanges[targetIdx].endLine)
      );
      for (let s = 0; s < slideCount; s++) {
        for (const tok of preservedTokensPerSlide[s]) {
          if (!updated.includes(tok)) {
            throw new Error(
              `Iter ${iter} slide ${targetIdx}: lost token ${JSON.stringify(tok)}\n` +
                `Original:\n${deck}\n\nUpdated:\n${updated}`
            );
          }
        }
      }
      // Line endings stay consistent with deck EOL and EOF trailing newline is preserved.
      if (eol === "\r\n") {
        expect(updated.replace(/\r\n/g, "")).not.toContain("\n");
        expect(updated.endsWith("\r")).toBe(false);
      } else {
        expect(updated).not.toContain("\r");
      }
      expect(updated.endsWith(eol)).toBe(trailingEol);

      // 2. The note reads back exactly.
      expect(readSlideNotes(updated, targetIdx)).toBe(newNote.trim());

      // 3. parseDeck still sees the same number of slides.
      expect(parseDeck(updated).slides.length).toBe(beforeSlides);
    }
  });
});
