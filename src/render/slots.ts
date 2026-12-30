/**
 * Slidev-style slot splitter.
 *
 * Slide content can be partitioned into named slots using `::name::`
 * markers on their own line. Each layout template receives a slot map
 * and decides where each piece of content goes (left column, right
 * column, header, etc.). Content before the first marker is the
 * `default` slot.
 *
 *   # A two-column slide
 *
 *   This intro goes in the default slot.
 *
 *   ::left::
 *
 *   Left column markdown.
 *
 *   ::right::
 *
 *   Right column markdown.
 *
 * Slot names match `/^::([a-zA-Z][\w-]*)::\s*$/` — letters, digits,
 * underscores, hyphens. Whitespace-only lines aren't markers.
 */

const SLOT_RE = /^::([a-zA-Z][\w-]*)::\s*$/;
const FENCE_OPEN_RE = /^[ ]{0,3}(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE_RE = /^[ ]{0,3}(`{3,}|~{3,})[ \t]*\r?$/;

export type SlotMap = Record<string, string>;

interface FenceState {
  char: "`" | "~" | null;
  len: number;
}

function advanceFenceState(line: string, state: FenceState): boolean {
  if (state.char !== null) {
    const closeMatch = FENCE_CLOSE_RE.exec(line);
    if (
      closeMatch &&
      closeMatch[1][0] === state.char &&
      closeMatch[1].length >= state.len
    ) {
      state.char = null;
      state.len = 0;
    }
    return true;
  }

  const openMatch = FENCE_OPEN_RE.exec(line);
  if (openMatch) {
    const ch = openMatch[1][0] as "`" | "~";
    const info = openMatch[2];
    // CommonMark §4.5: backtick fence info strings cannot contain backticks
    // (prevents single-line ```inline``` spans from opening a fence).
    if (ch === "~" || !info.includes("`")) {
      state.char = ch;
      state.len = openMatch[1].length;
      return true;
    }
  }

  return false;
}

/**
 * Split a slide's markdown body into named slots.
 *
 * Lines inside fenced code blocks (backticks or tildes, respecting fence
 * length) are never treated as slot markers.
 *
 * When `allowedSlots` is provided, markers whose name is not in the set
 * do not switch away from the active slot — instead they separate blocks
 * with a blank line so content under unused or misspelled markers stays
 * visible in source order.
 */
export function splitSlots(
  content: string,
  allowedSlots?: ReadonlySet<string>
): SlotMap {
  const out: SlotMap = { default: "" };
  let current = "default";
  const buffers: Record<string, string[]> = { default: [] };
  const fence: FenceState = { char: null, len: 0 };

  const lines = content.split("\n");
  for (const line of lines) {
    if (advanceFenceState(line, fence)) {
      buffers[current].push(line);
      continue;
    }

    const match = SLOT_RE.exec(line);
    if (match) {
      const name = match[1];
      if (!allowedSlots || allowedSlots.has(name)) {
        current = name;
        if (!buffers[name]) {
          buffers[name] = [];
        } else if (
          buffers[name].length > 0 &&
          buffers[name][buffers[name].length - 1].trim() !== ""
        ) {
          // Separate repeated sections of the same slot so adjacent blocks don't fuse.
          buffers[name].push("");
        }
      } else if (
        buffers[current].length > 0 &&
        buffers[current][buffers[current].length - 1].trim() !== ""
      ) {
        // Unused/misspelled slot marker: stay in the active slot in source order.
        buffers[current].push("");
      }
      continue;
    }
    buffers[current].push(line);
  }

  for (const [name, bufLines] of Object.entries(buffers)) {
    out[name] = bufLines.join("\n").trim();
  }

  return out;
}

/** Does this content contain any slot markers outside fenced code blocks? */
export function hasSlots(content: string): boolean {
  const fence: FenceState = { char: null, len: 0 };
  for (const line of content.split("\n")) {
    if (advanceFenceState(line, fence)) continue;
    if (SLOT_RE.test(line)) return true;
  }
  return false;
}
