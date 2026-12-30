/**
 * Single line-aware source of truth for slide boundaries, frontmatter blocks,
 * and vertical sub-slides across the parser, renderer, cursor-follow,
 * "Find in note", and speaker-notes editor.
 *
 * Rules for per-slide settings vs. normal slides:
 *   1. At line 0 (top of the file), `--- ... ---` is always treated as the
 *      deck's YAML frontmatter with any keys (matching Obsidian Properties
 *      and Slidev headmatter).
 *   2. Later in the file, lines between two exact `---` separators count as
 *      per-slide settings only when:
 *        - the first line after the opening `---` is non-blank,
 *        - there is a closing exact `---` line with at least one line between,
 *        - no line at column 0 starts with `#` (Markdown heading) or `<!--`,
 *        - it parses as valid YAML with zero errors into a non-empty plain
 *          key-value object,
 *        - every top-level key is a lowercase setting identifier
 *          (`/^[a-z][a-zA-Z0-9_-]*$/`), and
 *        - either at least one key is a recognized slide setting
 *          (`slides-ng-*` or standard Slidev/Slides NG per-slide keys), or
 *          every entry has a structured / non-prose value (boolean, number,
 *          array, nested object, or single-token string without spaces).
 *      Anything else appears as a normal slide.
 */

import { isMap, parseDocument } from "yaml";

export interface LineRange {
  /** Inclusive 0-based line index in the original document. */
  startLine: number;
  /** Exclusive 0-based line index in the original document. */
  endLine: number;
}

export interface VerticalSlideSpan extends LineRange {
  /** 0-based vertical sub-slide index within its parent horizontal slide. */
  vIndex: number;
}

export interface DeckSlideBoundary {
  /** 0-based horizontal slide index. */
  index: number;
  /**
   * Inclusive 0-based line where this slide begins in the file
   * (includes top-of-file or per-slide frontmatter when present).
   */
  rawStartLine: number;
  /**
   * Inclusive 0-based line where this slide's body content begins
   * (immediately after any closing frontmatter `---` line).
   */
  contentStartLine: number;
  /**
   * Exclusive 0-based line where this slide ends (next separator line,
   * next auto-H1 heading line, or `lines.length` at EOF).
   */
  endLine: number;
  /** Parsed YAML frontmatter object for this slide (`{}` if none). */
  frontmatter: Record<string, unknown>;
  /** Whether this slide opened with a frontmatter block. */
  hasFrontmatter: boolean;
  /** Line span of the frontmatter block (including `---` delimiters), if any. */
  frontmatterRange?: LineRange;
  /** YAML parse errors from top-of-file frontmatter, if any. */
  frontmatterErrors: { row: number; message: string }[];
  /** Vertical sub-slides (`--`-separated) inside `[contentStartLine, endLine)`. */
  verticals: VerticalSlideSpan[];
}

export interface ScanDeckOptions {
  /** When true, top-level `# ` headings start a new slide unless frontmatter overrides it. */
  autoH1Breaks?: boolean;
}

export interface CodeFenceState {
  char: "`" | "~";
  len: number;
}

/** Exact three dashes (optional trailing spaces/tabs) — can delimit frontmatter or slides. */
const EXACT_TRIPLE_DASH_RE = /^---[ \t]*$/;

/** Three or more dashes (optional trailing spaces/tabs) — horizontal slide separator. */
const HORIZONTAL_SEP_RE = /^-{3,}[ \t]*$/;

/** Exact two dashes at column 0 (optional trailing spaces/tabs) — vertical sub-slide separator. */
const VERTICAL_SEP_RE = /^--[ \t]*$/;

/** Valid lowercase setting key identifier (rejects capitalized prose labels and keys with spaces). */
const SETTING_KEY_RE = /^[a-z][a-zA-Z0-9_-]*$/;

/**
 * Recognized per-slide setting keys (unprefixed Slides NG + standard Slidev).
 * Any key starting with `slides-ng-` is also recognized automatically.
 */
const KNOWN_SLIDE_SETTING_KEYS = new Set<string>([
  // Slides NG legacy unprefixed per-slide keys
  "layout",
  "image",
  // Standard Slidev per-slide frontmatter keys
  "background",
  "backgroundSize",
  "class",
  "clicks",
  "clicksStart",
  "disabled",
  "dragPos",
  "hide",
  "hideInToc",
  "level",
  "mdc",
  "name",
  "preload",
  "routeAlias",
  "src",
  "title",
  "transition",
  "zoom",
]);

/**
 * Split markdown on `\n` while stripping a single trailing `\r` from each line.
 * Preserves 1-to-1 line numbering with `markdown.split("\n")` for both LF and CRLF files.
 */
export function splitLinesNoCR(markdown: string): string[] {
  return markdown.split("\n").map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
}

/**
 * Detect a CommonMark fenced code block opening line (```` ``` ```` or `~~~`, 3+ chars).
 * Follows CommonMark's rule that a backtick fence's info string cannot contain backticks,
 * so inline code spans like ```` ```inline``` ```` never open a fence.
 */
export function matchOpeningFence(line: string): CodeFenceState | null {
  const m = /^[ \t]*(`{3,}|~{3,})(.*)$/.exec(line);
  if (!m) return null;
  const marker = m[1];
  const info = m[2];
  const char = marker[0] as "`" | "~";
  if (char === "`" && info.includes("`")) return null;
  return { char, len: marker.length };
}

/**
 * Detect whether a line closes the currently open fenced code block:
 * same fence character, length >= opening fence length, and only optional whitespace after.
 */
export function isClosingFence(line: string, open: CodeFenceState): boolean {
  const trimmed = line.replace(/^[ \t]+/, "");
  if (!trimmed.startsWith(open.char)) return false;
  let count = 0;
  while (count < trimmed.length && trimmed[count] === open.char) {
    count++;
  }
  if (count < open.len) return false;
  return /^[ \t]*$/.test(trimmed.slice(count));
}

/**
 * Advance multi-line HTML comment (`<!-- ... -->`) state across a single line.
 * Skips inline backtick code spans when outside a comment so literal `` `<!--` ``
 * does not open a comment.
 */
export function advanceHtmlComment(line: string, startInside: boolean): boolean {
  let inComment = startInside;
  let i = 0;
  const len = line.length;

  while (i < len) {
    if (inComment) {
      const closeIdx = line.indexOf("-->", i);
      if (closeIdx === -1) return true;
      inComment = false;
      i = closeIdx + 3;
      continue;
    }

    if (line[i] === "`") {
      let tickEnd = i;
      while (tickEnd < len && line[tickEnd] === "`") tickEnd++;
      const ticks = line.slice(i, tickEnd);
      const matchClose = line.indexOf(ticks, tickEnd);
      if (matchClose !== -1) {
        i = matchClose + ticks.length;
        continue;
      }
      i = tickEnd;
      continue;
    }

    if (line.startsWith("<!--", i)) {
      inComment = true;
      i += 4;
      continue;
    }

    i++;
  }

  return inComment;
}

function isKnownSlideSettingKey(key: string): boolean {
  return key.startsWith("slides-ng-") || KNOWN_SLIDE_SETTING_KEYS.has(key);
}

function isStructuredOrSingleTokenValue(val: unknown): boolean {
  if (typeof val === "boolean") return true;
  if (typeof val === "number" && Number.isFinite(val)) return true;
  if (Array.isArray(val)) return true;
  if (val !== null && typeof val === "object") return true;
  if (typeof val === "string") {
    return val.length > 0 && !/\s/.test(val);
  }
  return false;
}

/**
 * Decide whether the lines between two mid-deck `---` separators represent
 * real per-slide YAML settings rather than normal slide text.
 */
export function evaluateSlideSettingsBlock(
  blockLines: string[]
): { isSettings: true; data: Record<string, unknown> } | { isSettings: false } {
  if (blockLines.length === 0) return { isSettings: false };
  if (!blockLines.some((l) => l.trim().length > 0)) return { isSettings: false };

  for (const line of blockLines) {
    // Column-0 `#` headings (or column-0 HTML comments) indicate Markdown content,
    // not a per-slide YAML settings block. Indented `#` inside YAML block scalars
    // and inline `#` comments after values are still allowed.
    if (/^#{1,6}(?:\s|$)/.test(line) || line.startsWith("<!--")) {
      return { isSettings: false };
    }
  }

  const raw = blockLines.join("\n");
  const doc = parseDocument(raw);
  if (doc.errors.length > 0) return { isSettings: false };
  if (!isMap(doc.contents)) return { isSettings: false };

  const json: unknown = doc.toJSON();
  if (json === null || typeof json !== "object" || Array.isArray(json)) {
    return { isSettings: false };
  }

  const record = json as Record<string, unknown>;
  const entries = Object.entries(record);
  if (entries.length === 0) return { isSettings: false };

  // Every top-level key must be a lowercase setting identifier.
  for (const [key] of entries) {
    if (!SETTING_KEY_RE.test(key)) {
      return { isSettings: false };
    }
  }

  // If at least one key is a known Slides NG / Slidev per-slide setting, accept the block.
  if (entries.some(([key]) => isKnownSlideSettingKey(key))) {
    return { isSettings: true, data: record };
  }

  // Unknown custom keys: accept only when every value looks like structured data
  // or a single token rather than prose ("when in doubt, show the text").
  for (const [, val] of entries) {
    if (!isStructuredOrSingleTokenValue(val)) {
      return { isSettings: false };
    }
  }

  return { isSettings: true, data: record };
}

/**
 * Locate the top-of-file YAML frontmatter block (if any).
 * Line 0 must be an exact `---` (optional trailing spaces/tabs), line 1 must be
 * non-blank (either a YAML line or the immediate closing `---` for empty frontmatter),
 * and a closing exact `---` line must exist.
 */
export function findTopFrontmatterEnd(lines: string[]): number {
  if (lines.length < 2) return -1;
  if (!EXACT_TRIPLE_DASH_RE.test(lines[0])) return -1;
  if (lines[1].trim() === "") return -1;
  for (let i = 1; i < lines.length; i++) {
    if (EXACT_TRIPLE_DASH_RE.test(lines[i])) {
      return i;
    }
  }
  return -1;
}

/**
 * Cheap regex peek into top-of-file frontmatter for a single key.
 * Handles CRLF and trailing spaces on the opening/closing `---` lines.
 */
export function peekTopFrontmatterRaw(
  markdown: string,
  key: string
): string | undefined {
  const lines = splitLinesNoCR(markdown);
  const closeIdx = findTopFrontmatterEnd(lines);
  if (closeIdx === -1) return undefined;
  const fm = lines.slice(1, closeIdx).join("\n");
  const re = new RegExp(
    `^${key.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&")}\\s*:\\s*(.*)$`,
    "m"
  );
  const m = re.exec(fm);
  if (!m) return undefined;
  return m[1].trim().toLowerCase().replace(/^["']|["']$/g, "");
}

export function peekTopFrontmatterFlag(
  markdown: string,
  key: string
): boolean | undefined {
  const raw = peekTopFrontmatterRaw(markdown, key);
  if (raw === undefined) return undefined;
  if (raw === "true" || raw === "yes" || raw === "1") return true;
  if (raw === "false" || raw === "no" || raw === "0") return false;
  return undefined;
}

function parseTopFrontmatter(blockLines: string[]): {
  data: Record<string, unknown>;
  errors: { row: number; message: string }[];
} {
  const raw = blockLines.join("\n");
  if (raw.trim().length === 0) {
    return { data: {}, errors: [] };
  }
  const doc = parseDocument(raw);
  const json: unknown = doc.toJSON();
  const data =
    json !== null && typeof json === "object" && !Array.isArray(json)
      ? (json as Record<string, unknown>)
      : {};
  const errors = doc.errors.map((err) => ({
    row: err.linePos?.[0]?.line ?? 1,
    message: err.message,
  }));
  return { data, errors };
}

/**
 * Split a horizontal slide's line range into vertical sub-slide line ranges
 * on column-0 `--` lines outside fenced code blocks and HTML comments.
 * Drops empty parts when at least one non-empty part exists (matching reveal.js rendering).
 */
export function findVerticalSubSlides(
  lines: string[],
  range: LineRange
): VerticalSlideSpan[] {
  const rawParts: LineRange[] = [];
  let partStart = range.startLine;
  let fence: CodeFenceState | null = null;
  let inHtmlComment = false;

  for (let i = range.startLine; i < range.endLine; i++) {
    const line = lines[i];

    if (fence !== null) {
      if (isClosingFence(line, fence)) {
        fence = null;
      }
      continue;
    }

    if (inHtmlComment) {
      inHtmlComment = advanceHtmlComment(line, true);
      continue;
    }

    const openedFence = matchOpeningFence(line);
    if (openedFence !== null) {
      fence = openedFence;
      continue;
    }

    if (VERTICAL_SEP_RE.test(line)) {
      rawParts.push({ startLine: partStart, endLine: i });
      partStart = i + 1;
      continue;
    }

    inHtmlComment = advanceHtmlComment(line, false);
  }
  rawParts.push({ startLine: partStart, endLine: range.endLine });

  const nonEmpty = rawParts.filter((part) => {
    for (let k = part.startLine; k < part.endLine; k++) {
      if (lines[k].trim().length > 0) return true;
    }
    return false;
  });

  const kept = nonEmpty.length > 0 ? nonEmpty : [rawParts[0]];
  return kept.map((p, vIndex) => ({
    startLine: p.startLine,
    endLine: p.endLine,
    vIndex,
  }));
}

/**
 * Split a slide's body markdown string into vertical sub-slide markdown strings
 * using the exact same fence, HTML-comment, and empty-part rules as `findVerticalSubSlides`.
 */
export function splitVerticalSlidesContent(content: string): string[] {
  const lines = splitLinesNoCR(content);
  const spans = findVerticalSubSlides(lines, {
    startLine: 0,
    endLine: lines.length,
  });
  return spans.map((s) => lines.slice(s.startLine, s.endLine).join("\n"));
}

/**
 * Resolve effective `autoH1Breaks`: deck frontmatter `slides-ng-auto-h1-breaks`
 * takes precedence over the global option.
 */
export function resolveAutoH1Breaks(
  markdown: string,
  options: ScanDeckOptions = {}
): boolean {
  const fmOverride = peekTopFrontmatterFlag(markdown, "slides-ng-auto-h1-breaks");
  return fmOverride !== undefined ? fmOverride : !!options.autoH1Breaks;
}

/**
 * Single line-aware boundary scanner used by `parseDeck`, `findSlideRanges`,
 * `slideIndexFromCursor`, and `sourceLineForSlide`.
 */
export function scanDeckSlides(
  markdown: string,
  options: ScanDeckOptions = {}
): DeckSlideBoundary[] {
  const lines = splitLinesNoCR(markdown);
  const hasTrailingNewline = markdown.endsWith("\n");
  const autoH1 = resolveAutoH1Breaks(markdown, options);

  const slides: DeckSlideBoundary[] = [];

  let currentRawStart = 0;
  let currentContentStart = 0;
  let currentFrontmatter: Record<string, unknown> = {};
  let currentHasFrontmatter = false;
  let currentFmRange: LineRange | undefined;
  let currentFmErrors: { row: number; message: string }[] = [];
  let startLoopAt = 0;

  // Top-of-file deck frontmatter (line 0) accepts any valid YAML keys.
  const topFmClose = findTopFrontmatterEnd(lines);
  if (topFmClose !== -1) {
    const parsedTop = parseTopFrontmatter(lines.slice(1, topFmClose));
    currentRawStart = 0;
    currentContentStart = topFmClose + 1;
    currentFrontmatter = parsedTop.data;
    currentHasFrontmatter = true;
    currentFmRange = { startLine: 0, endLine: topFmClose + 1 };
    currentFmErrors = parsedTop.errors;
    startLoopAt = topFmClose + 1;
  }

  let hasBodyContent = false;
  let fence: CodeFenceState | null = null;
  let inHtmlComment = false;

  const pushCurrentSlide = (endLine: number): void => {
    const verticals = findVerticalSubSlides(lines, {
      startLine: currentContentStart,
      endLine,
    });
    slides.push({
      index: slides.length,
      rawStartLine: currentRawStart,
      contentStartLine: currentContentStart,
      endLine,
      frontmatter: currentFrontmatter,
      hasFrontmatter: currentHasFrontmatter,
      frontmatterRange: currentFmRange,
      frontmatterErrors: currentFmErrors,
      verticals,
    });
  };

  for (let i = startLoopAt; i < lines.length; i++) {
    const line = lines[i];

    if (fence !== null) {
      if (isClosingFence(line, fence)) {
        fence = null;
      }
      if (line.trim().length > 0) hasBodyContent = true;
      continue;
    }

    if (inHtmlComment) {
      inHtmlComment = advanceHtmlComment(line, true);
      if (line.trim().length > 0) hasBodyContent = true;
      continue;
    }

    const openedFence = matchOpeningFence(line);
    if (openedFence !== null) {
      fence = openedFence;
      hasBodyContent = true;
      continue;
    }

    if (HORIZONTAL_SEP_RE.test(line)) {
      // Bare `---` at line 0 without a top-frontmatter block stays in slide 0.
      if (i === 0 && !currentHasFrontmatter && slides.length === 0) {
        hasBodyContent = true;
        continue;
      }

      pushCurrentSlide(i);

      const isExactThree = EXACT_TRIPLE_DASH_RE.test(line);
      const nextLine = lines[i + 1];
      let matchedSettings: { closeIdx: number; data: Record<string, unknown> } | null = null;

      if (isExactThree && nextLine !== undefined && nextLine.trim() !== "") {
        let closeIdx = -1;
        for (let j = i + 1; j < lines.length; j++) {
          if (EXACT_TRIPLE_DASH_RE.test(lines[j])) {
            closeIdx = j;
            break;
          }
        }
        if (closeIdx > i + 1) {
          const evalResult = evaluateSlideSettingsBlock(lines.slice(i + 1, closeIdx));
          if (evalResult.isSettings) {
            matchedSettings = { closeIdx, data: evalResult.data };
          }
        }
      }

      if (matchedSettings) {
        currentRawStart = i;
        currentContentStart = matchedSettings.closeIdx + 1;
        currentFrontmatter = matchedSettings.data;
        currentHasFrontmatter = true;
        currentFmRange = { startLine: i, endLine: matchedSettings.closeIdx + 1 };
        currentFmErrors = [];
        hasBodyContent = false;
        i = matchedSettings.closeIdx;
      } else {
        currentRawStart = i + 1;
        currentContentStart = i + 1;
        currentFrontmatter = {};
        currentHasFrontmatter = false;
        currentFmRange = undefined;
        currentFmErrors = [];
        hasBodyContent = false;
      }
      continue;
    }

    if (autoH1 && /^#\s/.test(line) && hasBodyContent) {
      pushCurrentSlide(i);
      currentRawStart = i;
      currentContentStart = i;
      currentFrontmatter = {};
      currentHasFrontmatter = false;
      currentFmRange = undefined;
      currentFmErrors = [];
      hasBodyContent = true;
      inHtmlComment = advanceHtmlComment(line, false);
      continue;
    }

    inHtmlComment = advanceHtmlComment(line, false);
    if (line.trim().length > 0) {
      hasBodyContent = true;
    }
  }

  const trailingOnlyEofNewline =
    hasTrailingNewline &&
    currentContentStart === lines.length - 1 &&
    lines[currentContentStart] === "";
  const hasRemainingLines =
    currentContentStart < lines.length && !trailingOnlyEofNewline;

  if (slides.length === 0 || currentHasFrontmatter || hasRemainingLines) {
    pushCurrentSlide(lines.length);
  }

  return slides;
}
