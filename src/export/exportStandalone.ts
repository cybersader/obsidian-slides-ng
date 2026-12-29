import { App, TFile } from "obsidian";
import { renderDeckStandalone, type RenderDefaults } from "../render/renderDeck";
import {
  buildImageDataUriResolver,
  sharedImageDataUriCache,
} from "./imageDataUris";

/**
 * Options the user picks before exporting to PDF. v0.9.0+. Each
 * field is optional so older callers (without a modal) still work.
 */
export interface PdfExportOptions {
  /**
   * Embed the speaker notes in the printed pages (reveal's
   * `?showNotes` URL param). Default false.
   */
  showNotes?: boolean;
  /**
   * Override the deck aspect ratio for printing. `"16:9"` and
   * `"4:3"` change the reveal-initialize width/height; `"current"`
   * uses whatever the deck's settings produce. Default `"current"`.
   */
  aspectRatio?: "16:9" | "4:3" | "current";
  /**
   * Override the deck theme. Useful for printing a dark-theme deck
   * in a light-theme layout that uses less ink. `null` = use the
   * deck's own theme. Default `null`.
   */
  themeOverride?: string | null;
  /**
   * Max pages per slide when content overflows (reveal's
   * `pdfMaxPagesPerSlide` URL param). Default 1.
   */
  maxPagesPerSlide?: number;
  /**
   * v0.11.44/v0.11.45: how the printed pages should look.
   *
   * - `"slides"` (default) — render as slide cards, one per page,
   *   with theme styling. Best for handouts that match the deck.
   *   When `showNotes` is on, slide takes ~70% of the page and
   *   notes take ~30%.
   * - `"slides-notes"` (v0.11.45) — like `"slides"` but notes
   *   take MOST of the page; the slide shrinks to a small block
   *   at the top. Best for text-heavy / lecture-style handouts
   *   where the audience reads the notes more than the slide.
   *   Implies `showNotes: true`.
   * - `"document"` (v0.11.44) — render as a flowing document
   *   with no slide chrome. Sections become headings; content
   *   flows naturally; notes appear inline beneath each section.
   *   Better for text-heavy decks where slides keep overflowing.
   */
  pdfStyle?: "slides" | "slides-notes" | "document";

  /**
   * v0.11.46: auto-shrink slide content to fit the slide-card area.
   * Measures every slide section's natural height at script load
   * and applies a CSS scale transform to make it fit. Fixes the
   * "content gets clipped" issue when authored slides have too
   * many bullets / too much text for the configured aspect ratio.
   * Default off (preserves authored sizes; user opts in).
   */
  autoShrink?: boolean;

  /**
   * v0.11.46: override page paper size. `"current"` lets reveal /
   * the browser decide (defaults to A4 in EU, Letter in US, …).
   */
  pageSize?: "current" | "a4" | "letter" | "legal";

  /** v0.11.46: override the @page margin. */
  pageMargin?: "normal" | "narrow" | "wide" | "none";

  /**
   * v0.11.46: render the whole PDF in grayscale via CSS
   * `filter: grayscale(1)`. For B&W laser printers.
   */
  grayscale?: boolean;

  /**
   * v0.11.46: drop per-slide background colors / images so each
   * page prints on white paper. Saves ink for dark-themed decks.
   * Independent of `themeOverride`.
   */
  hideBackgrounds?: boolean;

  /**
   * v0.11.46: stamp "Slide N / M" in the top-right corner of each
   * page. Useful for cross-referencing during a talk.
   */
  slideNumberStamp?: boolean;

  /**
   * v0.11.46: small text printed at the top of every page (e.g.
   * a course name, date, draft watermark). Empty = no header.
   */
  headerText?: string;

  /**
   * v0.11.46: small text printed at the bottom of every page.
   * Empty = no footer.
   */
  footerText?: string;

  /**
   * v0.13.16: horizontal alignment of the printed speaker-notes block.
   * Default "left" (readable); "center"/"right" available.
   */
  notesAlign?: "left" | "center" | "right";

  /**
   * v0.13.21: page orientation for the "Slides + notes emphasis" handout.
   * Default "portrait" (Notes Pages convention); "landscape" keeps the
   * slide-shaped page. Ignored when pageSize sets explicit paper.
   */
  pageOrientation?: "portrait" | "landscape";

  /**
   * Optional 1-based top-level slide numbers to include in the PDF export
   * (sorted and deduplicated). Omitted means all slides.
   */
  selectedSlides?: number[];
}

/**
 * Result of a single export run.
 */
export interface ExportResult {
  /** Path relative to the vault root, suitable for `app.vault.adapter.read`. */
  vaultRelativePath: string;
  /** Absolute on-disk path (for use with `electron.shell.openExternal`). */
  absolutePath: string;
  /** The full rendered HTML — useful for tests. */
  html: string;
}

/**
 * Build the filename used by the export workflow. Externalised so tests
 * can pin the timestamp.
 */
export function buildExportFilename(timestamp: number, deckBasename?: string): string {
  // v0.13.22: include the deck name so repeated exports of different
  // decks are tellable apart at a glance. Timestamp keeps uniqueness;
  // characters unsafe in filenames are dashed.
  const slug = (deckBasename ?? "")
    .replace(/\.md$/i, "")
    .replace(/[\\/:*?"<>|#^[\]]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .trim();
  return slug
    ? `.slides-ng-export-${slug}-${timestamp}.html`
    : `.slides-ng-export-${timestamp}.html`;
}

/**
 * Render the deck file to a self-contained HTML document and write it to
 * the vault. Does NOT open the file — that's `openExternalInBrowser`'s job.
 * Split so unit tests can verify the write step without mocking Electron.
 */
export async function exportDeckToFile(
  app: App,
  file: TFile,
  timestamp: number = Date.now(),
  defaults: RenderDefaults = {}
): Promise<ExportResult> {
  const markdown = await app.vault.read(file);
  // Inline every referenced image as a data: URI so the exported .html is
  // self-contained and images render the SAME as the in-Obsidian preview.
  // Without this, the preview (which builds a resolver) showed images but
  // the export wrote raw app://local / relative / <img src> paths that a
  // file:// browser tab (and the PDF print) can't load. Reuses the shared
  // path|mtime cache so preview + export don't re-read the same bytes.
  const resolveImage =
    defaults.resolveImage ??
    (await buildImageDataUriResolver(app, file, sharedImageDataUriCache));
  const html = renderDeckStandalone(markdown, file.path, {
    ...defaults,
    resolveImage,
  });
  const vaultRelativePath = buildExportFilename(timestamp, file.basename ?? file.name);
  await app.vault.adapter.write(vaultRelativePath, html);

  // Resolve to an absolute on-disk path. The Obsidian filesystem adapter
  // exposes this through `getFullPath` (public on the DesktopAdapter).
  // We narrow with a type guard so the cross-platform code path stays
  // explicit; mobile builds won't see this codepath since the plugin is
  // `isDesktopOnly: true`.
  const adapter = app.vault.adapter as unknown as {
    getFullPath?: (path: string) => string;
  };
  const absolutePath =
    typeof adapter.getFullPath === "function"
      ? adapter.getFullPath(vaultRelativePath)
      : vaultRelativePath;

  return { vaultRelativePath, absolutePath, html };
}

/**
 * v0.13.31: build the filename for a PORTABLE, user-facing HTML export.
 * Unlike buildExportFilename (the hidden, dot-prefixed, timestamped
 * throwaway the PDF/browser flows use), this is a clean, deck-named file
 * the user saves to hand to someone — no dot prefix, no timestamp.
 */
export function buildPortableHtmlFilename(deckBasename?: string): string {
  const slug = (deckBasename ?? "")
    .replace(/\.md$/i, "")
    .replace(/[\\/:*?"<>|#^[\]]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .trim();
  return `${slug || "deck"}.html`;
}

/**
 * Render the deck to a self-contained HTML string + a suggested filename,
 * WITHOUT writing anything. Shares the image-inlining + standalone
 * template with exportDeckToFile; returns the HTML so the caller can hand
 * it to a native "Save As" dialog (the "Export HTML" button) rather than
 * the hidden throwaway path the browser/PDF flows use. The output is the
 * interactive reveal.js deck (same as Open-in-browser), not print mode.
 */
export async function buildPortableDeckHtml(
  app: App,
  file: TFile,
  defaults: RenderDefaults = {}
): Promise<{ html: string; suggestedName: string }> {
  const markdown = await app.vault.read(file);
  const resolveImage =
    defaults.resolveImage ??
    (await buildImageDataUriResolver(app, file, sharedImageDataUriCache));
  const html = renderDeckStandalone(markdown, file.path, {
    ...defaults,
    resolveImage,
  });
  return {
    html,
    suggestedName: buildPortableHtmlFilename(file.basename ?? file.name),
  };
}

/** Result of a portable "Export HTML" run. */
export interface PortableExportResult {
  /** Absolute path chosen in the dialog, or the vault-relative fallback
   *  path; null when the user cancelled the save dialog. */
  savedPath: string | null;
  canceled: boolean;
  /** True when the OS save dialog wasn't reachable and we wrote a
   *  deck-named file to the vault root instead. */
  usedVaultFallback: boolean;
}

/**
 * Show the OS "Save As" dialog for the portable HTML. Returns a string
 * path if the user picked one, `null` if they cancelled, or `undefined`
 * if the dialog module isn't reachable (headless / unit tests) so the
 * caller can fall back to a vault write. Host modules are required
 * through dynamic specifiers so esbuild leaves them external, mirroring
 * openExternalInBrowser's electron access.
 */
async function showHtmlSaveDialog(
  defaultName: string
): Promise<string | null | undefined> {
  type SaveDialog = {
    dialog?: {
      showSaveDialog: (
        opts: unknown
      ) => Promise<{ canceled: boolean; filePath?: string }>;
    };
  };
  try {
    let remote: SaveDialog | undefined;
    // Modern Obsidian exposes the save dialog via @electron/remote; older
    // builds via electron.remote. Try the modern path first.
    try {
      const remoteName = "@electron/remote";
      remote = require(remoteName) as SaveDialog;
    } catch {
      /* fall through to the legacy electron.remote below */
    }
    if (!remote || !remote.dialog) {
      const electronName = "electron";
      const electron = require(electronName) as { remote?: SaveDialog };
      remote = electron.remote;
    }
    if (!remote || !remote.dialog) return undefined;
    const res = await remote.dialog.showSaveDialog({
      title: "Export deck as portable HTML",
      defaultPath: defaultName,
      filters: [
        { name: "HTML", extensions: ["html"] },
        { name: "All files", extensions: ["*"] },
      ],
    });
    if (!res || res.canceled || !res.filePath) return null;
    return res.filePath;
  } catch {
    return undefined;
  }
}

/** Write a string to an absolute on-disk path via Node fs (external). */
async function writeFileAbsolute(absPath: string, content: string): Promise<void> {
  const fsName = "fs";
  const fs = require(fsName) as typeof import("fs");
  await fs.promises.writeFile(absPath, content, "utf8");
}

/**
 * The "Export HTML" workflow: render the self-contained deck, prompt for
 * a save location (native dialog), write it there. If the dialog isn't
 * reachable, fall back to writing a deck-named file at the vault root so
 * the feature still produces a portable file. Returns where it landed
 * (or canceled) for the caller's Notice.
 */
export async function exportPortableHtmlWithPrompt(
  app: App,
  file: TFile,
  defaults: RenderDefaults = {}
): Promise<PortableExportResult> {
  const { html, suggestedName } = await buildPortableDeckHtml(app, file, defaults);
  const chosen = await showHtmlSaveDialog(suggestedName);
  if (chosen === undefined) {
    await app.vault.adapter.write(suggestedName, html);
    return { savedPath: suggestedName, canceled: false, usedVaultFallback: true };
  }
  if (chosen === null) {
    return { savedPath: null, canceled: true, usedVaultFallback: false };
  }
  await writeFileAbsolute(chosen, html);
  return { savedPath: chosen, canceled: false, usedVaultFallback: false };
}

/**
 * v0.11.31: convert an absolute filesystem path to a `file:///` URL.
 * On Windows `C:\path\file.html` must become `file:///C:/path/file.html`
 * (three slashes, forward slashes only). On Unix `/home/.../file.html`
 * already starts with `/`, so `file://` + path naturally produces
 * `file:///home/...`. Previously we naively did `"file://" + absolutePath`,
 * which on Windows produced `file://C:\path\file.html?print-pdf` —
 * malformed URL → browsers ignore the query string → PDF print mode
 * never triggered (and "showNotes=true" never landed). This was the
 * user-reported "PDF options don't persist in the opened browser" bug.
 */
export function pathToFileUrl(absolutePath: string): string {
  const normalized = absolutePath.replace(/\\/g, "/");
  // v0.11.40: URL-encode each path segment so reserved chars in the
  // path (`&`, ` `, `?`, `#`, etc.) don't get parsed as URL syntax.
  // User reported their vault path contains `b&g` and the unencoded
  // `&` in the path was being mistaken for a query separator —
  // browsers dropped the entire `?print-pdf&showNotes=true` query
  // string. Encoding each segment individually preserves `/` as the
  // path separator while encoding everything else.
  const segments = normalized.split("/").map((seg, i) => {
    // Leave the drive letter (`C:`) untouched on Windows — the colon
    // is part of the file: URL scheme convention and `encodeURIComponent`
    // would mangle it to `C%3A`.
    if (i === 0 && /^[a-zA-Z]:$/.test(seg)) return seg;
    return encodeURIComponent(seg);
  });
  const encoded = segments.join("/");
  if (encoded.startsWith("/")) {
    return "file://" + encoded;
  }
  return "file:///" + encoded;
}

/**
 * Open a `file://` URL in the user's default browser via Electron's
 * `shell.openExternal`. Pure-IPC, no spawned process, no listening port.
 * Returns true on success, false if Electron isn't available (e.g. in
 * a unit-test environment) so the caller can show a sensible Notice.
 *
 * `urlSuffix` (e.g. `?print-pdf`) is appended verbatim after the file
 * path so callers can flip reveal.js into print mode.
 */
export async function openExternalInBrowser(
  absolutePath: string,
  urlSuffix = ""
): Promise<boolean> {
  // `electron` is supplied at runtime by Obsidian's renderer host. We
  // require it through a non-static specifier so esbuild doesn't try to
  // bundle it (the build config also marks it external).
  const electronModuleName = "electron";
  try {
    // Runtime-only access; the rule that would normally fire here isn't
    // configured in our eslint setup, so no disable directive needed.
    const electron: { shell?: { openExternal: (url: string) => Promise<void> } } =
      require(electronModuleName);
    if (!electron.shell) return false;
    await electron.shell.openExternal(pathToFileUrl(absolutePath) + urlSuffix);
    return true;
  } catch {
    return false;
  }
}

/**
 * Combined workflow: render + write + open. The common path for the
 * "Open in browser" button. Returns the export result so the caller
 * can show a Notice with the path.
 */
export async function exportAndOpen(
  app: App,
  file: TFile,
  timestamp: number = Date.now(),
  defaults: RenderDefaults = {}
): Promise<ExportResult & { opened: boolean }> {
  const result = await exportDeckToFile(app, file, timestamp, defaults);
  const opened = await openExternalInBrowser(result.absolutePath);
  return { ...result, opened };
}

/**
 * Build the URL suffix for PDF print mode given the user's options.
 * Combines reveal's print-pdf flag with any optional query params
 * the user selected in the export dialog.
 */
export function buildPdfUrlSuffix(opts: PdfExportOptions = {}): string {
  const params: string[] = ["print-pdf"];
  if (opts.showNotes) params.push("showNotes=true");
  if (opts.maxPagesPerSlide && opts.maxPagesPerSlide > 1) {
    params.push(`pdfMaxPagesPerSlide=${opts.maxPagesPerSlide}`);
  }
  return "?" + params.join("&");
}

/**
 * PDF-print variant — same export + open flow, but appends print-mode
 * URL params built from the user's PdfExportOptions. Theme + aspect-
 * ratio overrides flow through `defaults` so the rendered HTML's
 * Reveal.initialize() gets the right config; URL-only flags (notes,
 * pdfMaxPagesPerSlide) are encoded in the suffix.
 */
export async function exportAndOpenForPdf(
  app: App,
  file: TFile,
  timestamp: number = Date.now(),
  defaults: RenderDefaults = {},
  pdfOptions: PdfExportOptions = {}
): Promise<ExportResult & { opened: boolean }> {
  // Apply theme / aspect ratio overrides into the render defaults.
  const merged: RenderDefaults = { ...defaults };
  if (pdfOptions.themeOverride) {
    merged.defaultTheme = pdfOptions.themeOverride;
  }
  if (pdfOptions.aspectRatio === "16:9") {
    merged.pdfAspectWidth = 1280;
    merged.pdfAspectHeight = 720;
  } else if (pdfOptions.aspectRatio === "4:3") {
    merged.pdfAspectWidth = 1024;
    merged.pdfAspectHeight = 768;
  }
  // v0.11.43: bake print-pdf flags INTO the exported HTML so the
  // resulting file doesn't depend on the URL query reaching the
  // browser intact. Eliminates a whole class of "PDF export still
  // looks the same" failure modes where the path / shell / browser
  // strips the query.
  merged.forcePrintMode = true;
  if (pdfOptions.showNotes) merged.forceShowNotes = true;
  // v0.11.44: also bake pdfMaxPagesPerSlide. Was URL-only; users
  // saw slides splitting onto 2+ pages because the URL param wasn't
  // reaching reveal either.
  if (pdfOptions.maxPagesPerSlide && pdfOptions.maxPagesPerSlide > 1) {
    merged.forceMaxPagesPerSlide = pdfOptions.maxPagesPerSlide;
  }
  // v0.11.44: document-layout mode. Renders the deck as a flowing
  // document instead of slide cards — sections flow naturally, notes
  // inline, page breaks between slides. Better for text-heavy decks.
  if (pdfOptions.pdfStyle === "document") {
    merged.forcePrintDocument = true;
  }
  // v0.11.45: notes-emphasis layout — slide shrinks to top ~35%,
  // notes get the bottom ~60%. Implies showNotes (the layout makes
  // no sense without notes). Mutually exclusive with `document` mode.
  if (pdfOptions.pdfStyle === "slides-notes") {
    merged.forceNotesEmphasis = true;
    merged.forceShowNotes = true;
    // v0.11.50: notes-emphasis uses its own document-flow pagination
    // (page-break-after on each section, notes overflow naturally).
    // Reveal's pdfMaxPagesPerSlide > 1 generates extra empty pages
    // because reveal allocates fixed page slots per slide. Force
    // back to 1 — our CSS handles notes overflow with
    // page-break-inside: auto.
    merged.forceMaxPagesPerSlide = 1;
  }
  // v0.11.46: pass through all the new tweak options. Each one is
  // a CSS / JS branch in the iframe template; they all default to
  // off (or the deck's natural value) so this just expands the
  // surface area for experimentation, not the default behavior.
  if (pdfOptions.autoShrink) merged.forceAutoShrink = true;
  if (pdfOptions.pageSize && pdfOptions.pageSize !== "current") {
    merged.forcePageSize = pdfOptions.pageSize;
  }
  if (pdfOptions.pageMargin) merged.forcePageMargin = pdfOptions.pageMargin;
  if (pdfOptions.grayscale) merged.forceGrayscale = true;
  if (pdfOptions.hideBackgrounds) merged.forceHideBackgrounds = true;
  if (pdfOptions.slideNumberStamp) merged.forceSlideNumberStamp = true;
  if (pdfOptions.headerText) merged.forceHeaderText = pdfOptions.headerText;
  if (pdfOptions.footerText) merged.forceFooterText = pdfOptions.footerText;
  if (pdfOptions.notesAlign) merged.forceNotesAlign = pdfOptions.notesAlign;
  if (pdfOptions.pageOrientation) merged.forcePageOrientation = pdfOptions.pageOrientation;
  if (pdfOptions.selectedSlides && pdfOptions.selectedSlides.length > 0) {
    merged.selectedSlides = pdfOptions.selectedSlides;
  }
  const result = await exportDeckToFile(app, file, timestamp, merged);
  const suffix = buildPdfUrlSuffix(pdfOptions);
  const opened = await openExternalInBrowser(result.absolutePath, suffix);
  return { ...result, opened };
}
