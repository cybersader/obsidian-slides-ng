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
 * a slide, with the comment's content already extracted and trimmed.
 * Returns null when the slide has no trailing notes comment.
 *
 * Recognises BOTH formats:
 *   - Single line:  `<!-- content -->`
 *   - Multi-line:   `<!--`  ...  `-->`  (slidev's stringify format)
 *
 * Annotations (`<!-- slide ... -->`, `<!-- element ... -->`) are
 * NOT treated as notes.
 */
export interface NotesSpan {
  startLine: number;
  endLine: number;
  content: string;
}

export function findNotesSpan(
  lines: string[],
  range: SlideRange
): NotesSpan | null {
  // Walk past trailing blank lines.
  let bottom = range.endLine - 1;
  while (bottom >= range.startLine && lines[bottom].trim() === "") bottom--;
  if (bottom < range.startLine) return null;

  const bottomTrim = lines[bottom].trim();

  // Single-line `<!-- ... -->`
  const single = /^<!--\s*([\s\S]*?)\s*-->$/.exec(bottomTrim);
  if (single) {
    const content = single[1];
    if (/^(slide|element)\s+/.test(content)) return null;
    return { startLine: bottom, endLine: bottom, content };
  }

  // Multi-line: bottom line must be just `-->` (allow trailing space).
  if (bottomTrim !== "-->") return null;
  // Walk backward for the opening `<!--` on its own line.
  let top = bottom - 1;
  while (top >= range.startLine && lines[top].trim() !== "<!--") top--;
  if (top < range.startLine) return null;
  const inner = lines.slice(top + 1, bottom).join("\n");
  const content = inner.replace(/^\s+|\s+$/g, "");
  if (/^(slide|element)\s+/.test(content)) return null;
  return { startLine: top, endLine: bottom, content };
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
 * with leading/trailing whitespace trimmed) or `""` if none.
 */
export function readSlideNotes(
  markdown: string,
  slideIdx: number,
  options?: SlideNotesOptions
): string {
  const { range } = resolveTargetSlideRange(markdown, slideIdx, options);
  if (!range) return "";
  const lines = markdown.split("\n");
  const span = findNotesSpan(lines, range);
  return span ? span.content : "";
}

/**
 * Replace (or insert) the notes for a slide. Returns the updated
 * markdown. If `newNotes` is empty/whitespace and an existing notes
 * comment is found, it's removed. If no comment exists and
 * `newNotes` is non-empty, a new comment is inserted at the end of
 * the slide (after the last non-empty content line).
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
  const { range } = resolveTargetSlideRange(markdown, slideIdx, options);
  if (!range) return markdown;
  const lines = markdown.split("\n");
  const existing = findNotesSpan(lines, range);

  const trimmed = newNotes.replace(/^\s+|\s+$/g, "");
  const isMultiline = /\r?\n/.test(trimmed);

  let replacement: string[];
  if (trimmed.length === 0) {
    replacement = [];
  } else if (isMultiline) {
    replacement = ["<!--", ...trimmed.split(/\r?\n/), "-->"];
  } else {
    replacement = [`<!-- ${trimmed} -->`];
  }

  if (existing) {
    const count = existing.endLine - existing.startLine + 1;
    lines.splice(existing.startLine, count, ...replacement);
  } else if (replacement.length > 0) {
    // Insert at end of slide. Skip trailing blank lines.
    let insertAt = range.endLine;
    while (insertAt > range.startLine && lines[insertAt - 1].trim() === "") {
      insertAt--;
    }
    const preceding = insertAt > 0 ? lines[insertAt - 1] : "";
    if (preceding.trim().length > 0) {
      lines.splice(insertAt, 0, "", ...replacement);
    } else {
      lines.splice(insertAt, 0, ...replacement);
    }
  }

  return lines.join("\n");
}
