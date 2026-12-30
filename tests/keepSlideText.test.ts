import { test, expect, describe, spyOn, afterEach } from "bun:test";
import { renderDeck } from "../src/render/renderDeck";
import { parseDeck } from "../src/parser/parseDeck";
import { splitSlots, hasSlots } from "../src/render/slots";
import { applyLayout, KNOWN_LAYOUTS } from "../src/render/layouts";
import {
  extractSlideAttrs,
  applyElementAnnotations,
  parseAnnotationComment,
  isAnnotationComment,
} from "../src/parser/annotations";

/** Extract the <div class="slides">...</div> region from a rendered deck HTML. */
function slidesRegion(html: string): string {
  const start = html.indexOf('<div class="slides">');
  const end = html.indexOf("<script>", start);
  return start >= 0 && end > start ? html.slice(start, end) : html;
}

/** Extract the first <section ...>...</section> from rendered deck HTML. */
function firstSection(html: string): string {
  const region = slidesRegion(html);
  const m = region.match(/<section\b[^>]*>[\s\S]*?<\/section>/);
  return m ? m[0] : "";
}

/** Extract the opening <section ...> tag of the first slide. */
function firstSectionOpenTag(html: string): string {
  const sec = firstSection(html);
  const m = sec.match(/^<section\b[^>]*>/);
  return m ? m[0] : "";
}

/** Extract the visible layout wrapper (excluding <aside class="notes">). */
function visibleLayoutHtml(html: string): string {
  const sec = firstSection(html);
  return sec.replace(/<aside class="notes">[\s\S]*?<\/aside>/g, "");
}

/** Extract <aside class="notes">...</aside> content if present. */
function firstNotesHtml(html: string): string | null {
  const sec = firstSection(html);
  const m = sec.match(/<aside class="notes">([\s\S]*?)<\/aside>/);
  return m ? m[1] : null;
}

/** Count non-overlapping occurrences of `needle` in `haystack`. */
function countOccurrences(haystack: string, needle: string): number {
  let count = 0;
  let pos = 0;
  while (true) {
    const idx = haystack.indexOf(needle, pos);
    if (idx === -1) break;
    count++;
    pos = idx + needle.length;
  }
  return count;
}

describe("Item 20 — two-cols preserves text before ::left:: and supports Slidev style", () => {
  afterEach(() => {
    if ((console.warn as unknown as { mockRestore?: () => void }).mockRestore) {
      (console.warn as unknown as { mockRestore: () => void }).mockRestore();
    }
  });

  test("Slidev style: text before ::right:: (no ::left::) renders in left column", () => {
    const spy = spyOn(console, "warn").mockImplementation(() => undefined);
    const md = `---
layout: two-cols
---

Left col Slidev style

::right::

Right col
`;
    const html = renderDeck(md);
    const sec = visibleLayoutHtml(html);
    expect(sec).toContain('data-layout="two-cols"');
    const leftStart = sec.indexOf("slides-ng-col-left");
    const rightStart = sec.indexOf("slides-ng-col-right");
    expect(leftStart).toBeGreaterThan(-1);
    expect(rightStart).toBeGreaterThan(leftStart);
    expect(sec.slice(leftStart, rightStart)).toContain("Left col Slidev style");
    expect(sec.slice(rightStart)).toContain("Right col");
    expect(spy).not.toHaveBeenCalled();
  });

  test("text before ::left:: AND under ::left:: renders both in order (header above columns)", () => {
    const md = `---
layout: two-cols
---

# Two columns title

Intro paragraph before left

::left::

Left body

::right::

Right body
`;
    const html = renderDeck(md);
    const sec = visibleLayoutHtml(html);
    expect(sec).toContain('data-layout="two-cols"');
    expect(sec).toContain("slides-ng-cols-2");
    expect(sec).toContain("Two columns title");
    expect(sec).toContain("Intro paragraph before left");
    expect(sec).toContain("Left body");
    expect(sec).toContain("Right body");
    expect(sec.indexOf("Two columns title")).toBeLessThan(sec.indexOf("Left body"));
    expect(sec.indexOf("Left body")).toBeLessThan(sec.indexOf("Right body"));
  });

  test("two-cols with only default text (no slot markers) still shows the text", () => {
    const spy = spyOn(console, "warn").mockImplementation(() => undefined);
    const md = `---
layout: two-cols
---

Only default content here
`;
    const html = renderDeck(md);
    const sec = visibleLayoutHtml(html);
    expect(sec).toContain("Only default content here");
    expect(spy).toHaveBeenCalled();
  });
});

describe("Item 21 — unused or misspelled column markers still show text in order", () => {
  test("::left:: on default layout shows all text in written order", () => {
    const md = `# Default layout

First visible

::left::

Middle under left

::default::

Final text
`;
    const html = renderDeck(md);
    const sec = visibleLayoutHtml(html);
    expect(sec).toContain("First visible");
    expect(sec).toContain("Middle under left");
    expect(sec).toContain("Final text");
    expect(sec.indexOf("First visible")).toBeLessThan(sec.indexOf("Middle under left"));
    expect(sec.indexOf("Middle under left")).toBeLessThan(sec.indexOf("Final text"));
  });

  test("::rihgt:: typo on two-cols keeps text visible in order", () => {
    const md = `---
layout: two-cols
---

::left::

Left content

::rihgt::

Misspelled right content
`;
    const html = renderDeck(md);
    const sec = visibleLayoutHtml(html);
    expect(sec).toContain("Left content");
    expect(sec).toContain("Misspelled right content");
    expect(sec.indexOf("Left content")).toBeLessThan(sec.indexOf("Misspelled right content"));
  });

  test("::image:: slot on image-left with frontmatter image: does not drop text", () => {
    const md = `---
layout: image-left
image: hero.png
---

Main text

::image::

Caption text under image marker
`;
    const html = renderDeck(md);
    const sec = visibleLayoutHtml(html);
    expect(sec).toContain('src="hero.png"');
    expect(sec).toContain("Main text");
    expect(sec).toContain("Caption text under image marker");
  });

  test("applyLayout directly preserves unconsumed slots on known layouts", () => {
    const def = applyLayout("default", {
      default: "<p>A</p>",
      left: "<p>B</p>",
    });
    expect(def).toContain("<p>A</p>");
    expect(def).toContain("<p>B</p>");

    const cols = applyLayout("two-cols", {
      left: "<p>L</p>",
      rihgt: "<p>R_TYPO</p>",
    });
    expect(cols).toContain("<p>L</p>");
    expect(cols).toContain("<p>R_TYPO</p>");
  });
});

describe("Item 22 — unknown or misspelled layout with slot markers is never blank", () => {
  test("layout: two-col with ::left:: and ::right:: shows all text in written order", () => {
    const md = `---
layout: two-col
---

::left::

Left text

::right::

Right text
`;
    const html = renderDeck(md);
    const sec = visibleLayoutHtml(html);
    expect(sec).toContain('data-layout="two-col"');
    expect(sec).toContain("Left text");
    expect(sec).toContain("Right text");
    expect(sec.indexOf("Left text")).toBeLessThan(sec.indexOf("Right text"));
  });

  test("layout: two-col with repeated interleaved markers keeps exact source order", () => {
    const md = `---
layout: two-col
---

Intro

::left::

Part A

::right::

Part B

::left::

Part C
`;
    const html = renderDeck(md);
    const sec = visibleLayoutHtml(html);
    expect(sec.indexOf("Intro")).toBeLessThan(sec.indexOf("Part A"));
    expect(sec.indexOf("Part A")).toBeLessThan(sec.indexOf("Part B"));
    expect(sec.indexOf("Part B")).toBeLessThan(sec.indexOf("Part C"));
  });

  test("applyLayout directly on unknown layout renders all non-empty slots", () => {
    const html = applyLayout("two-col", {
      default: "",
      left: "<p>L</p>",
      right: "<p>R</p>",
    });
    expect(html).toContain('data-layout="two-col"');
    expect(html).toContain("<p>L</p>");
    expect(html).toContain("<p>R</p>");
  });
});

describe("Item 23 — ::name:: inside code fences is left alone", () => {
  test("backtick code fence with ::left:: and ::right:: is not split", () => {
    const md = `# Docs

\`\`\`markdown
::left::
Left example
::right::
Right example
\`\`\`

After code
`;
    expect(hasSlots(md)).toBe(false);
    const slots = splitSlots(md);
    expect(Object.keys(slots)).toEqual(["default"]);
    expect(slots.default).toContain("::left::");
    expect(slots.default).toContain("Right example");
    expect(slots.default).toContain("After code");

    const html = renderDeck(md);
    const sec = visibleLayoutHtml(html);
    expect(sec).toContain("::left::");
    expect(sec).toContain("Left example");
    expect(sec).toContain("::right::");
    expect(sec).toContain("Right example");
    expect(sec).toContain("After code");
  });

  test("tilde code fence (~~~) with ::left:: is not split", () => {
    const md = `# Docs

~~~markdown
::left::
Tilde example
~~~

After tilde
`;
    expect(hasSlots(md)).toBe(false);
    const html = renderDeck(md);
    const sec = visibleLayoutHtml(html);
    expect(sec).toContain("::left::");
    expect(sec).toContain("Tilde example");
    expect(sec).toContain("After tilde");
  });

  test("4-backtick fence containing 3-backtick fence and ::left:: stays intact", () => {
    const md = `# Docs

\`\`\`\`markdown
\`\`\`
::left::
Nested backtick example
\`\`\`
\`\`\`\`

After nested backtick
`;
    expect(hasSlots(md)).toBe(false);
    const html = renderDeck(md);
    const sec = visibleLayoutHtml(html);
    expect(sec).toContain("::left::");
    expect(sec).toContain("Nested backtick example");
    expect(sec).toContain("After nested backtick");
  });

  test("5-tilde fence containing 3-tilde fence and ::left:: stays intact", () => {
    const md = `# Docs

~~~~~markdown
~~~
::left::
Nested tilde example
~~~
~~~~~

After nested tilde
`;
    expect(hasSlots(md)).toBe(false);
    const html = renderDeck(md);
    const sec = visibleLayoutHtml(html);
    expect(sec).toContain("::left::");
    expect(sec).toContain("Nested tilde example");
    expect(sec).toContain("After nested tilde");
  });
});

describe("Item 24 — <!-- slide ... --> in code fences and inline code is left alone", () => {
  test("backtick code fence keeps <!-- slide ... --> literal and does not mutate <section>", () => {
    const md = `# Docs

\`\`\`markdown
<!-- slide class="hero" data-background-color="red" -->
\`\`\`
`;
    const extracted = extractSlideAttrs(md);
    expect(extracted.attrs).toEqual({});
    expect(extracted.content).toContain(
      '<!-- slide class="hero" data-background-color="red" -->'
    );

    const html = renderDeck(md);
    expect(firstSectionOpenTag(html)).toBe("<section>");
    expect(visibleLayoutHtml(html)).toContain("data-background-color");
    expect(visibleLayoutHtml(html)).toContain("hero");
  });

  test("tilde and 4-backtick nested code fences keep <!-- slide ... --> literal", () => {
    const tilde = `# Docs

~~~markdown
<!-- slide class="tilde-fake" -->
~~~
`;
    expect(extractSlideAttrs(tilde).attrs).toEqual({});
    expect(firstSectionOpenTag(renderDeck(tilde))).toBe("<section>");

    const nested = `# Docs

\`\`\`\`markdown
\`\`\`html
<!-- slide class="nested-fake" -->
\`\`\`
\`\`\`\`
`;
    expect(extractSlideAttrs(nested).attrs).toEqual({});
    expect(firstSectionOpenTag(renderDeck(nested))).toBe("<section>");
  });

  test("inline code (single, double, multi-line backticks) keeps <!-- slide ... --> literal", () => {
    const single = '# Docs\n\nUse `<!-- slide class="hero" -->` to style a slide.\n';
    expect(extractSlideAttrs(single).attrs).toEqual({});
    const singleHtml = renderDeck(single);
    expect(firstSectionOpenTag(singleHtml)).toBe("<section>");
    expect(visibleLayoutHtml(singleHtml)).toContain("slide class=");

    const dbl = '# Docs\n\nUse `` `<!-- slide class="hero" -->` `` to style a slide.\n';
    expect(extractSlideAttrs(dbl).attrs).toEqual({});
    const dblHtml = renderDeck(dbl);
    expect(firstSectionOpenTag(dblHtml)).toBe("<section>");
    expect(visibleLayoutHtml(dblHtml)).toContain("slide class=");

    const multiline = '# Docs\n\nUse `example\n<!-- slide class="hero" -->` here.\n';
    expect(extractSlideAttrs(multiline).attrs).toEqual({});
    const mlHtml = renderDeck(multiline);
    expect(firstSectionOpenTag(mlHtml)).toBe("<section>");
    expect(visibleLayoutHtml(mlHtml)).toContain("slide class=");
  });

  test("<!-- element ... --> inside code fence and inline code is left alone", () => {
    const md = `# Docs

\`\`\`html
<!-- element class="fragment" -->
\`\`\`

And inline \`<!-- element class="fragment" -->\` here.
`;
    const html = renderDeck(md);
    const sec = visibleLayoutHtml(html);
    expect(sec).toMatch(/(?:&lt;|&#x3C;)!-- element class="fragment" --(?:&gt;|>)/);
    expect(sec).toContain("&lt;!-- element class=&quot;fragment&quot; --&gt;");
    expect(sec).not.toMatch(/<(?:h1|pre|p|code)\b[^>]*class="[^"]*\bfragment\b/);
  });

  test("real slide annotation still works after a stray unmatched backtick and with backticks inside notes", () => {
    const stray = '# Title\n\nStray ` backtick.\n\n<!-- slide class="real" -->\n';
    expect(extractSlideAttrs(stray).attrs).toEqual({ class: "real" });

    const withCodeInNotes =
      '# Title\n\nBody\n\n<!-- slide: notes="Stress `extends` as a constraint." -->\n';
    const { attrs } = extractSlideAttrs(withCodeInNotes);
    expect(attrs.notes).toBe("Stress `extends` as a constraint.");
  });
});

describe("Item 25 — prose speaker notes starting with slide/element are preserved", () => {
  test("trailing note starting with lowercase 'slide ' stays a speaker note", () => {
    const md = `# Demo

Content

<!-- slide into the live demo slowly -->
`;
    const parsed = parseDeck(md);
    expect(parsed.slides[0].note).toBe("slide into the live demo slowly");

    const html = renderDeck(md);
    expect(firstSectionOpenTag(html)).toBe("<section>");
    expect(firstNotesHtml(html)).toContain("slide into the live demo slowly");
  });

  test("trailing note starting with lowercase 'element ' stays a speaker note", () => {
    const md = `# Demo

Content

<!-- element of surprise: pause here -->
`;
    const parsed = parseDeck(md);
    expect(parsed.slides[0].note).toBe("element of surprise: pause here");

    const html = renderDeck(md);
    expect(firstSectionOpenTag(html)).toBe("<section>");
    expect(visibleLayoutHtml(html)).toContain("<p>Content</p>");
    expect(firstNotesHtml(html)).toContain("element of surprise: pause here");
  });

  test("mid-slide prose comments starting with slide/element do not inject junk attrs", () => {
    const md = `# Demo

<!-- slide into the demo slowly -->

Content

<!-- element of surprise -->

More
`;
    const html = renderDeck(md);
    expect(firstSectionOpenTag(html)).toBe("<section>");
    expect(visibleLayoutHtml(html)).toContain("<p>Content</p>");
    expect(visibleLayoutHtml(html)).toContain("<p>More</p>");
  });

  test("colon-prefixed prose notes like '<!-- slide: talk about latency -->' stay speaker notes", () => {
    const md = `# Demo

Content

<!-- slide: talk about latency next -->
`;
    const html = renderDeck(md);
    expect(firstSectionOpenTag(html)).toBe("<section>");
    expect(firstNotesHtml(html)).toContain("slide: talk about latency next");
  });

  test("applyElementAnnotations ignores prose element comments", () => {
    const html = "<p>Hello</p>\n<!-- element of surprise -->";
    expect(applyElementAnnotations(html)).toBe(html);
  });

  test("all bundled annotation forms keep working", () => {
    const validSlide = [
      '<!-- slide data-auto-animate -->',
      '<!-- slide class="hero" -->',
      '<!-- slide style="background:#000" -->',
      '<!-- slide class="custom-slide" data-id="end" -->',
      '<!-- slide data-background-color="#1a3b5c" -->',
      '<!-- slide data-background-image="https://picsum.photos/1280/720" -->',
      '<!-- slide: notes="Welcome. Don\'t rush `extends`." -->',
      '<!-- slide class=a id=mid -->',
    ];
    for (const comment of validSlide) {
      const md = `# Title\n\nBody\n\n${comment}\n`;
      const parsed = parseDeck(md);
      expect(parsed.slides[0].note).toBeUndefined();
      const { attrs } = extractSlideAttrs(parsed.slides[0].content);
      expect(Object.keys(attrs).length).toBeGreaterThan(0);
    }

    const validElement = [
      '<!-- element class="fragment" -->',
      '<!-- element: class="fragment" -->',
      '<!-- element data-id=hero -->',
      '<!-- element class="fragment" style="opacity: 0.5" data-id="c1" -->',
    ];
    for (const comment of validElement) {
      const out = applyElementAnnotations(`<p>Hi</p>\n${comment}`);
      expect(out).not.toContain("<!--");
      expect(out).toMatch(/^<p [^>]+>Hi<\/p>$/);
    }
  });

  test("parseAnnotationComment and isAnnotationComment distinguish attributes from prose", () => {
    expect(isAnnotationComment("slide into the demo slowly")).toBe(false);
    expect(isAnnotationComment("element of surprise: pause here")).toBe(false);
    expect(isAnnotationComment("slide: talk about latency")).toBe(false);
    expect(isAnnotationComment("slide 2: remember to smile")).toBe(false);
    expect(isAnnotationComment("slide hidden in plain sight")).toBe(false);
    expect(isAnnotationComment("slide https://example.com?a=b")).toBe(false);
    expect(isAnnotationComment("slide -- pause")).toBe(false);
    expect(isAnnotationComment("slide")).toBe(false);
    expect(isAnnotationComment("slide:")).toBe(false);
    expect(isAnnotationComment('slide class="unclosed')).toBe(false);

    expect(parseAnnotationComment("slide data-auto-animate")).toEqual({
      kind: "slide",
      rawAttrs: "data-auto-animate",
      attrs: { "data-auto-animate": "" },
    });
    expect(parseAnnotationComment('slide: notes="Hello `code`"')).toEqual({
      kind: "slide",
      rawAttrs: 'notes="Hello `code`"',
      attrs: { notes: "Hello `code`" },
    });
    expect(parseAnnotationComment('element: class="fragment" data-id=x')).toEqual({
      kind: "element",
      rawAttrs: 'class="fragment" data-id=x',
      attrs: { class: "fragment", "data-id": "x" },
    });
    expect(isAnnotationComment("element autoplay muted loop")).toBe(true);
    expect(isAnnotationComment("slide open")).toBe(false);
  });
});

describe("Randomised property test — no marked word is ever dropped or duplicated", () => {
  /** Deterministic Mulberry32 PRNG. */
  function mulberry32(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  test("120 seeded slides across all layouts + unknown layout preserve every marked word exactly once", () => {
    const start = performance.now();
    const rng = mulberry32(0x51a7e501);
    const pick = <T,>(arr: readonly T[]): T =>
      arr[Math.floor(rng() * arr.length)];

    const layouts: readonly string[] = [
      ...KNOWN_LAYOUTS,
      "two-col",
      "totally-unknown-layout",
    ];
    const markers = [
      "::left::",
      "::right::",
      "::default::",
      "::rihgt::",
      "::lfet::",
      "::header::",
      "::image::",
      "::footer::",
    ];

    let tokenCounter = 0;
    const nextToken = (): string => `MARKWORD${++tokenCounter}END`;

    const warnSpy = spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      for (let i = 0; i < 120; i++) {
        // Guarantee every layout is exercised at least once, then random.
        const layout = i < layouts.length ? layouts[i] : pick(layouts);
        const isImageLayout =
          layout === "image" || layout === "image-left" || layout === "image-right";
        const includeFmImage = isImageLayout ? rng() < 0.7 : rng() < 0.2;

        const fmLines = ["---", `layout: ${layout}`];
        if (includeFmImage) {
          fmLines.push("image: https://example.com/pic.png");
        }
        fmLines.push("---", "");

        const expectedWords: string[] = [];
        const blocks: string[] = [];
        const blockCount = 3 + Math.floor(rng() * 6);

        for (let b = 0; b < blockCount; b++) {
          const kind = Math.floor(rng() * 8);
          if (kind === 0) {
            // Paragraph
            const w = nextToken();
            expectedWords.push(w);
            blocks.push(`Paragraph with ${w} inside.`);
          } else if (kind === 1) {
            // Bullet list
            const w1 = nextToken();
            const w2 = nextToken();
            expectedWords.push(w1, w2);
            blocks.push(`- Item one ${w1}\n- Item two ${w2}`);
          } else if (kind === 2) {
            // Backtick code fence (3 or 4 backticks, containing ::left:: and <!-- slide ... -->)
            const w = nextToken();
            expectedWords.push(w);
            if (rng() < 0.5) {
              blocks.push(
                "```markdown\n::left::\n<!-- slide class=\"fake-fence\" -->\n" +
                  w +
                  "\n```"
              );
            } else {
              blocks.push(
                "````markdown\n```\n::right::\n<!-- slide class=\"fake-nested\" -->\n" +
                  w +
                  "\n```\n````"
              );
            }
          } else if (kind === 3) {
            // Tilde code fence (3 or 4 tildes)
            const w = nextToken();
            expectedWords.push(w);
            if (rng() < 0.5) {
              blocks.push(
                "~~~markdown\n::left::\n<!-- slide class=\"fake-tilde\" -->\n" +
                  w +
                  "\n~~~"
              );
            } else {
              blocks.push(
                "~~~~markdown\n~~~\n::rihgt::\n" + w + "\n~~~\n~~~~"
              );
            }
          } else if (kind === 4) {
            // Inline code containing fake slide annotation
            const w = nextToken();
            expectedWords.push(w);
            blocks.push(
              `Use \`<!-- slide class="fake-inline" -->\` with ${w} here.`
            );
          } else if (kind === 5) {
            // Column marker (valid, misspelled, or repeated) followed by text
            const marker = pick(markers);
            const w = nextToken();
            expectedWords.push(w);
            blocks.push(`${marker}\n\nUnder marker ${w}.`);
          } else if (kind === 6) {
            // Mid-slide prose comment starting with slide/element + paragraph
            const w = nextToken();
            expectedWords.push(w);
            blocks.push(
              `<!-- slide into the next section smoothly -->\n\nAfter comment ${w}.`
            );
          } else {
            // Heading
            const w = nextToken();
            expectedWords.push(w);
            blocks.push(`## Heading ${w}`);
          }
        }

        // Optional trailing prose speaker note starting with lowercase slide/element
        const hasProseNote = rng() < 0.5;
        const noteText =
          rng() < 0.5
            ? "slide smoothly into the demo"
            : "element of surprise: wait three seconds";
        if (hasProseNote) {
          blocks.push(`<!-- ${noteText} -->`);
        }

        const md = fmLines.join("\n") + blocks.join("\n\n") + "\n";
        const html = renderDeck(md);
        const visible = visibleLayoutHtml(html);
        const openTag = firstSectionOpenTag(html);

        // No fake code-fence or inline-code annotation leaked onto <section>.
        expect(openTag).not.toContain("fake-");
        expect(openTag).not.toContain("smoothly");
        expect(openTag).not.toContain("surprise");

        // Every marked word appears EXACTLY ONCE in visible slide HTML.
        for (const word of expectedWords) {
          const count = countOccurrences(visible, word);
          if (count !== 1) {
            throw new Error(
              `Slide #${i} (layout=${layout}): expected ${word} once, got ${count}\n--- MD ---\n${md}\n--- VISIBLE ---\n${visible}`
            );
          }
        }

        if (hasProseNote) {
          expect(firstNotesHtml(html)).toContain(noteText);
        }
      }
    } finally {
      warnSpy.mockRestore();
    }

    const elapsedMs = performance.now() - start;
    expect(elapsedMs).toBeLessThan(5000);
  });
});
