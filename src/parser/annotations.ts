/**
 * Slides Extended / Slidev-flavoured HTML-comment annotations.
 *
 * Two annotation classes are supported:
 *
 *   Slide annotation:   `<!-- slide attr1="x" attr2 -->`
 *                       Attributes apply to the slide's `<section>` tag
 *                       (e.g. `data-auto-animate`, `class`, `style`).
 *
 *   Element annotation: `<!-- element attr1="x" -->`
 *                       Attributes apply to the immediately-preceding
 *                       rendered element. Used for adding `class`,
 *                       `style`, or `data-*` to a specific paragraph,
 *                       list item, image, etc.
 *
 * Both share the same attribute-parsing grammar (HTML-attribute-ish):
 *
 *   key="quoted value"      → { key: "quoted value" }
 *   key='quoted value'      → { key: "quoted value" }
 *   key=barevalue           → { key: "barevalue" }
 *   key                     → { key: "" }            (bool/data attribute)
 *
 * Slide annotations are extracted from raw markdown content (pre-marked)
 * because we want them gone before markdown→HTML conversion. Element
 * annotations stay as markers in the markdown; a post-process pass
 * (`applyElementAnnotations`) finds them in the rendered HTML and
 * mutates the previous sibling.
 */

export type AttrMap = Record<string, string>;

export type AnnotationKind = "slide" | "element";

export interface ParsedAnnotationComment {
  kind: AnnotationKind;
  /** Trimmed attribute text after `slide` / `element` (and optional `:`). */
  rawAttrs: string;
  attrs: AttrMap;
}

/*
 * v0.11.47: accept BOTH `<!-- slide attr="..." -->` (canonical, space)
 * AND `<!-- slide: attr="..." -->` (Slides-Extended-style, colon).
 * Many existing decks use the colon form because it reads more like a
 * label. The optional `:?` after the kind keyword + whitespace means we
 * require at least one space before the attributes, and strict attribute
 * validation ensures ordinary speaker notes that happen to start with
 * lowercase `slide` or `element` are never mistaken for annotations.
 */
const ANNOTATION_HEAD_RE = /^\s*(slide|element):?\s+([\s\S]*?)\s*$/;
const ELEMENT_ANNOTATION_TEST_RE = /<!--\s*element:?\s+([^-][\s\S]*?)\s*-->/;
const ATTR_NAME_RE = /^[a-zA-Z_][a-zA-Z0-9_.-]*(?::[a-zA-Z0-9_.-]+)?$/;
const DATA_ATTR_RE = /^data-[a-zA-Z0-9][a-zA-Z0-9_-]*$/;
const FENCE_OPEN_RE = /^[ ]{0,3}(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE_RE = /^[ ]{0,3}(`{3,}|~{3,})[ \t]*\r?$/;

/** Bare boolean attributes valid on `<section>` (`<!-- slide ... -->`). */
const SLIDE_BOOLEAN_ATTRS = new Set(["hidden", "inert"]);

/** Standard HTML boolean attributes valid on element annotations. */
const ELEMENT_BOOLEAN_ATTRS = new Set([
  "allowfullscreen",
  "async",
  "autofocus",
  "autoplay",
  "checked",
  "controls",
  "defer",
  "disabled",
  "hidden",
  "inert",
  "ismap",
  "loop",
  "multiple",
  "muted",
  "nomodule",
  "novalidate",
  "open",
  "playsinline",
  "readonly",
  "required",
  "reversed",
  "selected",
]);

/**
 * Strictly parse an HTML attribute list (such as the body of a
 * `<!-- slide ... -->` or `<!-- element ... -->` comment).
 *
 * Returns `null` if the string is empty or contains any token that is
 * not a valid `key="val"` / `key='val'` / `key=bare` assignment, a
 * bare `data-*` attribute, or a recognised boolean HTML attribute for
 * `kind`. This prevents prose speaker notes like
 * `slide into the demo slowly` from being treated as annotations.
 */
function parseStrictAttrList(
  body: string,
  kind: AnnotationKind
): AttrMap | null {
  const len = body.length;
  if (len === 0) return null;

  const booleanSet =
    kind === "slide" ? SLIDE_BOOLEAN_ATTRS : ELEMENT_BOOLEAN_ATTRS;
  const attrs: AttrMap = {};
  let count = 0;
  let pos = 0;

  while (pos < len) {
    while (pos < len && isHtmlSpace(body.charCodeAt(pos))) pos++;
    if (pos >= len) break;

    const nameStart = pos;
    while (
      pos < len &&
      !isHtmlSpace(body.charCodeAt(pos)) &&
      body.charCodeAt(pos) !== 61 /* = */
    ) {
      pos++;
    }
    const name = body.slice(nameStart, pos);
    if (!ATTR_NAME_RE.test(name)) return null;

    const afterName = pos;
    while (pos < len && isHtmlSpace(body.charCodeAt(pos))) pos++;

    if (pos < len && body.charCodeAt(pos) === 61 /* = */) {
      pos++;
      while (pos < len && isHtmlSpace(body.charCodeAt(pos))) pos++;
      if (pos >= len) return null;

      const q = body.charCodeAt(pos);
      if (q === 34 /* " */ || q === 39 /* ' */) {
        const close = body.indexOf(q === 34 ? '"' : "'", pos + 1);
        if (close === -1) return null;
        const val = body.slice(pos + 1, close);
        pos = close + 1;
        // Closing quote must end the string or be followed by whitespace.
        if (pos < len && !isHtmlSpace(body.charCodeAt(pos))) return null;
        attrs[name] = val;
        count++;
      } else {
        const valStart = pos;
        while (pos < len && !isHtmlSpace(body.charCodeAt(pos))) {
          pos++;
        }
        const val = body.slice(valStart, pos);
        if (val.length === 0 || /["'=<>`]/.test(val)) return null;
        attrs[name] = val;
        count++;
      }
    } else {
      pos = afterName;
      const lower = name.toLowerCase();
      if (!DATA_ATTR_RE.test(name) && !booleanSet.has(lower)) {
        return null;
      }
      attrs[name] = "";
      count++;
    }
  }

  return count > 0 ? attrs : null;
}

/**
 * Parse the inner text of an HTML comment (without `<!--` and `-->`) as a
 * Slides NG `slide` or `element` annotation.
 *
 * Returns `{ kind, rawAttrs, attrs }` only when the comment begins with
 * lowercase `slide` or `element` (with optional `:`), followed by
 * whitespace, and the entire remainder parses strictly as HTML
 * attributes. Ordinary speaker notes (e.g. `"slide into the demo slowly"`)
 * return `null`.
 */
export function parseAnnotationComment(
  inner: string
): ParsedAnnotationComment | null {
  const m = ANNOTATION_HEAD_RE.exec(inner);
  if (!m) return null;
  const kind = m[1] as AnnotationKind;
  const rawAttrs = m[2];
  const attrs = parseStrictAttrList(rawAttrs, kind);
  if (!attrs) return null;
  return { kind, rawAttrs, attrs };
}

/**
 * Predicate version of {@link parseAnnotationComment} — returns `true`
 * iff the comment inner text (without `<!--` and `-->`) is a valid
 * `slide` or `element` annotation rather than a speaker note.
 */
export function isAnnotationComment(inner: string): boolean {
  return parseAnnotationComment(inner) !== null;
}

const VOID_TAGS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

const RAW_TEXT_TAGS = new Set(["script", "style"]);

function isHtmlSpace(code: number): boolean {
  return (
    code === 32 || // space
    code === 9 || // \t
    code === 10 || // \n
    code === 13 || // \r
    code === 12 // \f
  );
}

function isAsciiAlpha(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isTagNameChar(code: number): boolean {
  return (
    isAsciiAlpha(code) ||
    (code >= 48 && code <= 57) || // 0-9
    code === 95 || // _
    code === 45 // -
  );
}

interface ParsedOpenTag {
  unclosed: false;
  tagName: string;
  lowerName: string;
  attrStart: number;
  attrEnd: number;
  end: number;
  selfClosing: boolean;
}

type OpenTagParseResult = ParsedOpenTag | { unclosed: true } | null;

/**
 * Parse an HTML opening, void, or self-closing tag starting at `start`
 * (where `html[start] === "<"`). Handles `>` inside quoted attribute
 * values so tags like `<div data-expr="a > b">` are scanned accurately.
 */
function parseOpenTagAt(html: string, start: number): OpenTagParseResult {
  const len = html.length;
  if (start + 1 >= len || !isAsciiAlpha(html.charCodeAt(start + 1))) {
    return null;
  }

  let nameEnd = start + 2;
  while (nameEnd < len && isTagNameChar(html.charCodeAt(nameEnd))) {
    nameEnd++;
  }

  if (nameEnd >= len) {
    return { unclosed: true };
  }

  const afterName = html.charCodeAt(nameEnd);
  if (
    !isHtmlSpace(afterName) &&
    afterName !== 62 /* > */ &&
    afterName !== 47 /* / */
  ) {
    return null;
  }

  const tagName = html.slice(start + 1, nameEnd);
  let j = nameEnd;

  while (j < len) {
    while (j < len && isHtmlSpace(html.charCodeAt(j))) j++;
    if (j >= len) return { unclosed: true };

    const ch = html.charCodeAt(j);
    if (ch === 62 /* > */) {
      return {
        unclosed: false,
        tagName,
        lowerName: tagName.toLowerCase(),
        attrStart: nameEnd,
        attrEnd: j,
        end: j + 1,
        selfClosing: false,
      };
    }

    if (ch === 47 /* / */) {
      if (j + 1 < len && html.charCodeAt(j + 1) === 62 /* > */) {
        return {
          unclosed: false,
          tagName,
          lowerName: tagName.toLowerCase(),
          attrStart: nameEnd,
          attrEnd: j,
          end: j + 2,
          selfClosing: true,
        };
      }
      j++;
      continue;
    }

    const attrNameStart = j;
    while (j < len) {
      const c = html.charCodeAt(j);
      if (
        isHtmlSpace(c) ||
        c === 61 /* = */ ||
        c === 62 /* > */ ||
        c === 47 /* / */ ||
        c === 34 /* " */ ||
        c === 39 /* ' */
      ) {
        break;
      }
      j++;
    }

    if (j === attrNameStart) {
      j++;
      continue;
    }

    while (j < len && isHtmlSpace(html.charCodeAt(j))) j++;
    if (j < len && html.charCodeAt(j) === 61 /* = */) {
      j++;
      while (j < len && isHtmlSpace(html.charCodeAt(j))) j++;
      if (j >= len) return { unclosed: true };

      const q = html.charCodeAt(j);
      if (q === 34 /* " */ || q === 39 /* ' */) {
        const closeQuote = html.indexOf(q === 34 ? '"' : "'", j + 1);
        if (closeQuote === -1) return { unclosed: true };
        j = closeQuote + 1;
      } else {
        while (
          j < len &&
          !isHtmlSpace(html.charCodeAt(j)) &&
          html.charCodeAt(j) !== 62 /* > */
        ) {
          j++;
        }
      }
    }
  }

  return { unclosed: true };
}

function parseCloseTagAt(
  html: string,
  start: number
): { lowerName: string; end: number } | null {
  const len = html.length;
  if (
    start + 2 >= len ||
    html.charCodeAt(start + 1) !== 47 /* / */ ||
    !isAsciiAlpha(html.charCodeAt(start + 2))
  ) {
    return null;
  }

  let nameEnd = start + 3;
  while (nameEnd < len && isTagNameChar(html.charCodeAt(nameEnd))) {
    nameEnd++;
  }

  let j = nameEnd;
  while (j < len && isHtmlSpace(html.charCodeAt(j))) j++;
  if (j >= len || html.charCodeAt(j) !== 62 /* > */) {
    return null;
  }

  return {
    lowerName: html.slice(start + 2, nameEnd).toLowerCase(),
    end: j + 1,
  };
}

function hasNonWhitespace(text: string, start: number, end: number): boolean {
  for (let i = start; i < end; i++) {
    if (!isHtmlSpace(text.charCodeAt(i))) return true;
  }
  return false;
}

/**
 * Parse an attribute string like `class="foo bar" style="color:red" data-auto-animate`
 * into a key/value map. Quoted values preserve internal whitespace; bare keys
 * become empty-string values.
 */
export function parseAttrString(input: string): AttrMap {
  const out: AttrMap = {};
  // Token regex: a key, optionally followed by =value where value is
  // "..."`...`, '...', or a bare \S+ run.
  const tokenRe = /([a-zA-Z_:][\w:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|(\S+)))?/g;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(input)) !== null) {
    const key = m[1];
    const value = m[2] ?? m[3] ?? m[4] ?? "";
    out[key] = value;
  }
  return out;
}

/**
 * Find the exclusive end index of an inline backtick code span opening
 * at `start` (with `tickLen` backticks), per CommonMark §6.1. Stops at
 * a blank line (paragraph break) and returns `-1` if no matching
 * closing backtick run of exact length `tickLen` exists.
 */
function findInlineCodeSpanEnd(
  text: string,
  start: number,
  tickLen: number
): number {
  const len = text.length;
  let i = start + tickLen;
  while (i < len) {
    const ch = text.charCodeAt(i);
    if (ch === 10 /* \n */) {
      // Blank line ends the paragraph, so an inline code span cannot cross it.
      let k = i + 1;
      while (k < len && (text.charCodeAt(k) === 32 || text.charCodeAt(k) === 9)) {
        k++;
      }
      if (k < len && text.charCodeAt(k) === 13 /* \r */) k++;
      if (k < len && text.charCodeAt(k) === 10 /* \n */) {
        return -1;
      }
      i++;
      continue;
    }
    if (ch === 96 /* ` */) {
      let runEnd = i + 1;
      while (runEnd < len && text.charCodeAt(runEnd) === 96) runEnd++;
      if (runEnd - i === tickLen) {
        return runEnd;
      }
      i = runEnd;
      continue;
    }
    i++;
  }
  return -1;
}

/**
 * Strip valid `<!-- slide ... -->` annotations from a non-fenced
 * markdown segment while leaving inline code spans and non-annotation
 * HTML comments untouched.
 */
function stripSlideAnnotationsFromProse(
  segment: string,
  attrs: AttrMap
): string {
  const len = segment.length;
  const out: string[] = [];
  let i = 0;

  while (i < len) {
    const ch = segment.charCodeAt(i);

    // Escaped backtick (`\``) outside code spans is literal text.
    if (ch === 92 /* \ */ && i + 1 < len && segment.charCodeAt(i + 1) === 96) {
      out.push(segment.slice(i, i + 2));
      i += 2;
      continue;
    }

    // Inline code span (any run of backticks with a matching closing run).
    if (ch === 96 /* ` */) {
      let runEnd = i + 1;
      while (runEnd < len && segment.charCodeAt(runEnd) === 96) runEnd++;
      const tickLen = runEnd - i;
      const spanEnd = findInlineCodeSpanEnd(segment, i, tickLen);
      if (spanEnd !== -1) {
        out.push(segment.slice(i, spanEnd));
        i = spanEnd;
      } else {
        out.push(segment.slice(i, runEnd));
        i = runEnd;
      }
      continue;
    }

    // HTML comment — strip only if it strictly parses as a slide annotation.
    if (ch === 60 /* < */ && segment.startsWith("<!--", i)) {
      const closeIdx = segment.indexOf("-->", i + 4);
      if (closeIdx !== -1) {
        const inner = segment.slice(i + 4, closeIdx);
        const parsed = parseAnnotationComment(inner);
        if (parsed && parsed.kind === "slide") {
          Object.assign(attrs, parsed.attrs);
          i = closeIdx + 3;
          continue;
        }
        out.push(segment.slice(i, closeIdx + 3));
        i = closeIdx + 3;
        continue;
      }
    }

    out.push(segment[i]);
    i++;
  }

  return out.join("").replace(/\n{3,}/g, "\n\n");
}

/**
 * Strip all `<!-- slide ... -->` markers from a slide's raw markdown
 * content. Returns the cleaned markdown and the merged attribute map
 * (multiple slide annotations on the same slide are merged left-to-right;
 * later wins for the same key).
 *
 * Fenced code blocks (backticks and tildes, respecting fence length) and
 * inline backtick code spans are left completely untouched. Comments
 * whose body is not a valid attribute list (such as prose speaker notes
 * starting with lowercase `slide`) are also left untouched.
 */
export function extractSlideAttrs(content: string): {
  content: string;
  attrs: AttrMap;
} {
  const attrs: AttrMap = {};
  const chunks: Array<{ fenced: boolean; text: string }> = [];
  let proseBuf: string[] = [];
  let fenceBuf: string[] = [];
  let fenceChar: "`" | "~" | null = null;
  let fenceLen = 0;

  const flushProse = (): void => {
    if (proseBuf.length > 0) {
      chunks.push({ fenced: false, text: proseBuf.join("\n") });
      proseBuf = [];
    }
  };
  const flushFence = (): void => {
    if (fenceBuf.length > 0) {
      chunks.push({ fenced: true, text: fenceBuf.join("\n") });
      fenceBuf = [];
    }
  };

  for (const line of content.split("\n")) {
    if (fenceChar !== null) {
      fenceBuf.push(line);
      const closeMatch = FENCE_CLOSE_RE.exec(line);
      if (
        closeMatch &&
        closeMatch[1][0] === fenceChar &&
        closeMatch[1].length >= fenceLen
      ) {
        fenceChar = null;
        fenceLen = 0;
        flushFence();
      }
      continue;
    }

    const openMatch = FENCE_OPEN_RE.exec(line);
    if (openMatch) {
      const ch = openMatch[1][0] as "`" | "~";
      const info = openMatch[2];
      if (ch === "~" || !info.includes("`")) {
        flushProse();
        fenceChar = ch;
        fenceLen = openMatch[1].length;
        fenceBuf.push(line);
        continue;
      }
    }

    proseBuf.push(line);
  }

  flushProse();
  flushFence();

  const rebuilt = chunks
    .map((chunk) =>
      chunk.fenced ? chunk.text : stripSlideAnnotationsFromProse(chunk.text, attrs)
    )
    .join("\n")
    .trim();

  return { content: rebuilt, attrs };
}

interface OpenTagRecord {
  lowerName: string;
  start: number;
  end: number;
  pendingAttrs: AttrMap[];
}

/**
 * Find `<!-- element ATTRS -->` (or `<!-- element: ATTRS -->`) markers
 * in already-rendered HTML and fold their attributes into the opening
 * tag of the element that ends immediately before the marker.
 *
 * Uses a single linear-time HTML scan that tracks open tags on a stack,
 * skips comments and raw text elements (`<script>`/`<style>`), respects
 * quoted attribute values containing `>`, and handles void/self-closing
 * tags. Unmatched annotations are dropped cleanly so no marker text ever
 * reaches the rendered slide.
 */
export function applyElementAnnotations(html: string): string {
  if (!html.includes("<!--") || !ELEMENT_ANNOTATION_TEST_RE.test(html)) {
    return html;
  }

  const len = html.length;
  const openStack: OpenTagRecord[] = [];
  const openCounts = new Map<string, number>();
  const annotatedTags: OpenTagRecord[] = [];
  const deletions: Array<{ start: number; end: number }> = [];

  let lastTarget: OpenTagRecord | null = null;
  let lastTargetEnd = 0;
  let i = 0;

  while (i < len) {
    const lt = html.indexOf("<", i);
    if (lt === -1) break;

    if (lastTarget !== null && hasNonWhitespace(html, i, lt)) {
      lastTarget = null;
    }

    i = lt;

    // 1. HTML comment (including element annotations)
    if (html.startsWith("<!--", i)) {
      const closeIdx = html.indexOf("-->", i + 4);
      if (closeIdx === -1) break;
      const commentEnd = closeIdx + 3;
      const inner = html.slice(i + 4, closeIdx);
      const parsed = parseAnnotationComment(inner);

      if (parsed && parsed.kind === "element") {
        const attrs = parsed.attrs;
        if (lastTarget !== null) {
          if (Object.keys(attrs).length > 0) {
            if (lastTarget.pendingAttrs.length === 0) {
              annotatedTags.push(lastTarget);
            }
            lastTarget.pendingAttrs.push(attrs);
          }
          deletions.push({ start: lastTargetEnd, end: commentEnd });
          lastTargetEnd = commentEnd;
        } else {
          // No preceding element matches — drop the marker cleanly.
          deletions.push({ start: i, end: commentEnd });
        }
      } else {
        // Non-annotation HTML comment breaks adjacency without touching openStack.
        lastTarget = null;
      }

      i = commentEnd;
      continue;
    }

    // 2. CDATA section
    if (html.startsWith("<![CDATA[", i)) {
      const closeIdx = html.indexOf("]]>", i + 9);
      lastTarget = null;
      if (closeIdx === -1) break;
      i = closeIdx + 3;
      continue;
    }

    // 3. DOCTYPE, declarations, processing instructions
    if (
      i + 1 < len &&
      (html.charCodeAt(i + 1) === 33 /* ! */ ||
        html.charCodeAt(i + 1) === 63 /* ? */)
    ) {
      const gt = html.indexOf(">", i + 2);
      lastTarget = null;
      if (gt === -1) break;
      i = gt + 1;
      continue;
    }

    // 4. Closing tag
    if (i + 1 < len && html.charCodeAt(i + 1) === 47 /* / */) {
      const closeTag = parseCloseTagAt(html, i);
      if (closeTag) {
        const count = openCounts.get(closeTag.lowerName) ?? 0;
        if (count > 0) {
          let matched: OpenTagRecord | null = null;
          while (openStack.length > 0) {
            const top = openStack.pop()!;
            openCounts.set(
              top.lowerName,
              (openCounts.get(top.lowerName) ?? 1) - 1
            );
            if (top.lowerName === closeTag.lowerName) {
              matched = top;
              break;
            }
          }
          lastTarget = matched;
          lastTargetEnd = closeTag.end;
        } else {
          lastTarget = null;
        }
        i = closeTag.end;
        continue;
      }
      lastTarget = null;
      i++;
      continue;
    }

    // 5. Opening, void, or self-closing tag
    const openTag = parseOpenTagAt(html, i);
    if (openTag === null) {
      lastTarget = null;
      i++;
      continue;
    }
    if (openTag.unclosed) {
      break;
    }

    const record: OpenTagRecord = {
      lowerName: openTag.lowerName,
      start: i,
      end: openTag.end,
      pendingAttrs: [],
    };

    if (openTag.selfClosing || VOID_TAGS.has(openTag.lowerName)) {
      lastTarget = record;
      lastTargetEnd = openTag.end;
      i = openTag.end;
      continue;
    }

    openStack.push(record);
    openCounts.set(
      openTag.lowerName,
      (openCounts.get(openTag.lowerName) ?? 0) + 1
    );
    lastTarget = null;

    if (RAW_TEXT_TAGS.has(openTag.lowerName)) {
      const closeRe = new RegExp(`</${openTag.lowerName}\\s*>`, "gi");
      closeRe.lastIndex = openTag.end;
      const closeMatch = closeRe.exec(html);
      i = closeMatch ? closeMatch.index : len;
      continue;
    }

    i = openTag.end;
  }

  if (annotatedTags.length === 0 && deletions.length === 0) {
    return html;
  }

  const edits: Array<{ start: number; end: number; text: string }> = [];
  for (const tag of annotatedTags) {
    let updated = html.slice(tag.start, tag.end);
    for (const attrs of tag.pendingAttrs) {
      updated = mergeOpenTag(updated, attrs);
    }
    edits.push({ start: tag.start, end: tag.end, text: updated });
  }
  for (const del of deletions) {
    edits.push({ start: del.start, end: del.end, text: "" });
  }

  edits.sort((a, b) => a.start - b.start);

  const chunks: string[] = [];
  let cursor = 0;
  for (const edit of edits) {
    if (edit.start > cursor) {
      chunks.push(html.slice(cursor, edit.start));
    }
    if (edit.text) {
      chunks.push(edit.text);
    }
    cursor = edit.end;
  }
  if (cursor < len) {
    chunks.push(html.slice(cursor));
  }
  return chunks.join("");
}

/**
 * Merge attributes into an HTML opening tag. `class` and `style` values
 * are concatenated; everything else is overwritten by the new value.
 */
export function mergeOpenTag(openTag: string, newAttrs: AttrMap): string {
  // Parse the existing attrs out of openTag, respecting `>` inside quotes.
  const parsed = parseOpenTagAt(openTag, 0);
  if (!parsed || parsed.unclosed || parsed.end !== openTag.length) {
    return openTag;
  }
  const tagName = parsed.tagName;
  const existing = parseAttrString(
    openTag.slice(parsed.attrStart, parsed.attrEnd)
  );

  const merged: AttrMap = { ...existing };
  for (const [k, v] of Object.entries(newAttrs)) {
    if ((k === "class" || k === "style") && existing[k]) {
      // Concatenate; for class, space-separated; for style, ensure
      // semicolon between rules.
      if (k === "class") {
        merged[k] = `${existing[k]} ${v}`.trim();
      } else {
        const left = existing[k].trim().replace(/;\s*$/, "");
        merged[k] = `${left}; ${v}`;
      }
    } else {
      merged[k] = v;
    }
  }

  // Render back, preserving attribute order: existing first, then any
  // new keys that weren't in existing.
  const order = [
    ...Object.keys(existing),
    ...Object.keys(newAttrs).filter((k) => !(k in existing)),
  ];
  const parts: string[] = [tagName];
  for (const k of order) {
    if (!(k in merged)) continue;
    const v = merged[k];
    parts.push(v === "" ? k : `${k}="${escapeAttrVal(v)}"`);
  }
  return `<${parts.join(" ")}${parsed.selfClosing ? " />" : ">"}`;
}

function escapeAttrVal(v: string): string {
  return v.replace(/"/g, "&quot;");
}

/**
 * Render an attribute map as an HTML-attribute string (no surrounding
 * angle brackets, no leading space). Used by the section-tag emitter.
 */
export function renderAttrs(attrs: AttrMap): string {
  return Object.entries(attrs)
    .map(([k, v]) => (v === "" ? k : `${k}="${escapeAttrVal(v)}"`))
    .join(" ");
}
