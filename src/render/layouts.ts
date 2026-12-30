/**
 * Slidev-flavoured layout templates.
 *
 * Each layout takes a slot map (slot name → already-converted HTML) and
 * returns the slide body HTML wrapped in layout-specific markup. The
 * paired CSS lives in `revealTemplate.ts`'s iframe `<style>` block;
 * each layout's wrapper has a `data-layout="<name>"` attribute that the
 * CSS targets.
 *
 * The list of supported layouts + each layout's slot expectations lives in
 * `layoutSchemas.ts` (the single source of truth). The dispatch table
 * `LAYOUTS` below maps each schema entry to a render function. A unit
 * test enforces that the two stay in sync.
 *
 * `applyLayout` also warns (via console.warn) when a layout's required
 * slots are missing — graceful degradation, but the user sees a hint in
 * Obsidian's dev console when something's silently wrong.
 */

import {
  LAYOUT_SCHEMAS,
  KNOWN_LAYOUTS,
  isKnownLayout,
  schemaFor,
  type LayoutName,
} from "./layoutSchemas";

export { LAYOUT_SCHEMAS, KNOWN_LAYOUTS, isKnownLayout, type LayoutName };

export type RenderedSlots = Record<string, string>;

export type LayoutFn = (slots: RenderedSlots) => string;

export function applyLayout(name: string, slots: RenderedSlots): string {
  const schema = schemaFor(name);
  if (schema) {
    validateSlots(name, schema.required, slots);
  }
  const inner = isKnownLayout(name)
    ? LAYOUTS[name](slots)
    : renderAllSlots(slots);
  return wrap(name, inner);
}

function hasContent(value: string | undefined): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function joinParts(...parts: Array<string | undefined>): string {
  const nonEmpty = parts.filter(hasContent);
  if (nonEmpty.length === 0) return "";
  if (nonEmpty.length === 1) return nonEmpty[0];
  return nonEmpty.join("\n");
}

/** Collect any non-empty slot values not already rendered by a layout. */
function collectExtraSlots(
  slots: RenderedSlots,
  consumed: ReadonlySet<string>
): string {
  const extras: string[] = [];
  for (const [key, val] of Object.entries(slots)) {
    if (consumed.has(key)) continue;
    if (hasContent(val)) extras.push(val);
  }
  return extras.join("\n");
}

/** Fallback for unknown layout names: emit default first, then every other non-empty slot in order. */
function renderAllSlots(slots: RenderedSlots): string {
  const extra = collectExtraSlots(slots, DEFAULT_ONLY);
  return extra ? joinParts(slots.default, extra) : (slots.default ?? "");
}

const DEFAULT_ONLY = new Set(["default"]);
const TWO_COLS_CONSUMED = new Set(["default", "left", "right"]);
const IMAGE_CONSUMED = new Set(["default", "image"]);

function singleSlotContent(slots: RenderedSlots): string {
  const extra = collectExtraSlots(slots, DEFAULT_ONLY);
  return extra ? joinParts(slots.default, extra) : (slots.default ?? "");
}

function validateSlots(
  layoutName: string,
  required: readonly string[],
  slots: RenderedSlots
): void {
  const missing = required.filter((slot) => {
    // Slidev-style `two-cols`: content in `default` fills the left column
    // when `::left::` is omitted.
    if (layoutName === "two-cols" && slot === "left" && hasContent(slots.default)) {
      return false;
    }
    return !hasContent(slots[slot]);
  });
  if (missing.length > 0) {
    console.warn(
      `[slides-ng] layout "${layoutName}" expects required slot(s) [${missing
        .map((s) => `::${s}::`)
        .join(", ")}] but the slide didn't define them. Rendering will proceed with empty placeholders.`
    );
  }
}

function escapeLayoutAttr(name: string): string {
  return name
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function wrap(name: string, inner: string): string {
  return `<div class="slides-ng-layout" data-layout="${escapeLayoutAttr(name)}">${inner}</div>`;
}

// ---------------------------------------------------------------------------
// Dispatch table — must mirror LAYOUT_SCHEMAS. The consistency test in
// tests/layoutSchemas.test.ts enforces this.
// ---------------------------------------------------------------------------

const LAYOUTS: Record<LayoutName, LayoutFn> = {
  default: (s) => singleSlotContent(s),

  center: (s) =>
    `<div class="slides-ng-center">${singleSlotContent(s)}</div>`,

  cover: (s) =>
    `<div class="slides-ng-cover">${singleSlotContent(s)}</div>`,

  "two-cols": (s) => {
    const extra = collectExtraSlots(s, TWO_COLS_CONSUMED);
    const rightContent = extra ? joinParts(s.right, extra) : (s.right ?? "");
    const hasDefault = hasContent(s.default);
    const hasLeft = hasContent(s.left);
    if (hasDefault && hasLeft) {
      return (
        `<div class="slides-ng-cols-2-header">` +
        `<div class="slides-ng-header">${s.default}</div>` +
        `<div class="slides-ng-cols-2">` +
        `<div class="slides-ng-col slides-ng-col-left">${s.left}</div>` +
        `<div class="slides-ng-col slides-ng-col-right">${rightContent}</div>` +
        `</div>` +
        `</div>`
      );
    }
    const leftContent = hasLeft ? s.left! : (s.default ?? "");
    return (
      `<div class="slides-ng-cols-2">` +
      `<div class="slides-ng-col slides-ng-col-left">${leftContent}</div>` +
      `<div class="slides-ng-col slides-ng-col-right">${rightContent}</div>` +
      `</div>`
    );
  },

  "two-cols-header": (s) => {
    const extra = collectExtraSlots(s, TWO_COLS_CONSUMED);
    const rightContent = extra ? joinParts(s.right, extra) : (s.right ?? "");
    return (
      `<div class="slides-ng-cols-2-header">` +
      `<div class="slides-ng-header">${s.default ?? ""}</div>` +
      `<div class="slides-ng-cols-wrap">` +
      `<div class="slides-ng-col slides-ng-col-left">${s.left ?? ""}</div>` +
      `<div class="slides-ng-col slides-ng-col-right">${rightContent}</div>` +
      `</div>` +
      `</div>`
    );
  },

  quote: (s) =>
    `<div class="slides-ng-quote">${singleSlotContent(s)}</div>`,

  statement: (s) =>
    `<div class="slides-ng-statement">${singleSlotContent(s)}</div>`,

  section: (s) =>
    `<div class="slides-ng-section">${singleSlotContent(s)}</div>`,

  end: (s) =>
    `<div class="slides-ng-end">${singleSlotContent(s)}</div>`,

  "image-left": (s) => {
    const extra = collectExtraSlots(s, IMAGE_CONSUMED);
    const content = extra ? joinParts(s.default, extra) : (s.default ?? "");
    return (
      `<div class="slides-ng-image-left">` +
      `<div class="slides-ng-image-side">${s.image ?? ""}</div>` +
      `<div class="slides-ng-image-content">${content}</div>` +
      `</div>`
    );
  },

  "image-right": (s) => {
    const extra = collectExtraSlots(s, IMAGE_CONSUMED);
    const content = extra ? joinParts(s.default, extra) : (s.default ?? "");
    return (
      `<div class="slides-ng-image-right">` +
      `<div class="slides-ng-image-content">${content}</div>` +
      `<div class="slides-ng-image-side">${s.image ?? ""}</div>` +
      `</div>`
    );
  },

  image: (s) => {
    const extra = collectExtraSlots(s, IMAGE_CONSUMED);
    const content = extra ? joinParts(s.default, extra) : (s.default ?? "");
    return (
      `<div class="slides-ng-image-full">` +
      `<div class="slides-ng-image-bg">${s.image ?? ""}</div>` +
      `<div class="slides-ng-image-overlay">${content}</div>` +
      `</div>`
    );
  },
};

/** Test-only: expose the dispatch keys for the consistency check. */
export function _dispatchKeys(): string[] {
  return Object.keys(LAYOUTS);
}
