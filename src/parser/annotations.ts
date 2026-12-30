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

/*
 * v0.11.47: accept BOTH `<!-- slide attr="..." -->` (canonical, space)
 * AND `<!-- slide: attr="..." -->` (Slides-Extended-style, colon).
 * Many existing decks use the colon form because it reads more like a
 * label. The optional `:?` after the kind keyword + greedy whitespace
 * means we still require at least one space before the attributes,
 * but we tolerate the leading colon.
 */
const SLIDE_ANNOTATION_RE = /<!--\s*slide:?\s+([^-][\s\S]*?)\s*-->/g;
const ELEMENT_ANNOTATION_TEST_RE = /<!--\s*element:?\s+([^-][\s\S]*?)\s*-->/;
const ELEMENT_ANNOTATION_EXACT_RE = /^<!--\s*element:?\s+([^-][\s\S]*?)\s*-->$/;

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
 * Strip all `<!-- slide ... -->` markers from a slide's raw markdown
 * content. Returns the cleaned markdown and the merged attribute map
 * (multiple slide annotations on the same slide are merged left-to-right;
 * later wins for the same key).
 */
export function extractSlideAttrs(content: string): {
  content: string;
  attrs: AttrMap;
} {
  const attrs: AttrMap = {};
  const stripped = content.replace(SLIDE_ANNOTATION_RE, (_match, body: string) => {
    Object.assign(attrs, parseAttrString(body));
    return "";
  });
  // Collapse any blank-line runs left by stripping markers.
  const cleaned = stripped.replace(/\n{3,}/g, "\n\n").trim();
  return { content: cleaned, attrs };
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
      const comment = html.slice(i, commentEnd);
      const annMatch = ELEMENT_ANNOTATION_EXACT_RE.exec(comment);

      if (annMatch) {
        const attrs = parseAttrString(annMatch[1]);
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
