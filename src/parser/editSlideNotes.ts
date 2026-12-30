/**
 * Pure helpers for editing speaker notes in deck markdown.
 *
 * Notes live as a trailing HTML comment in the slide's section,
 * matching @slidev/parser's convention (the LAST HTML comment in a
 * slide becomes the speaker note).
 *
 * v0.11.16: multi-line notes are now preserved. When the textarea
 * value contains newlines, the comment is written as the slidev
 * convention `<!--\nline1\nline2\n-->` (one comment, multiple
 * lines). Single-line input still writes a single-line comment for
 * backwards-compatibility with existing decks.
 *
 * Caveats:
 *   - Slide annotations `<!-- slide ... -->` and `<!-- element ... -->`
 *     are explicitly NOT treated as notes.
 *   - v0.11.14: when the deck uses `slides-ng-auto-h1-breaks: true`
 *     (frontmatter), top-level `#` headings become slide boundaries
 *     too — `findSlideRanges` peeks the flag and treats each `#`
 *     line as a slide break, matching `parseDeck`'s behaviour.
 */

import { parseAttrString } from "./annotations";
import { peekFrontmatterFlag } from "./parseDeck";
import { scanDeckSlides } from "./slideBoundaries";

export interface SlideRange {
  /** Inclusive — first line of the slide's content. */
  startLine: number;
  /** Exclusive — the next slide's `---` separator (or EOF for the last slide). */
  endLine: number;
}

export interface SlideNotesOptions {
  /** Global `autoH1Breaks` setting (frontmatter override still takes precedence). */
  autoH1Breaks?: boolean;
  /** 0-based vertical sub-slide index within the horizontal slide. */
  verticalIdx?: number;
}

export interface TargetSlideOptions extends SlideNotesOptions {
  /** Horizontal slide count reported by the preview, used to verify file sync. */
  expectedHorizontalCount?: number;
  /** Total slide count (including vertical sub-slides) reported by the preview. */
  expectedTotalSlides?: number;
}

export interface TargetSlideResolution {
  range: SlideRange | null;
  reason?: string;
}

/**
 * Split a deck's markdown into per-slide line ranges using the shared
 * line-aware boundary scanner so speaker-notes edits always agree with
 * `parseDeck`, `slideIndexFromCursor`, and `sourceLineForSlide`.
 */
export function findSlideRanges(
  markdown: string,
  options: { autoH1Breaks?: boolean } = {}
): SlideRange[] {
  return scanDeckSlides(markdown, { autoH1Breaks: options.autoH1Breaks }).map(
    (s) => ({
      startLine: s.contentStartLine,
      endLine: s.endLine,
    })
  );
}

/**
 * Resolve the exact line range for a target slide (and optional vertical
 * sub-slide). When `expectedHorizontalCount` or `expectedTotalSlides` are
 * provided and no longer match the file on disk, returns `{ range: null }`
 * with a human-readable reason so callers can avoid writing into the wrong slide.
 */
export function resolveTargetSlideRange(
  markdown: string,
  slideIdx: number,
  options: TargetSlideOptions = {}
): TargetSlideResolution {
  const slides = scanDeckSlides(markdown, {
    autoH1Breaks: options.autoH1Breaks,
  });

  if (
    options.expectedHorizontalCount !== undefined &&
    options.expectedHorizontalCount > 0 &&
    slides.length !== options.expectedHorizontalCount
  ) {
    return {
      range: null,
      reason: "the deck on disk has a different number of slides than the preview",
    };
  }

  if (
    options.expectedTotalSlides !== undefined &&
    options.expectedTotalSlides > 0
  ) {
    const totalSubSlides = slides.reduce((sum, s) => sum + s.verticals.length, 0);
    if (totalSubSlides !== options.expectedTotalSlides) {
      return {
        range: null,
        reason: "the deck on disk has different sub-slides than the preview",
      };
    }
  }

  if (!Number.isInteger(slideIdx) || slideIdx < 0 || slideIdx >= slides.length) {
    return {
      range: null,
      reason: `slide ${slideIdx + 1} was not found in the file`,
    };
  }

  const slide = slides[slideIdx];
  if (options.verticalIdx !== undefined) {
    if (
      !Number.isInteger(options.verticalIdx) ||
      options.verticalIdx < 0 ||
      options.verticalIdx >= slide.verticals.length
    ) {
      return {
        range: null,
        reason: `sub-slide ${slideIdx + 1}.${options.verticalIdx + 1} was not found in the file`,
      };
    }
    const v = slide.verticals[options.verticalIdx];
    return { range: { startLine: v.startLine, endLine: v.endLine } };
  }

  return { range: { startLine: slide.contentStartLine, endLine: slide.endLine } };
}

/**
 * Span (inclusive on both ends) of an existing notes comment within
 * a slide, with the comment's content already extracted, trimmed,
 * and decoded. Returns null when the slide has no trailing notes comment.
 *
 * Recognises all HTML comment shapes (`<!-- content -->`,
 * `<!--\nline1\nline2\n-->`, `<!-- line1\nline2\n-->`, and trailing
 * comments sharing a line with slide content), skipping fenced code
 * blocks and inline code spans.
 *
 * Annotations (`<!-- slide ... -->`, `<!-- slide: ... -->`,
 * `<!-- element ... -->`, `<!-- element: ... -->`) are NOT treated
 * as trailing note comments, matching `parseDeck.ts` (`reclassifyNote`).
 */
export interface NotesSpan {
  startLine: number;
  endLine: number;
  content: string;
  /** 0-based column of `<!--` on `startLine` (excluding any trailing `\r`). */
  startCol?: number;
  /** 0-based exclusive column immediately after `-->` on `endLine`. */
  endCol?: number;
}

/**
 * Error thrown by `replaceSlideNotes` when the requested note cannot
 * be stored safely without breaking slide boundaries or losing text.
 */
export class SlideNotesSaveError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SlideNotesSaveError";
  }
}

export type ReplaceSlideNotesResult =
  | { ok: true; markdown: string; changed: boolean }
  | { ok: false; reason: string };

interface ScannedComment {
  startLine: number;
  startCol: number;
  endLine: number;
  endCol: number;
  rawInner: string;
}

interface CommentScanResult {
  comments: ScannedComment[];
  hasNonWsAfterLastComment: boolean;
}

function stripTrailingCr(line: string): string {
  return line.endsWith("\r") ? line.slice(0, -1) : line;
}

/**
 * Matches `RECLASSIFY_NOTE_RE` in `src/parser/parseDeck.ts` on trimmed
 * comment content. Both space form (`slide class="x"`) and colon form
 * (`slide: class="x"`) are reclassified by the renderer as annotations,
 * not speaker notes.
 */
function isAnnotationContent(trimmedInner: string): boolean {
  return /^(slide|element):?\s+\S/.test(trimmedInner);
}

/**
 * Scan all closed HTML comments inside `lines[range.startLine .. range.endLine)`
 * in forward order, skipping fenced code blocks (backticks and tildes, respecting
 * fence length) and single-line inline backtick code spans.
 */
function scanSlideComments(lines: string[], range: SlideRange): CommentScanResult {
  const comments: ScannedComment[] = [];
  let fenceChar: "`" | "~" | null = null;
  let fenceLen = 0;
  let inComment = false;
  let commentStartLine = 0;
  let commentStartCol = 0;
  let commentChunks: string[] = [];
  let hasNonWsAfterLastComment = false;

  const end = Math.min(range.endLine, lines.length);
  for (let lineIdx = Math.max(0, range.startLine); lineIdx < end; lineIdx++) {
    const line = stripTrailingCr(lines[lineIdx]);

    if (!inComment) {
      if (fenceChar !== null) {
        const closeMatch = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
        if (
          closeMatch &&
          closeMatch[1][0] === fenceChar &&
          closeMatch[1].length >= fenceLen
        ) {
          fenceChar = null;
          fenceLen = 0;
        }
        hasNonWsAfterLastComment = true;
        continue;
      }

      const openMatch = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
      if (openMatch) {
        const ch = openMatch[1][0] as "`" | "~";
        if (ch === "~" || !openMatch[2].includes("`")) {
          fenceChar = ch;
          fenceLen = openMatch[1].length;
          hasNonWsAfterLastComment = true;
          continue;
        }
      }
    }

    if (inComment && line.length === 0) {
      commentChunks.push("");
      continue;
    }

    let col = 0;
    while (col < line.length) {
      if (inComment) {
        const closeIdx = line.indexOf("-->", col);
        if (closeIdx !== -1) {
          commentChunks.push(line.slice(col, closeIdx));
          comments.push({
            startLine: commentStartLine,
            startCol: commentStartCol,
            endLine: lineIdx,
            endCol: closeIdx + 3,
            rawInner: commentChunks.join("\n"),
          });
          inComment = false;
          commentChunks = [];
          hasNonWsAfterLastComment = false;
          col = closeIdx + 3;
          continue;
        }
        commentChunks.push(line.slice(col));
        break;
      }

      // Skip single-line CommonMark inline code spans so `` `<!--` ``
      // never opens a comment.
      if (line[col] === "`") {
        let ticks = 1;
        while (col + ticks < line.length && line[col + ticks] === "`") ticks++;
        hasNonWsAfterLastComment = true;
        let search = col + ticks;
        let closedAt = -1;
        while (search < line.length) {
          const nextTick = line.indexOf("`", search);
          if (nextTick === -1) break;
          let run = 1;
          while (nextTick + run < line.length && line[nextTick + run] === "`") run++;
          if (run === ticks) {
            closedAt = nextTick + run;
            break;
          }
          search = nextTick + run;
        }
        col = closedAt !== -1 ? closedAt : col + ticks;
        continue;
      }

      if (line.startsWith("<!--", col)) {
        inComment = true;
        commentStartLine = lineIdx;
        commentStartCol = col;
        commentChunks = [];
        col += 4;
        if (col === line.length) {
          commentChunks.push("");
        }
        continue;
      }

      if (line[col] !== " " && line[col] !== "\t") {
        hasNonWsAfterLastComment = true;
      }
      col++;
    }
  }

  if (inComment) {
    hasNonWsAfterLastComment = true;
  }

  return { comments, hasNonWsAfterLastComment };
}

/**
 * Encode speaker-note text so it can be stored safely inside a Markdown
 * HTML comment (`<!-- ... -->`) without:
 *   1. Closing the comment early (`-->` → `--\>`),
 *   2. Splitting horizontal slides (`---...` line → `\---...`),
 *   3. Splitting vertical sub-slides (standalone `--` line → `\--`), or
 *   4. Being reclassified as a `slide`/`element` annotation
 *      (leading `slide `/`element ` → `&#115;lide `/`&#101;lement `).
 *
 * Every transformation is a lossless bijection: raw markdown stays
 * human-readable, marked renders the intended characters in speaker view,
 * and `decodeNoteContent(encodeNoteContent(s)) === s`.
 */
export function encodeNoteContent(raw: string): string {
  // 1. Escape `-->` anywhere (doubling existing backslashes in `--\*>`)
  let out = raw.replace(/--(\\*)>/g, "--\\$1>");

  // 2. Escape lines that start with `---` or contain only `--`
  out = out
    .split("\n")
    .map((line) => {
      if (/^[ \t]*\\*---/.test(line)) {
        return line.replace(/^([ \t]*)(\\*)(---)/, "$1\\$2$3");
      }
      if (/^[ \t]*\\*--[ \t]*$/.test(line)) {
        return line.replace(/^([ \t]*)(\\*)(--[ \t]*)$/, "$1\\$2$3");
      }
      return line;
    })
    .join("\n");

  // 3. Escape leading lowercase `slide`/`element` annotation prefix
  if (/^&(?:amp;)*#(?:115;lide|101;lement):?\s+\S/.test(out)) {
    out = "&amp;" + out.slice(1);
  } else if (/^slide:?\s+\S/.test(out)) {
    out = "&#115;" + out.slice(1);
  } else if (/^element:?\s+\S/.test(out)) {
    out = "&#101;" + out.slice(1);
  }

  return out;
}

/**
 * Inverse of `encodeNoteContent`. Restores the exact text the author typed.
 */
export function decodeNoteContent(encoded: string): string {
  let out = encoded;

  // Reverse of step 3
  if (/^&#115;lide:?\s+\S/.test(out)) {
    out = "s" + out.slice(6);
  } else if (/^&#101;lement:?\s+\S/.test(out)) {
    out = "e" + out.slice(6);
  } else if (/^&amp;(?:amp;)*#(?:115;lide|101;lement):?\s+\S/.test(out)) {
    out = "&" + out.slice(5);
  }

  // Reverse of step 2
  out = out
    .split("\n")
    .map((line) => {
      if (/^[ \t]*\\+---/.test(line)) {
        return line.replace(/^([ \t]*)\\(\\*)(---)/, "$1$2$3");
      }
      if (/^[ \t]*\\+--[ \t]*$/.test(line)) {
        return line.replace(/^([ \t]*)\\(\\*)(--[ \t]*)$/, "$1$2$3");
      }
      return line;
    })
    .join("\n");

  // Reverse of step 1
  out = out.replace(/--\\(\\*)>/g, "--$1>");

  return out;
}

/**
 * Read the `notes="..."` attribute from any `<!-- slide ... -->` /
 * `<!-- slide: ... -->` annotation comments in the slide, matching
 * `extractSlideAttrs` + `renderDeck.ts` (`opts.note ?? slideAttrNotes`).
 */
function readSlideAttrNotes(comments: ScannedComment[]): string | undefined {
  let notes: string | undefined;
  for (const c of comments) {
    const trimmed = c.rawInner.trim();
    const m = /^slide:?\s+([^-][\s\S]*)$/.exec(trimmed);
    if (!m) continue;
    const attrs = parseAttrString(m[1]);
    if (Object.prototype.hasOwnProperty.call(attrs, "notes")) {
      notes = attrs.notes;
    }
  }
  return notes;
}

function findNotesSpanFromScan(scan: CommentScanResult): NotesSpan | null {
  if (scan.comments.length === 0 || scan.hasNonWsAfterLastComment) return null;
  const last = scan.comments[scan.comments.length - 1];
  const trimmed = last.rawInner.trim();
  if (trimmed.length === 0 || isAnnotationContent(trimmed)) return null;
  return {
    startLine: last.startLine,
    endLine: last.endLine,
    startCol: last.startCol,
    endCol: last.endCol,
    content: decodeNoteContent(trimmed),
  };
}

export function findNotesSpan(
  lines: string[],
  range: SlideRange
): NotesSpan | null {
  return findNotesSpanFromScan(scanSlideComments(lines, range));
}

/**
 * Backwards-compat shim. Returns the start line of the notes
 * comment (single- or multi-line) or -1.
 */
export function findNotesLine(lines: string[], range: SlideRange): number {
  const span = findNotesSpan(lines, range);
  return span ? span.startLine : -1;
}

/**
 * Read the existing notes markdown for a slide (the comment's content,
 * with leading/trailing whitespace trimmed and safe escapes decoded,
 * or falling back to `<!-- slide notes="..." -->` just as `renderDeck.ts`
 * does) or `""` if none.
 */
export function readSlideNotes(
  markdown: string,
  slideIdx: number,
  options?: SlideNotesOptions
): string {
  const { range } = resolveTargetSlideRange(markdown, slideIdx, options);
  if (!range) return "";
  const lines = markdown.split("\n");
  const scan = scanSlideComments(lines, range);
  const span = findNotesSpanFromScan(scan);
  if (span) return span.content;
  const attrNotes = readSlideAttrNotes(scan.comments);
  return attrNotes !== undefined ? attrNotes : "";
}

/**
 * Check whether an encoded multi-line note would break slide splitting in
 * `@slidev/parser` or `findSlideRanges` (unclosed code fence lines, or a
 * top-level `# ` heading when `slides-ng-auto-h1-breaks` is enabled).
 */
function validateSafeToStore(
  encoded: string,
  markdown: string,
  isMultiline: boolean,
  globalAutoH1Breaks = false
): string | null {
  if (!isMultiline) return null;

  const noteLines = encoded.split("\n");

  // 1. CommonMark fence balance (``` and ~~~)
  let fenceChar: "`" | "~" | null = null;
  let fenceLen = 0;
  for (const line of noteLines) {
    if (fenceChar !== null) {
      const closeMatch = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
      if (
        closeMatch &&
        closeMatch[1][0] === fenceChar &&
        closeMatch[1].length >= fenceLen
      ) {
        fenceChar = null;
        fenceLen = 0;
      }
    } else {
      const openMatch = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
      if (openMatch) {
        const ch = openMatch[1][0] as "`" | "~";
        if (ch === "~" || !openMatch[2].includes("`")) {
          fenceChar = ch;
          fenceLen = openMatch[1].length;
        }
      }
    }
  }
  if (fenceChar !== null) {
    return "Speaker notes cannot contain an unclosed code fence line, because it would merge following slides.";
  }

  // 2. @slidev/parser & findSlideRanges backtick-fence parity check
  //    (catches lines like ```inline``` at column 0 that @slidev/parser
  //    treats as an unclosed fence opener).
  let slidevInFence = false;
  for (const line of noteLines) {
    if (/^\s*```/.test(line)) {
      slidevInFence = !slidevInFence;
    }
  }
  if (slidevInFence) {
    return "Speaker notes cannot contain an unmatched triple-backtick line, because it would merge following slides.";
  }

  // 3. Top-level `# ` heading inside multi-line note in auto-h1-breaks mode
  if (peekFrontmatterFlag(markdown, "slides-ng-auto-h1-breaks") ?? globalAutoH1Breaks) {
    let inBackticks = false;
    for (const line of noteLines) {
      if (/^```/.test(line)) inBackticks = !inBackticks;
      if (!inBackticks && /^#\s/.test(line)) {
        return "Speaker notes cannot contain a top-level '# ' heading line when automatic slide breaks on headings are on, because it would split the slide.";
      }
    }
  }

  return null;
}

function detectCrSuffix(markdown: string, rawLines: string[], anchorLine: number): string {
  if (anchorLine >= 0 && anchorLine < rawLines.length - 1) {
    if (rawLines[anchorLine].endsWith("\r")) return "\r";
    return "";
  }
  if (anchorLine > 0 && anchorLine - 1 < rawLines.length - 1) {
    if (rawLines[anchorLine - 1].endsWith("\r")) return "\r";
    return "";
  }
  return markdown.includes("\r\n") ? "\r" : "";
}

/**
 * Replace or remove a single comment span inside `rawLines` without
 * altering any text outside the comment or corrupting line endings.
 */
function replaceCommentSpan(
  rawLines: string[],
  span: { startLine: number; startCol: number; endLine: number; endCol: number },
  replacementLines: string[],
  cr: string
): void {
  const firstRaw = rawLines[span.startLine];
  const firstLine = stripTrailingCr(firstRaw);
  const lastRaw = rawLines[span.endLine];
  const lastHasCr = lastRaw.endsWith("\r");
  const lastLine = stripTrailingCr(lastRaw);
  const lastIsEofNoNewline = span.endLine === rawLines.length - 1 && !lastHasCr;

  const prefix = firstLine.slice(0, span.startCol);
  const suffix = lastLine.slice(span.endCol);
  const hasPrefixText = prefix.trim().length > 0;
  const hasSuffixText = suffix.trim().length > 0;
  const spanLineCount = span.endLine - span.startLine + 1;

  if (replacementLines.length === 0) {
    if (!hasPrefixText && !hasSuffixText) {
      rawLines.splice(span.startLine, spanLineCount);
      if (
        lastIsEofNoNewline &&
        rawLines.length > 0 &&
        rawLines[rawLines.length - 1].endsWith("\r")
      ) {
        rawLines[rawLines.length - 1] = rawLines[rawLines.length - 1].slice(0, -1);
      }
      return;
    }

    let combined: string;
    if (hasPrefixText && hasSuffixText) {
      combined = `${prefix.replace(/[ \t]+$/, "")} ${suffix.replace(/^[ \t]+/, "")}`;
    } else if (hasPrefixText) {
      combined = prefix.replace(/[ \t]+$/, "");
    } else {
      combined = suffix.replace(/^[ \t]+/, "");
    }
    rawLines.splice(span.startLine, spanLineCount, combined + (lastHasCr ? "\r" : ""));
    return;
  }

  if (replacementLines.length === 1) {
    const lineOut =
      hasPrefixText || hasSuffixText
        ? `${prefix}${replacementLines[0]}${suffix}`
        : replacementLines[0];
    rawLines.splice(span.startLine, spanLineCount, lineOut + (lastHasCr ? "\r" : ""));
    return;
  }

  // Multi-line replacement
  const outLines: string[] = [];
  if (hasPrefixText) {
    outLines.push(prefix.replace(/[ \t]+$/, "") + cr);
  }
  for (let i = 0; i < replacementLines.length; i++) {
    const isLast = i === replacementLines.length - 1;
    const lineBody = isLast && hasSuffixText
      ? `${replacementLines[i]}${suffix}`
      : replacementLines[i];
    const ending = isLast ? (lastHasCr ? "\r" : "") : cr;
    outLines.push(lineBody + ending);
  }
  rawLines.splice(span.startLine, spanLineCount, ...outLines);
}

/**
 * Strip `notes=...` attributes from `<!-- slide ... -->` annotations in
 * `range` when the user clears speaker notes. Preserves all other slide
 * attributes (such as `class="hero"`). Removes the annotation comment
 * only if `notes` was its sole attribute.
 */
function stripSlideAttrNotes(
  rawLines: string[],
  range: SlideRange,
  cr: string
): void {
  const scan = scanSlideComments(rawLines, range);
  const targets: ScannedComment[] = [];
  for (const c of scan.comments) {
    const trimmed = c.rawInner.trim();
    const m = /^slide:?\s+([^-][\s\S]*)$/.exec(trimmed);
    if (!m) continue;
    const attrs = parseAttrString(m[1]);
    if (Object.prototype.hasOwnProperty.call(attrs, "notes")) {
      targets.push(c);
    }
  }
  if (targets.length === 0) return;

  // Apply in reverse order so earlier line/column offsets remain valid.
  for (let i = targets.length - 1; i >= 0; i--) {
    const c = targets[i];
    const prefixMatch = /^(\s*slide:?\s+)([\s\S]*?)(\s*)$/.exec(c.rawInner);
    if (!prefixMatch) continue;
    const [, lead, body, trail] = prefixMatch;
    const strippedBody = body
      .replace(/(?:^|\s)notes(?:\s*=\s*(?:"[^"]*"|'[^']*'|\S+))?(?=$|\s)/g, " ")
      .replace(/\s{2,}/g, " ")
      .trim();

    if (strippedBody.length === 0) {
      replaceCommentSpan(rawLines, c, [], cr);
    } else {
      const rebuilt = `<!--${lead}${strippedBody}${trail || " "}-->`;
      replaceCommentSpan(rawLines, c, rebuilt.split("\n"), cr);
    }
  }
}

/** Number of sub-slides in each slide, such as "1,3,1". */
function slideShape(markdown: string, options?: SlideNotesOptions): string {
  return scanDeckSlides(markdown, { autoH1Breaks: options?.autoH1Breaks })
    .map((slide) => slide.verticals.length)
    .join(",");
}

/**
 * Result-returning variant of `replaceSlideNotes`. Returns
 * `{ ok: false, reason }` instead of throwing if the note cannot be
 * stored safely without corrupting the file.
 */
export function replaceSlideNotesSafe(
  markdown: string,
  slideIdx: number,
  newNotes: string,
  options?: SlideNotesOptions
): ReplaceSlideNotesResult {
  const { range } = resolveTargetSlideRange(markdown, slideIdx, options);
  if (!range) {
    return { ok: false, reason: "Could not locate this slide in the file. Nothing was saved." };
  }

  const rawLines = markdown.split("\n");
  const scan = scanSlideComments(rawLines, range);
  const existing = findNotesSpanFromScan(scan);
  const attrNotes = readSlideAttrNotes(scan.comments);
  const currentNote = existing ? existing.content : (attrNotes ?? "");

  const normalizedNew = newNotes.replace(/\r\n/g, "\n").replace(/^\s+|\s+$/g, "");

  // Saving an unchanged note leaves the file byte-for-byte untouched.
  if (normalizedNew === currentNote) {
    return { ok: true, markdown, changed: false };
  }

  const cr = detectCrSuffix(markdown, rawLines, existing ? existing.startLine : range.endLine - 1);

  let replacement: string[];
  if (normalizedNew.length === 0) {
    replacement = [];
  } else {
    const encoded = encodeNoteContent(normalizedNew);
    const isMultiline = encoded.includes("\n");
    const unsafeReason = validateSafeToStore(
      encoded,
      markdown,
      isMultiline,
      options?.autoH1Breaks
    );
    if (unsafeReason !== null) {
      return { ok: false, reason: unsafeReason };
    }
    replacement = isMultiline
      ? ["<!--", ...encoded.split("\n"), "-->"]
      : [`<!-- ${encoded} -->`];
  }

  if (existing) {
    const beforeLineCount = rawLines.length;
    replaceCommentSpan(
      rawLines,
      {
        startLine: existing.startLine,
        startCol: existing.startCol ?? 0,
        endLine: existing.endLine,
        endCol:
          existing.endCol ?? stripTrailingCr(rawLines[existing.endLine]).length,
      },
      replacement,
      cr
    );
    if (replacement.length === 0 && attrNotes !== undefined) {
      const updatedEnd = range.endLine + (rawLines.length - beforeLineCount);
      stripSlideAttrNotes(
        rawLines,
        { startLine: range.startLine, endLine: Math.max(range.startLine, updatedEnd) },
        cr
      );
    }
  } else if (replacement.length === 0) {
    if (attrNotes !== undefined) {
      stripSlideAttrNotes(rawLines, range, cr);
    }
  } else {
    // Insert at end of slide, skipping trailing blank lines.
    let insertAt = range.endLine;
    while (insertAt > range.startLine && rawLines[insertAt - 1].trim() === "") {
      insertAt--;
    }
    const atEofNoNewline = insertAt === rawLines.length;
    if (
      atEofNoNewline &&
      cr === "\r" &&
      insertAt > 0 &&
      !rawLines[insertAt - 1].endsWith("\r")
    ) {
      rawLines[insertAt - 1] += "\r";
    }
    const preceding = insertAt > 0 ? rawLines[insertAt - 1] : "";
    const toInsert =
      preceding.trim().length > 0 ? ["", ...replacement] : [...replacement];
    const formatted = toInsert.map((line, i) => {
      const isLast = i === toInsert.length - 1;
      return line + (atEofNoNewline && isLast ? "" : cr);
    });
    rawLines.splice(insertAt, 0, ...formatted);
  }

  const candidate = rawLines.join("\n");

  // Belt-and-suspenders structural verification before committing output.
  if (slideShape(candidate, options) !== slideShape(markdown, options)) {
    return {
      ok: false,
      reason: "Cannot save speaker note because it would change the number of slides.",
    };
  }
  const roundTripped = readSlideNotes(candidate, slideIdx, options);
  if (roundTripped !== normalizedNew) {
    return {
      ok: false,
      reason: "Cannot save speaker note safely because it could not be read back identically.",
    };
  }

  return { ok: true, markdown: candidate, changed: candidate !== markdown };
}

/**
 * Replace (or insert) the notes for a slide. Returns the updated
 * markdown. If `newNotes` is empty/whitespace and an existing notes
 * comment is found, it's removed. If no comment exists and
 * `newNotes` is non-empty, a new comment is inserted at the end of
 * the slide (after the last non-empty content line).
 *
 * Throws `SlideNotesSaveError` if the note cannot be stored safely
 * without breaking slide boundaries.
 *
 * Format selection:
 *   - Single-line input → `<!-- content -->` (one line)
 *   - Multi-line input → `<!--\nline1\nline2\n-->` (slidev format)
 */
export function replaceSlideNotes(
  markdown: string,
  slideIdx: number,
  newNotes: string,
  options?: SlideNotesOptions
): string {
  const result = replaceSlideNotesSafe(markdown, slideIdx, newNotes, options);
  if (!result.ok) {
    throw new SlideNotesSaveError(result.reason);
  }
  return result.markdown;
}
