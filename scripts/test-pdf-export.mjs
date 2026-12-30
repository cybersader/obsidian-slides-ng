#!/usr/bin/env bun
/**
 * Dev tool: render a deck through the slides-ng export pipeline,
 * then run headless Chrome to produce a real PDF + page screenshots.
 * Lets us iterate on PDF export changes without round-tripping
 * through the user's Obsidian + browser + print dialog.
 *
 * NOT bundled in the plugin — dev-only.
 *
 * Usage:
 *   bun run scripts/test-pdf-export.mjs [deck.md] [--option=value] [...]
 *
 * Options match PdfExportOptions (showNotes, pdfStyle, aspectRatio, ...).
 * Output lands in ./test-results/pdf-export/<timestamp>/.
 *
 * Examples:
 *   # Default deck + slides-notes layout
 *   bun run scripts/test-pdf-export.mjs \
 *     e2e-vault/Decks/01-conference-talk.md \
 *     --pdfStyle=slides-notes --showNotes=true
 *
 *   # Document layout with grayscale
 *   bun run scripts/test-pdf-export.mjs --pdfStyle=document --grayscale=true
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { resolve } from "path";
import puppeteer from "puppeteer";

const CHROME_PATH =
  process.env.CHROME_PATH ||
  "/home/cybersader/.cache/ms-playwright/chromium-1217/chrome-linux64/chrome";

if (!existsSync(CHROME_PATH)) {
  console.error(`Chrome not found at: ${CHROME_PATH}`);
  console.error("Set CHROME_PATH env var or install playwright Chromium.");
  process.exit(1);
}

// ---- parse args -----------------------------------------------------------

const args = process.argv.slice(2);
const positional = [];
const options = {};
for (const a of args) {
  if (a.startsWith("--")) {
    const eq = a.indexOf("=");
    const k = eq === -1 ? a.slice(2) : a.slice(2, eq);
    const v = eq === -1 ? undefined : a.slice(eq + 1);
    if (k === "slides") {
      options[k] = v === undefined ? true : v;
    } else if (v === undefined) {
      options[k] = true;
    } else if (v === "true") {
      options[k] = true;
    } else if (v === "false") {
      options[k] = false;
    } else if (/^-?\d+$/.test(v)) {
      options[k] = parseInt(v, 10);
    } else {
      options[k] = v;
    }
  } else {
    positional.push(a);
  }
}

const deckPath = positional[0] || "e2e-vault/Decks/01-conference-talk.md";
if (!existsSync(deckPath)) {
  console.error(`Deck not found: ${deckPath}`);
  process.exit(1);
}

// ---- render via the plugin's pipeline -------------------------------------

const { renderDeckStandalone } = await import("../src/render/renderDeck.ts");
const { parseDeck } = await import("../src/parser/parseDeck.ts");
const { parseSlideRange } = await import("../src/parser/slideRange.ts");

const md = readFileSync(deckPath, "utf-8");

/** Default RenderDefaults — overridable via CLI flags. */
const defaults = {
  defaultTheme: options.theme || "black",
  forcePrintMode: true,
};
if (options.autoH1Breaks) defaults.autoH1Breaks = true;
if (options.slides !== undefined) {
  if (typeof options.slides !== "string") {
    console.error("Invalid --slides option: provide a slide range such as --slides=1-5,8.");
    process.exit(1);
  }
  const deck = parseDeck(md, deckPath, {
    autoH1Breaks: Boolean(options.autoH1Breaks),
  });
  const parsedRange = parseSlideRange(options.slides, deck.slides.length);
  if (!parsedRange.ok) {
    console.error(`Invalid --slides value: ${parsedRange.error}`);
    process.exit(1);
  }
  if (parsedRange.slides) {
    defaults.selectedSlides = parsedRange.slides;
  }
}
if (options.showNotes) defaults.forceShowNotes = true;
if (options.pdfStyle === "slides-notes") {
  defaults.forceNotesEmphasis = true;
  defaults.forceShowNotes = true;
  defaults.forceMaxPagesPerSlide = 1;
}
if (options.pdfStyle === "document") {
  defaults.forcePrintDocument = true;
}
if (options.autoShrink) defaults.forceAutoShrink = true;
if (options.notesAlign) defaults.forceNotesAlign = options.notesAlign;
if (options.pageOrientation) defaults.forcePageOrientation = options.pageOrientation;
if (options.aspectRatio === "16:9") {
  defaults.pdfAspectWidth = 1280;
  defaults.pdfAspectHeight = 720;
} else if (options.aspectRatio === "4:3") {
  defaults.pdfAspectWidth = 1024;
  defaults.pdfAspectHeight = 768;
}
if (typeof options.maxPagesPerSlide === "number") {
  defaults.forceMaxPagesPerSlide = options.maxPagesPerSlide;
}
if (options.grayscale) defaults.forceGrayscale = true;
if (options.hideBackgrounds) defaults.forceHideBackgrounds = true;
if (options.slideNumberStamp) defaults.forceSlideNumberStamp = true;
if (options.pageSize && options.pageSize !== "current") {
  defaults.forcePageSize = options.pageSize;
}
if (options.pageMargin) defaults.forcePageMargin = options.pageMargin;

const html = renderDeckStandalone(md, deckPath, defaults);

// ---- write artifacts ------------------------------------------------------

const ts = Date.now();
const outDir = resolve(`./test-results/pdf-export/${ts}`);
mkdirSync(outDir, { recursive: true });

const htmlPath = `${outDir}/export.html`;
writeFileSync(htmlPath, html);

const optsPath = `${outDir}/options.json`;
writeFileSync(optsPath, JSON.stringify({ deck: deckPath, cliOptions: options, defaults }, null, 2));

console.log(`Wrote ${htmlPath} (${html.length} bytes)`);

// ---- run headless Chrome to produce PDF + screenshots ---------------------
// Uses Puppeteer instead of `--print-to-pdf --virtual-time-budget=2500`:
// Chrome's virtual time fast-forwards setTimeout without letting reveal.js's
// PrintView.activate() finish its 4 chained requestAnimationFrame passes,
// causing nondeterministic pre-pdf-ready snapshots. Waiting for reveal's
// `pdf-ready` event + post-init settle matches what a real browser prints.

const pdfPath = `${outDir}/export.pdf`;
const shotPath = `${outDir}/page1.png`;
const queryParts = ["print-pdf"];
if (options.showNotes) queryParts.push("showNotes=true");
if (typeof options.maxPagesPerSlide === "number" && options.maxPagesPerSlide > 1) {
  queryParts.push(`pdfMaxPagesPerSlide=${options.maxPagesPerSlide}`);
}
queryParts.push("slidesNgNoAutoPrint=1");
const fileUrl = `file://${htmlPath}?${queryParts.join("&")}`;

const browser = await puppeteer.launch({
  executablePath: CHROME_PATH,
  headless: true,
  args: ["--no-sandbox", "--disable-gpu", "--hide-scrollbars"],
});
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 816, height: 1056 });
  await page.evaluateOnNewDocument(() => {
    window.__sngPdfReady = false;
    const attach = () => {
      if (window.Reveal && typeof window.Reveal.on === "function") {
        window.Reveal.on("pdf-ready", () => {
          window.__sngPdfReady = true;
        });
      }
    };
    document.addEventListener("DOMContentLoaded", attach);
    window.addEventListener("load", attach);
  });

  console.log(`Loading ${fileUrl} in Chrome ...`);
  await page.goto(fileUrl, { waitUntil: "load" });
  await page.evaluate(() => {
    if (window.Reveal && typeof window.Reveal.on === "function") {
      window.Reveal.on("pdf-ready", () => {
        window.__sngPdfReady = true;
      });
    }
  });
  await page
    .waitForFunction(
      () =>
        window.__sngPdfReady === true ||
        document.querySelectorAll(".pdf-page").length > 0,
      { timeout: 5000 }
    )
    .catch(() => {});
  await page.evaluate(async () => {
    if (document.fonts && document.fonts.ready) {
      await document.fonts.ready;
    }
  });
  // Allow pdfPostInit / notes-emphasis / print-document post-pdf-ready hooks to settle.
  await new Promise((r) => setTimeout(r, 350));

  console.log(`Running Chrome → ${pdfPath} ...`);
  await page.pdf({
    path: pdfPath,
    preferCSSPageSize: true,
    printBackground: true,
    displayHeaderFooter: false,
  });
  console.log(`Wrote ${pdfPath}`);

  console.log(`Running Chrome → ${shotPath} (page 1 screenshot) ...`);
  await page.screenshot({ path: shotPath });
  console.log(`Wrote ${shotPath}`);
} finally {
  await browser.close();
}

console.log("");
console.log("Done. Artifacts:");
console.log(`  HTML:        ${htmlPath}`);
console.log(`  PDF:         ${pdfPath}`);
console.log(`  Screenshot:  ${shotPath}`);
console.log(`  Options:     ${optsPath}`);
