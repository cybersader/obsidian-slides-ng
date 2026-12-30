import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "fs";
import { homedir, tmpdir } from "os";
import { join } from "path";
import puppeteer, { type Browser } from "puppeteer";
import { renderDeck, renderDeckStandalone, type RenderDefaults } from "../src/render/renderDeck";

const REPRO_DECK = (theme: "black" | "white") => `---
slides-ng-theme: ${theme}
title: Print Readability Test Deck
---

# Slide One

Intro paragraph for slide one.

<!-- slide: notes="Notes for slide one. Should hide when notes are off and read clearly when notes are on." -->

---

## Vertical Top (2a)

Top vertical body ALPHA-2A.

<!-- slide: notes="Notes for vertical 2a." -->

--

## Vertical Bottom (2b)

Bottom vertical body BETA-2B.

<!-- Trailing notes for vertical 2b. -->

---

## Overflow Slide (3)

${Array.from({ length: 18 }, (_, i) => `- Overflow item ${String(i + 1).padStart(2, "0")}: testing pagination across print layouts`).join("\n")}

<!-- slide: notes="Notes for overflowing slide 3." -->

---

# Slide Four

Closing slide DELTA-4.

<!-- slide: notes="Final notes for slide four." -->
`;

function findChromeBinary(): string | null {
  if (process.env.CHROME_PATH && existsSync(process.env.CHROME_PATH)) {
    return process.env.CHROME_PATH;
  }
  const cacheRoot = join(homedir(), ".cache", "ms-playwright");
  if (existsSync(cacheRoot)) {
    const dirs = readdirSync(cacheRoot)
      .filter((d) => d.startsWith("chromium-"))
      .sort()
      .reverse();
    for (const d of dirs) {
      const candidate = join(cacheRoot, d, "chrome-linux64", "chrome");
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

function parseRgb(cssColor: string): [number, number, number] | null {
  const m = cssColor.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const lin = (c: number) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function rgbContrastRatio(fg: string, bg: string): number {
  const c1 = parseRgb(fg);
  const c2 = parseRgb(bg);
  if (!c1 || !c2) return 0;
  const l1 = relativeLuminance(c1);
  const l2 = relativeLuminance(c2);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function countPdfPages(pdfBytes: Uint8Array): number {
  const raw = Buffer.from(pdfBytes).toString("latin1");
  return (raw.match(/\/Type\s*\/Page\b(?!s)/g) ?? []).length;
}

describe("PDF print HTML script integrity and non-print isolation", () => {
  test("all inline <script> blocks parse cleanly across all three PDF print layouts", () => {
    const deck = REPRO_DECK("black");
    const configs: RenderDefaults[] = [
      { forcePrintMode: true, forceSlideNumberStamp: true },
      { forcePrintMode: true, forceShowNotes: true, forceSlideNumberStamp: true },
      { forcePrintMode: true, forceShowNotes: true, forceNotesEmphasis: true, forceSlideNumberStamp: true },
      { forcePrintMode: true, forceShowNotes: true, forcePrintDocument: true, forceSlideNumberStamp: true },
      { forcePrintMode: true, forcePrintDocument: true, selectedSlides: [2, 4], forceSlideNumberStamp: true },
    ];
    for (const cfg of configs) {
      const html = renderDeckStandalone(deck, "repro.md", cfg);
      const scriptRe = /<script>([\s\S]*?)<\/script>/g;
      let match: RegExpExecArray | null;
      let count = 0;
      while ((match = scriptRe.exec(html)) !== null) {
        count++;
        expect(() => new Function(match![1])).not.toThrow();
      }
      expect(count).toBeGreaterThan(0);
    }
  });

  test("live preview and interactive HTML exports never emit forced print-mode scripts or classes", () => {
    const deck = REPRO_DECK("black");
    const preview = renderDeck(deck, "repro.md");
    const standalone = renderDeckStandalone(deck, "repro.md");
    expect(preview).not.toContain("applyPrintDocumentCleanup");
    expect(preview).not.toContain("class=\"print-pdf");
    expect(standalone).not.toContain("applyPrintDocumentCleanup");
    expect(standalone).not.toContain("class=\"print-pdf");
  });
});

const CHROME_BIN = findChromeBinary();

describe.skipIf(!CHROME_BIN)("real headless Chrome PDF print verification", () => {
  let browser: Browser;
  let workDir: string;

  beforeAll(async () => {
    workDir = mkdtempSync(join(tmpdir(), "sng-pdf-test-"));
    mkdirSync(workDir, { recursive: true });
    browser = await puppeteer.launch({
      executablePath: CHROME_BIN!,
      headless: true,
      args: ["--no-sandbox", "--disable-gpu", "--hide-scrollbars"],
    });
  }, 30_000);

  afterAll(async () => {
    if (browser) await browser.close();
    if (workDir && existsSync(workDir)) {
      rmSync(workDir, { recursive: true, force: true });
    }
  });

  async function renderAndOpen(
    name: string,
    markdown: string,
    defaults: RenderDefaults,
    query: string = "print-pdf"
  ) {
    const html = renderDeckStandalone(markdown, `${name}.md`, defaults);
    const htmlPath = join(workDir, `${name}.html`);
    writeFileSync(htmlPath, html, "utf-8");

    const page = await browser.newPage();
    await page.setViewport({ width: 816, height: 1056 });
    await page.evaluateOnNewDocument(() => {
      (window as unknown as { __sngPdfReady?: boolean }).__sngPdfReady = false;
      const attach = () => {
        const R = (window as unknown as { Reveal?: { on?: (ev: string, fn: () => void) => void } }).Reveal;
        if (R && typeof R.on === "function") {
          R.on("pdf-ready", () => {
            (window as unknown as { __sngPdfReady?: boolean }).__sngPdfReady = true;
          });
        }
      };
      document.addEventListener("DOMContentLoaded", attach);
      window.addEventListener("load", attach);
    });

    await page.goto(`file://${htmlPath}?${query}&slidesNgNoAutoPrint=1`, { waitUntil: "load" });
    await page.evaluate(() => {
      const R = (window as unknown as { Reveal?: { on?: (ev: string, fn: () => void) => void } }).Reveal;
      if (R && typeof R.on === "function") {
        R.on("pdf-ready", () => {
          (window as unknown as { __sngPdfReady?: boolean }).__sngPdfReady = true;
        });
      }
    });
    await page
      .waitForFunction(
        () =>
          (window as unknown as { __sngPdfReady?: boolean }).__sngPdfReady === true ||
          document.querySelectorAll(".pdf-page").length > 0,
        { timeout: 5000 }
      )
      .catch(() => {});
    await new Promise((r) => setTimeout(r, 350));
    return page;
  }

  test("plain slides with notes off: each vertical sub-slide gets its own page and no notes print", async () => {
    const page = await renderAndOpen(
      "plain-notes-off",
      REPRO_DECK("black"),
      { forcePrintMode: true, forceSlideNumberStamp: true }
    );
    try {
      const state = await page.evaluate(() => {
        const pages = Array.from(document.querySelectorAll(".reveal .slides > .pdf-page")).map((p) => {
          const r = p.getBoundingClientRect();
          return {
            top: r.top,
            bottom: r.bottom,
            height: r.height,
            text: (p.textContent || "").replace(/\s+/g, " ").trim(),
            badge: p.querySelector(".slides-ng-slide-number-badge")?.textContent || null,
          };
        });
        const visibleNotes = Array.from(document.querySelectorAll("aside.notes, .speaker-notes, .speaker-notes-pdf"))
          .filter((el) => {
            const cs = getComputedStyle(el);
            const r = el.getBoundingClientRect();
            return cs.display !== "none" && r.height > 0;
          }).length;
        return { pages, visibleNotes };
      });

      // 5 leaf slides: Slide 1, 2a, 2b, 3, 4.
      expect(state.pages.length).toBe(5);
      // 2a and 2b are on distinct, non-overlapping pdf-page elements.
      const p2a = state.pages.find((p) => p.text.includes("ALPHA-2A"));
      const p2b = state.pages.find((p) => p.text.includes("BETA-2B"));
      expect(p2a).toBeDefined();
      expect(p2b).toBeDefined();
      expect(p2a!.text).not.toContain("BETA-2B");
      expect(p2b!.text).not.toContain("ALPHA-2A");
      expect(p2b!.top).toBeGreaterThanOrEqual(p2a!.bottom - 1);
      // Slide 1 fits on a single 727px page (not inflated to 2 pages).
      expect(state.pages[0].height).toBeLessThanOrEqual(735);
      // No notes visible anywhere when notes are off.
      expect(state.visibleNotes).toBe(0);
      // Every leaf slide gets an accurate stamp.
      expect(state.pages.map((p) => p.badge)).toEqual([
        "Slide 1 / 4",
        "Slide 2 / 4",
        "Slide 2 / 4",
        "Slide 3 / 4",
        "Slide 4 / 4",
      ]);

      const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true });
      // 4 single-page slides + overflowing slide 3 (multi-page) >= 5 pages.
      expect(countPdfPages(pdf)).toBeGreaterThanOrEqual(5);
    } finally {
      await page.close();
    }
  }, 20_000);

  test("hidden backgrounds: a dark theme's text prints dark on white paper", async () => {
    const page = await renderAndOpen("plain-hide-backgrounds", REPRO_DECK("black"), {
      forcePrintMode: true,
      forceHideBackgrounds: true,
    });
    try {
      const colors = await page.evaluate(() =>
        ["h1, h2", ".slides-ng-layout p", ".slides-ng-layout li"].map(
          (sel) => getComputedStyle(document.querySelector(`.pdf-page :is(${sel})`)!).color
        )
      );
      expect(colors).toEqual(["rgb(34, 34, 34)", "rgb(34, 34, 34)", "rgb(34, 34, 34)"]);
    } finally {
      await page.close();
    }
  }, 20_000);

  test("plain slides with notes on: notes are complete, readable, unclipped, and not duplicated", async () => {
    const page = await renderAndOpen(
      "plain-notes-on",
      REPRO_DECK("black"),
      { forcePrintMode: true, forceShowNotes: true, forceSlideNumberStamp: true },
      "print-pdf&showNotes=true"
    );
    try {
      const state = await page.evaluate(() => {
        const visibleSpeakerOverlays = Array.from(document.querySelectorAll(".speaker-notes, .speaker-notes-pdf"))
          .filter((el) => getComputedStyle(el).display !== "none").length;
        const notes = Array.from(document.querySelectorAll(".pdf-page aside.notes")).map((el) => {
          const cs = getComputedStyle(el);
          const p = el.querySelector("p");
          const pCs = p ? getComputedStyle(p) : cs;
          const nr = el.getBoundingClientRect();
          const pr = el.closest(".pdf-page")!.getBoundingClientRect();
          return {
            display: cs.display,
            bg: cs.backgroundColor,
            fg: pCs.color,
            height: nr.height,
            fitsInsidePage: nr.bottom <= pr.bottom + 2,
            notInternallyClipped: el.scrollHeight <= el.clientHeight + 2,
            text: (el.textContent || "").trim(),
          };
        });
        return { visibleSpeakerOverlays, notes };
      });

      expect(state.visibleSpeakerOverlays).toBe(0);
      expect(state.notes.length).toBe(5);
      for (const n of state.notes) {
        expect(n.display).toBe("block");
        expect(n.height).toBeGreaterThan(20);
        expect(n.fitsInsidePage).toBe(true);
        expect(n.notInternallyClipped).toBe(true);
        expect(rgbContrastRatio(n.fg, n.bg)).toBeGreaterThanOrEqual(7);
      }
    } finally {
      await page.close();
    }
  }, 20_000);

  test("document layout on dark and light themes: notes are readable, vertical sub-slides separate, no empty pages", async () => {
    for (const theme of ["black", "white"] as const) {
      const page = await renderAndOpen(
        `doc-${theme}`,
        REPRO_DECK(theme),
        { forcePrintMode: true, forcePrintDocument: true, forceShowNotes: true, forceSlideNumberStamp: true },
        "print-pdf&showNotes=true"
      );
      try {
        const state = await page.evaluate(() => {
          const secs = Array.from(document.querySelectorAll(".reveal .slides > section"))
            .filter((s) => getComputedStyle(s).display !== "none")
            .map((s) => {
              const r = s.getBoundingClientRect();
              const aside = s.querySelector("aside.notes");
              const p = aside?.querySelector("p");
              return {
                top: r.top,
                bottom: r.bottom,
                text: (s.textContent || "").replace(/\s+/g, " ").trim(),
                noteBg: aside ? getComputedStyle(aside).backgroundColor : null,
                noteFg: p ? getComputedStyle(p).color : (aside ? getComputedStyle(aside).color : null),
              };
            });
          return { secs, remainingPdfPages: document.querySelectorAll(".pdf-page").length };
        });

        expect(state.remainingPdfPages).toBe(0);
        expect(state.secs.length).toBe(5);
        // Vertical sub-slides 2a and 2b are distinct, non-overlapping sections.
        const s2a = state.secs.find((s) => s.text.includes("ALPHA-2A"));
        const s2b = state.secs.find((s) => s.text.includes("BETA-2B"));
        expect(s2a).toBeDefined();
        expect(s2b).toBeDefined();
        expect(s2b!.top).toBeGreaterThanOrEqual(s2a!.bottom - 1);
        // Notes contrast is readable (>= 7:1) on both dark and light themes.
        for (const s of state.secs) {
          expect(s.noteBg).not.toBeNull();
          expect(s.noteFg).not.toBeNull();
          expect(rgbContrastRatio(s.noteFg!, s.noteBg!)).toBeGreaterThanOrEqual(7);
        }
      } finally {
        await page.close();
      }
    }

    // Conference talk (10 slides including "Who am I"; slide 6 has 4 code
    // line-step fragments under reveal's pdfSeparateFragments: true -> 13 slide
    // states total): page count must be deterministic across runs and have zero
    // blank background-only pages (previously doubled to 18+ pages with blank
    // overflow pages).
    const confMd = readFileSync("e2e-vault/Decks/01-conference-talk.md", "utf-8");
    const page1 = await renderAndOpen(
      "conf-doc-1",
      confMd,
      { forcePrintMode: true, forcePrintDocument: true, forceShowNotes: true, forceSlideNumberStamp: true },
      "print-pdf&showNotes=true"
    );
    const page2 = await renderAndOpen(
      "conf-doc-2",
      confMd,
      { forcePrintMode: true, forcePrintDocument: true, forceShowNotes: true, forceSlideNumberStamp: true },
      "print-pdf&showNotes=true"
    );
    try {
      const pdf1 = await page1.pdf({ preferCSSPageSize: true, printBackground: true });
      const pdf2 = await page2.pdf({ preferCSSPageSize: true, printBackground: true });
      const n1 = countPdfPages(pdf1);
      const n2 = countPdfPages(pdf2);
      expect(n1).toBe(n2);
      expect(n1).toBeGreaterThanOrEqual(13);
      expect(n1).toBeLessThanOrEqual(14);
      // Verify every page in the printed PDF contains readable text (no blank pages).
      const pdfPath = join(workDir, "conf-doc-1.pdf");
      writeFileSync(pdfPath, pdf1);
      const pt = spawnSync("pdftotext", [pdfPath, "-"], { encoding: "utf-8" });
      if (pt.status === 0) {
        const pageTexts = pt.stdout.split("\f").slice(0, n1);
        expect(pageTexts.length).toBe(n1);
        for (const text of pageTexts) {
          expect(text.trim().length).toBeGreaterThan(0);
        }
      }
    } finally {
      await page1.close();
      await page2.close();
    }
  }, 30_000);

  test("slides-notes layout shows every vertical sub-slide and keeps dark-theme headings readable on dark cards", async () => {
    const page = await renderAndOpen(
      "slides-notes-dark",
      REPRO_DECK("black"),
      {
        forcePrintMode: true,
        forceShowNotes: true,
        forceNotesEmphasis: true,
        forceMaxPagesPerSlide: 1,
        forceSlideNumberStamp: true,
      },
      "print-pdf&showNotes=true"
    );
    try {
      const state = await page.evaluate(() => {
        const secs = Array.from(document.querySelectorAll(".reveal .slides > section"))
          .filter((s) => getComputedStyle(s).display !== "none")
          .map((s) => {
            const r = s.getBoundingClientRect();
            const card = s.querySelector(".slides-ng-layout");
            const heading = s.querySelector("h1, h2");
            const aside = s.querySelector("aside.notes");
            return {
              top: r.top,
              bottom: r.bottom,
              text: (s.textContent || "").replace(/\s+/g, " ").trim(),
              cardBg: card ? getComputedStyle(card).backgroundColor : null,
              headingColor: heading ? getComputedStyle(heading).color : null,
              noteText: aside ? (aside.textContent || "").trim() : "",
            };
          });
        return { secs };
      });

      expect(state.secs.length).toBe(5);
      const s2a = state.secs.find((s) => s.text.includes("ALPHA-2A"));
      const s2b = state.secs.find((s) => s.text.includes("BETA-2B"));
      expect(s2a).toBeDefined();
      expect(s2b).toBeDefined();
      expect(s2b!.top).toBeGreaterThanOrEqual(s2a!.bottom - 1);
      for (const s of state.secs) {
        expect(s.cardBg).not.toBeNull();
        expect(s.headingColor).not.toBeNull();
        expect(rgbContrastRatio(s.headingColor!, s.cardBg!)).toBeGreaterThanOrEqual(7);
        expect(s.noteText.length).toBeGreaterThan(0);
      }
    } finally {
      await page.close();
    }
  }, 20_000);

  test("chosen range --slides=2,4 keeps original slide numbers on vertical sub-slides across all three layouts", async () => {
    const layouts: Array<{ name: string; extra: RenderDefaults; query: string }> = [
      { name: "range-slides", extra: {}, query: "print-pdf" },
      {
        name: "range-slides-notes",
        extra: { forceNotesEmphasis: true, forceShowNotes: true, forceMaxPagesPerSlide: 1 },
        query: "print-pdf&showNotes=true",
      },
      {
        name: "range-doc",
        extra: { forcePrintDocument: true, forceShowNotes: true },
        query: "print-pdf&showNotes=true",
      },
    ];
    for (const l of layouts) {
      const page = await renderAndOpen(
        l.name,
        REPRO_DECK("black"),
        {
          forcePrintMode: true,
          forceSlideNumberStamp: true,
          selectedSlides: [2, 4],
          ...l.extra,
        },
        l.query
      );
      try {
        const badges = await page.evaluate(() =>
          Array.from(document.querySelectorAll(".slides-ng-slide-number-badge")).map((b) =>
            (b.textContent || "").trim()
          )
        );
        // Slide 2 has 2 vertical sub-slides (both stamped Slide 2 / 4); Slide 4 is Slide 4 / 4.
        expect(badges).toEqual(["Slide 2 / 4", "Slide 2 / 4", "Slide 4 / 4"]);
      } finally {
        await page.close();
      }
    }
  }, 30_000);
});
