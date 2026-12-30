import {
  advanceHtmlComment,
  findTopFrontmatterEnd,
  isClosingFence,
  matchOpeningFence,
  peekTopFrontmatterFlag,
  peekTopFrontmatterRaw,
  scanDeckSlides,
  splitLinesNoCR,
  type CodeFenceState,
} from "./slideBoundaries";

/**
 * A single slide in our internal representation.
 */
export interface Slide {
  /** Markdown content of the slide body (frontmatter and notes already stripped). */
  content: string;
  /** Per-slide frontmatter (Slidev syntax: `--- foo: bar ---` between separators). */
  frontmatter: Record<string, unknown>;
  /** Speaker notes (from `<!-- ... -->` at slide end). */
  note?: string;
  /** Optional explicit title (from frontmatter or first heading). */
  title?: string;
}

/**
 * Deck-level data. `headmatter` is the top-of-file frontmatter (theme,
 * transition, etc.); slides are in order; errors carry any parser warnings.
 */
export interface Deck {
  headmatter: Record<string, unknown>;
  slides: Slide[];
  errors: { row: number; message: string }[];
}

/**
 * Trailing HTML comments at the end of a slide are extracted into `note`,
 * with the `<!-- -->` delimiters stripped. That means `<!-- element class="x" -->`
 * or `<!-- slide: ... -->` trailing a paragraph gets misclassified as a speaker
 * note. This regex recognises the misclassification so we can re-inject those
 * markers back into the slide's content and let the annotation pipeline handle them.
 */
const RECLASSIFY_NOTE_RE = /^\s*(slide|element):?\s+([\s\S]*?)\s*$/;

/**
 * v0.11.5: cheap regex peek into the top-of-file frontmatter to find
 * a boolean-ish value for a single named key. Returns `undefined`
 * when the key is absent so callers can distinguish "not set" from
 * "set to false."
 */
export function peekFrontmatterFlag(
  markdown: string,
  key: string
): boolean | undefined {
  return peekTopFrontmatterFlag(markdown, key);
}

/**
 * v0.11.17: lower-level peek that returns the raw frontmatter value
 * (lowercased, unquoted, trimmed) without coercing to bool. Returns
 * undefined when the key is absent or there's no frontmatter block.
 */
export function peekFrontmatterRaw(
  markdown: string,
  key: string
): string | undefined {
  return peekTopFrontmatterRaw(markdown, key);
}

function extractTrailingNoteAndContent(rawBody: string): {
  content: string;
  note: string | undefined;
} {
  let content = rawBody.trim();
  let note: string | undefined;
  const comments = Array.from(content.matchAll(/<!--([\s\S]*?)-->/g));
  if (comments.length > 0) {
    const last = comments[comments.length - 1];
    if (
      last.index !== undefined &&
      last.index + last[0].length >= content.length
    ) {
      note = last[1].trim();
      content = content.slice(0, last.index).trim();
    }
  }
  return { content, note };
}

function reclassifyNote(
  rawContent: string,
  rawNote: string | undefined
): {
  content: string;
  note: string | undefined;
} {
  if (!rawNote) {
    return { content: rawContent, note: undefined };
  }
  const m = RECLASSIFY_NOTE_RE.exec(rawNote);
  if (!m) {
    return { content: rawContent, note: rawNote };
  }
  // Re-inject as a proper HTML comment at the end of content so the
  // annotation parser (extractSlideAttrs / applyElementAnnotations)
  // picks it up. The kind is preserved (`slide` or `element`).
  const reInjected = `\n\n<!-- ${m[1]} ${m[2]} -->`;
  return { content: rawContent + reInjected, note: undefined };
}

function extractSlideTitle(
  content: string,
  frontmatter: Record<string, unknown>
): string | undefined {
  if (typeof frontmatter.title === "string" && frontmatter.title.length > 0) {
    return frontmatter.title;
  }
  if (typeof frontmatter.name === "string" && frontmatter.name.length > 0) {
    return frontmatter.name;
  }
  const match = content.match(/^(#+) (.*)$/m);
  return match?.[2]?.trim();
}

/**
 * v0.11.5: pre-parse helper that turns every top-level `#` heading into
 * the start of a new slide. The top-of-file frontmatter block is not
 * touched, and existing `---` separators, fenced code blocks (```` ``` ````
 * and `~~~`), and multi-line HTML comments are respected.
 *
 * Retained as an exported pure helper for tests and callers; `parseDeck`
 * itself splits directly via `scanDeckSlides` so all slide counters share
 * exact original line numbers.
 */
export function injectH1SlideBreaks(markdown: string): string {
  const rawLines = markdown.split("\n");
  const lines = splitLinesNoCR(markdown);
  const topFmClose = findTopFrontmatterEnd(lines);
  const startIdx = topFmClose !== -1 ? topFmClose + 1 : 0;

  const out: string[] = rawLines.slice(0, startIdx);
  let hasBodyContent = false;
  let fence: CodeFenceState | null = null;
  let inHtmlComment = false;

  for (let i = startIdx; i < lines.length; i++) {
    const rawLine = rawLines[i];
    const line = lines[i];

    if (fence !== null) {
      if (isClosingFence(line, fence)) fence = null;
      if (line.trim().length > 0) hasBodyContent = true;
      out.push(rawLine);
      continue;
    }

    if (inHtmlComment) {
      inHtmlComment = advanceHtmlComment(line, true);
      if (line.trim().length > 0) hasBodyContent = true;
      out.push(rawLine);
      continue;
    }

    const opened = matchOpeningFence(line);
    if (opened !== null) {
      fence = opened;
      hasBodyContent = true;
      out.push(rawLine);
      continue;
    }

    if (/^-{3,}[ \t]*$/.test(line)) {
      hasBodyContent = false;
      out.push(rawLine);
      continue;
    }

    if (/^#\s/.test(line)) {
      if (!hasBodyContent) {
        hasBodyContent = true;
        inHtmlComment = advanceHtmlComment(line, false);
        out.push(rawLine);
        continue;
      }
      // Walk back past blank lines to see if the previous non-blank
      // line is already a `---` separator.
      let j = out.length - 1;
      while (j >= startIdx && out[j].trim() === "") j--;
      const prevNonBlank = j >= startIdx ? out[j].trim() : "";
      if (/^-{3,}$/.test(prevNonBlank)) {
        hasBodyContent = true;
        inHtmlComment = advanceHtmlComment(line, false);
        out.push(rawLine);
        continue;
      }
      out.push("", "---", "");
      out.push(rawLine);
      hasBodyContent = true;
      inHtmlComment = advanceHtmlComment(line, false);
      continue;
    }

    inHtmlComment = advanceHtmlComment(line, false);
    if (line.trim().length > 0) hasBodyContent = true;
    out.push(rawLine);
  }

  return out.join("\n");
}

/**
 * Parse a markdown source string into our Deck representation.
 *
 * Uses `scanDeckSlides` so the rendered deck and all line-counting helpers
 * (`findSlideRanges`, `slideIndexFromCursor`, `sourceLineForSlide`) agree
 * on slide boundaries and counts.
 *
 * @param markdown raw markdown source (the file's contents)
 * @param _filepath retained for signature compatibility
 * @param options.autoH1Breaks when true, every top-level `#` heading
 *   starts a new slide automatically (v0.11.5+). Default false.
 */
export function parseDeck(
  markdown: string,
  _filepath = "deck.md",
  options: { autoH1Breaks?: boolean } = {}
): Deck {
  const lines = splitLinesNoCR(markdown);
  const boundaries = scanDeckSlides(markdown, {
    autoH1Breaks: options.autoH1Breaks,
  });

  const errors: { row: number; message: string }[] = [];
  const slides: Slide[] = boundaries.map((b) => {
    if (b.frontmatterErrors.length > 0) {
      errors.push(...b.frontmatterErrors);
    }
    const rawBody = lines.slice(b.contentStartLine, b.endLine).join("\n");
    const extracted = extractTrailingNoteAndContent(rawBody);
    const { content, note } = reclassifyNote(extracted.content, extracted.note);
    const title = extractSlideTitle(content, b.frontmatter);
    return {
      content,
      frontmatter: b.frontmatter,
      note,
      title,
    };
  });

  const headmatter = slides.length > 0 ? slides[0].frontmatter : {};

  return {
    headmatter,
    slides,
    errors,
  };
}
