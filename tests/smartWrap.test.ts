import { describe, expect, test } from "bun:test";
import {
  countChildSlots,
  parseSelection,
  smartWrap,
} from "../src/smartWrap";
import { TEMPLATES } from "../src/templates";

describe("parseSelection", () => {
  test("H1 + 2 H2 sections", () => {
    const s = [
      "# My Title",
      "",
      "## Left",
      "left body",
      "",
      "## Right",
      "right body",
    ].join("\n");
    const p = parseSelection(s);
    expect(p.title).toBe("My Title");
    expect(p.sections.length).toBe(2);
    expect(p.sections[0].heading).toBe("Left");
    expect(p.sections[0].body).toBe("left body");
    expect(p.sections[1].heading).toBe("Right");
    expect(p.sections[1].body).toBe("right body");
  });

  test("no H1, only H2s", () => {
    const s = "## A\n\nA body\n\n## B\n\nB body";
    const p = parseSelection(s);
    expect(p.title).toBeNull();
    expect(p.sections.length).toBe(2);
  });

  test("plain text with no headers", () => {
    const p = parseSelection("just a plain selection");
    expect(p.title).toBeNull();
    expect(p.sections.length).toBe(0);
  });

  test("H1 alone, no H2", () => {
    const p = parseSelection("# Just a title");
    expect(p.title).toBe("Just a title");
    expect(p.sections.length).toBe(0);
  });
});

/**
 * v0.13.0: smart-wrap operates on the SHORTCODE form (`::: …`)
 * because it detects child slots via `::::` open lines. Use
 * `expandShortcode()` in these tests since smart-wrap is only
 * meaningful when the user has opted into shortcode-mode snippets.
 */
function getShortcodeBody(name: string): { text: string; cursorOffset: number } {
  const tpl = TEMPLATES.find((t) => t.name === name)!;
  if (!tpl.expandShortcode) {
    throw new Error(`snippet "${name}" has no expandShortcode()`);
  }
  return tpl.expandShortcode();
}

describe("countChildSlots", () => {
  test("twocol has 2 child slots (shortcode form)", () => {
    expect(countChildSlots(getShortcodeBody("twocol").text)).toBe(2);
  });
  test("threecol has 3 child slots", () => {
    expect(countChildSlots(getShortcodeBody("threecol").text)).toBe(3);
  });
  test("callout has 0 child slots (single-slot snippet)", () => {
    expect(countChildSlots(getShortcodeBody("callout").text)).toBe(0);
  });
  test("hero has 0 child slots", () => {
    expect(countChildSlots(getShortcodeBody("hero").text)).toBe(0);
  });
  test("stat-grid has 3 child slots", () => {
    expect(countChildSlots(getShortcodeBody("stat-grid").text)).toBe(3);
  });
});

describe("smartWrap", () => {
  test("twocol + 2 H2 sections: distributes to slots", () => {
    const { text, cursorOffset } = getShortcodeBody("twocol");
    const selection = [
      "# Big Idea",
      "",
      "## Pros",
      "fast, cheap",
      "",
      "## Cons",
      "fragile",
    ].join("\n");
    const r = smartWrap(text, cursorOffset, selection);
    expect(r.applied).toBe(true);
    expect(r.text).toContain("::: twocol");
    expect(r.text).toContain("Big Idea");
    expect(r.text).toContain("## Pros");
    expect(r.text).toContain("fast, cheap");
    expect(r.text).toContain("## Cons");
    expect(r.text).toContain("fragile");
    expect(r.text.indexOf("Pros")).toBeLessThan(r.text.indexOf("Cons"));
  });

  test("threecol + 3 H2 sections: distributes to slots", () => {
    const { text, cursorOffset } = getShortcodeBody("threecol");
    const selection = "## A\n\nbody a\n\n## B\n\nbody b\n\n## C\n\nbody c";
    const r = smartWrap(text, cursorOffset, selection);
    expect(r.applied).toBe(true);
    expect(r.text).toContain("body a");
    expect(r.text).toContain("body b");
    expect(r.text).toContain("body c");
  });

  test("twocol + 3 H2 sections (mismatch): falls back to simple wrap", () => {
    const { text, cursorOffset } = getShortcodeBody("twocol");
    const selection = "## A\nbody\n## B\nbody\n## C\nbody";
    const r = smartWrap(text, cursorOffset, selection);
    expect(r.applied).toBe(false);
    expect(r.text).toContain(selection);
  });

  test("callout (0 slots) + 2 H2 sections: falls back to simple wrap", () => {
    const { text, cursorOffset } = getShortcodeBody("callout");
    const selection = "## A\nbody\n## B\nbody";
    const r = smartWrap(text, cursorOffset, selection);
    expect(r.applied).toBe(false);
  });

  test("plain selection (no H2): falls back to simple wrap", () => {
    const { text, cursorOffset } = getShortcodeBody("twocol");
    const r = smartWrap(text, cursorOffset, "just some text");
    expect(r.applied).toBe(false);
    expect(r.text).toContain("just some text");
  });

  test("HTML default (expand): no ::: slots → smartWrap falls back", () => {
    // Regression guard: when shortcode mode is OFF and snippets emit
    // raw HTML, smart-wrap can\'t find :::: slots so it MUST fall back
    // to simple wrap rather than crashing or doing nothing.
    const tpl = TEMPLATES.find((t) => t.name === "twocol")!;
    const { text, cursorOffset } = tpl.expand();
    expect(countChildSlots(text)).toBe(0);
    const r = smartWrap(text, cursorOffset, "## A\nx\n## B\ny");
    expect(r.applied).toBe(false);
  });
});

describe("smartWrap — data-loss regressions", () => {
  test("preserves intro paragraph between H1 title and first H2 (twocol)", () => {
    const { text, cursorOffset } = getShortcodeBody("twocol");
    const selection = [
      "# My Title",
      "",
      "Important intro paragraph that explains everything.",
      "",
      "## Left",
      "",
      "Left body",
      "",
      "## Right",
      "",
      "Right body",
    ].join("\n");
    const r = smartWrap(text, cursorOffset, selection);
    expect(r.applied).toBe(true);
    expect(r.text).toContain("# My Title");
    expect(r.text).toContain("Important intro paragraph that explains everything.");
    expect(r.text).toContain("## Left");
    expect(r.text).toContain("Left body");
    expect(r.text).toContain("## Right");
    expect(r.text).toContain("Right body");
    expect(r.text.indexOf("Important intro paragraph")).toBeLessThan(
      r.text.indexOf("::: twocol")
    );
  });

  test("preserves intro text before first H2 even without an H1 title", () => {
    const { text, cursorOffset } = getShortcodeBody("twocol");
    const selection = [
      "Lead paragraph with no title.",
      "",
      "## Left",
      "L",
      "",
      "## Right",
      "R",
    ].join("\n");
    const r = smartWrap(text, cursorOffset, selection);
    expect(r.applied).toBe(true);
    expect(r.text).toContain("Lead paragraph with no title.");
    expect(r.text.indexOf("Lead paragraph with no title.")).toBeLessThan(
      r.text.indexOf("::: twocol")
    );
    expect(r.text).toContain("## Left");
    expect(r.text).toContain("## Right");
  });

  test("does not rip a # comment inside a code fence out as the slide H1", () => {
    const { text, cursorOffset } = getShortcodeBody("twocol");
    const selection = [
      "## Left",
      "",
      "```python",
      "# python comment",
      "x = 1",
      "```",
      "",
      "## Right",
      "",
      "Right body",
    ].join("\n");
    const r = smartWrap(text, cursorOffset, selection);
    expect(r.applied).toBe(true);
    // The # python comment must remain inside the fenced block in the left slot,
    // NOT hoisted above ::: twocol.
    const fenceStart = r.text.indexOf("```python");
    const commentIdx = r.text.indexOf("# python comment");
    const fenceEnd = r.text.indexOf("```", fenceStart + 3);
    expect(fenceStart).toBeGreaterThan(-1);
    expect(commentIdx).toBeGreaterThan(fenceStart);
    expect(commentIdx).toBeLessThan(fenceEnd);
  });

  test("does not split on ## inside a fenced code block", () => {
    const { text, cursorOffset } = getShortcodeBody("twocol");
    const selection = [
      "## Left",
      "",
      "```markdown",
      "## Not a section",
      "```",
      "",
      "## Right",
      "",
      "Right body",
    ].join("\n");
    const r = smartWrap(text, cursorOffset, selection);
    expect(r.applied).toBe(true);
    expect(r.text).toContain("## Not a section");
    const fenceStart = r.text.indexOf("```markdown");
    const innerIdx = r.text.indexOf("## Not a section");
    const fenceEnd = r.text.indexOf("```", fenceStart + 3);
    expect(innerIdx).toBeGreaterThan(fenceStart);
    expect(innerIdx).toBeLessThan(fenceEnd);
  });

  test("falls back safely when a snippet has unclosed :::: child slots", () => {
    const brokenSnippet = [
      "::: twocol",
      ":::: { }",
      "slot 1",
      "::::",
      ":::: { }",
      "unclosed slot 2",
      ":::",
    ].join("\n");
    const selection = "## A\nbody A\n\n## B\nbody B";
    const r = smartWrap(brokenSnippet, 0, selection);
    expect(r.applied).toBe(false);
    expect(r.text).toContain("## A");
    expect(r.text).toContain("body A");
    expect(r.text).toContain("## B");
    expect(r.text).toContain("body B");
  });

  test("randomised (fixed seed): every non-blank input line survives smartWrap across all snippets", () => {
    // Simple deterministic PRNG (mulberry32)
    let state = 0x5eed1234;
    const next = (): number => {
      state = (state + 0x6d2b79f5) | 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const pick = <T>(arr: readonly T[]): T => arr[Math.floor(next() * arr.length)];
    const int = (min: number, max: number): number =>
      min + Math.floor(next() * (max - min + 1));

    const snippetVariants: Array<{ name: string; text: string; cursorOffset: number }> = [];
    for (const tpl of TEMPLATES) {
      const html = tpl.expand();
      snippetVariants.push({ name: `${tpl.name}:html`, ...html });
      if (tpl.expandShortcode) {
        const sc = tpl.expandShortcode();
        snippetVariants.push({ name: `${tpl.name}:shortcode`, ...sc });
      }
    }

    for (let iter = 0; iter < 250; iter++) {
      const variant = pick(snippetVariants);
      const selLines: string[] = [];

      if (next() < 0.35) {
        selLines.push(`Pre-title note ${iter}`);
        selLines.push("");
      }
      if (next() < 0.6) {
        selLines.push(`# Title ${iter}`);
        selLines.push("");
      }
      const leadCount = int(0, 2);
      for (let l = 0; l < leadCount; l++) {
        selLines.push(`Intro line ${iter}-${l} with *markdown*`);
      }
      if (leadCount > 0) selLines.push("");

      const h2Count = int(0, 4);
      for (let s = 0; s < h2Count; s++) {
        selLines.push(`## Section ${iter}-${s}`);
        const bodyCount = int(0, 3);
        for (let b = 0; b < bodyCount; b++) {
          if (next() < 0.25) {
            selLines.push("```python");
            selLines.push(`# comment ${iter}-${s}-${b}`);
            selLines.push(`## inner ${iter}-${s}-${b}`);
            selLines.push(`val = ${iter + s + b}`);
            selLines.push("```");
          } else {
            selLines.push(`- item ${iter}-${s}-${b}`);
          }
        }
        selLines.push("");
      }

      if (selLines.every((l) => l.trim() === "")) {
        selLines.push(`Fallback plain text ${iter}`);
      }

      const selection = selLines.join("\n").trim();
      const result = smartWrap(variant.text, variant.cursorOffset, selection);

      expect(result.cursorOffset).toBeGreaterThanOrEqual(0);
      expect(result.cursorOffset).toBeLessThanOrEqual(result.text.length);

      const nonBlankInput = selection
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l.length > 0);
      for (const line of nonBlankInput) {
        if (!result.text.includes(line)) {
          throw new Error(
            `Iter ${iter} (${variant.name}): lost line ${JSON.stringify(line)}\n` +
              `Selection:\n${selection}\n\nResult:\n${result.text}`
          );
        }
      }
    }
  });
});
