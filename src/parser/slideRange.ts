/**
 * Pure parser and validator for 1-based PDF slide range specifications
 * (for example, `"1-5, 8"` or `"2–4, 7"`).
 *
 * Kept Obsidian-free so the modal, renderer tests, and dev CLI script
 * all share the exact same rules and error messages.
 */

export type SlideRangeResult =
  | { ok: true; slides: number[] | null }
  | { ok: false; error: string };

function stripLeadingZeros(digits: string): string {
  const stripped = digits.replace(/^0+/, "");
  return stripped.length > 0 ? stripped : "0";
}

/**
 * Compare two non-empty all-digit strings numerically without overflowing
 * Number.MAX_SAFE_INTEGER and without requiring BigInt (ES2018 target).
 */
function compareDigitStrings(a: string, b: string): number {
  const na = stripLeadingZeros(a);
  const nb = stripLeadingZeros(b);
  if (na.length !== nb.length) return na.length < nb.length ? -1 : 1;
  if (na === nb) return 0;
  return na < nb ? -1 : 1;
}

function capitalize(s: string): string {
  return s.length > 0 ? s[0].toUpperCase() + s.slice(1) : s;
}

/**
 * Parse a user-entered slide range string into sorted, deduplicated
 * 1-based top-level slide numbers.
 *
 * - Empty or whitespace-only input returns `{ ok: true, slides: null }`
 *   to indicate "export all slides".
 * - Accepts single numbers, hyphen (`-`) or en-dash (`–`) ranges, and
 *   commas, with flexible whitespace.
 * - Rejects invalid characters, zero, backwards ranges, incomplete
 *   ranges, empty comma parts, and numbers past `totalSlides` without
 *   clamping or looping over out-of-range values.
 */
export function parseSlideRange(
  input: string,
  totalSlides: number
): SlideRangeResult {
  const trimmed = input.trim();
  if (trimmed.length === 0) {
    return { ok: true, slides: null };
  }

  const maxSlides =
    Number.isInteger(totalSlides) && totalSlides > 0 ? totalSlides : 0;
  if (maxSlides === 0) {
    return {
      ok: false,
      error:
        "This deck has 0 slides, so no slide numbers can be selected. Leave the field empty to export the deck as is.",
    };
  }

  const maxStr = String(maxSlides);
  const deckCountPhrase =
    maxSlides === 1
      ? "this deck has 1 slide"
      : `this deck has ${maxSlides} slides`;
  const validRangeHint =
    maxSlides === 1 ? "enter 1" : `enter numbers from 1 to ${maxSlides}`;

  const rawParts = trimmed.split(",");
  const selected = new Set<number>();

  for (let i = 0; i < rawParts.length; i++) {
    const part = rawParts[i].trim();
    if (part.length === 0) {
      if (
        rawParts.length === 2 &&
        rawParts[0].trim() === "" &&
        rawParts[1].trim() === ""
      ) {
        return {
          ok: false,
          error:
            'The comma "," has no slide numbers beside it. Enter slide numbers or ranges such as 1-5, 8.',
        };
      }
      if (i === 0) {
        return {
          ok: false,
          error:
            "Remove the leading comma before the first slide number. Enter slide numbers or ranges such as 1-5, 8.",
        };
      }
      if (i === rawParts.length - 1) {
        return {
          ok: false,
          error:
            "Remove the trailing comma after the last slide number. Enter slide numbers or ranges such as 1-5, 8.",
        };
      }
      return {
        ok: false,
        error:
          'Found an empty part between commas (",,"). Enter slide numbers or ranges separated by single commas, such as 1-5, 8.',
      };
    }

    if (/[^0-9\s\-\u2013]/.test(part)) {
      return {
        ok: false,
        error: `"${part}" contains characters that are not allowed. Enter only slide numbers, commas, and dashes, such as 1-5, 8.`,
      };
    }

    const pieces = part.split(/[-\u2013]/);
    if (pieces.length === 1) {
      if (!/^\d+$/.test(part)) {
        return {
          ok: false,
          error: `"${part}" is not a valid slide number. Separate slide numbers with commas or a dash, such as 1-5, 8.`,
        };
      }
      const norm = stripLeadingZeros(part);
      if (norm === "0") {
        return {
          ok: false,
          error: `Slide "${part}" is not valid because slide numbering starts at 1. ${capitalize(validRangeHint)}.`,
        };
      }
      if (compareDigitStrings(norm, maxStr) > 0) {
        return {
          ok: false,
          error: `Slide ${norm} is past the end of this deck because ${deckCountPhrase}. ${capitalize(validRangeHint)}.`,
        };
      }
      selected.add(Number(norm));
      continue;
    }

    if (pieces.length === 2) {
      const left = pieces[0].trim();
      const right = pieces[1].trim();
      if (left.length === 0 || right.length === 0) {
        return {
          ok: false,
          error: `"${part}" is an incomplete range. Enter both a starting and ending slide number, such as 1-5.`,
        };
      }
      if (!/^\d+$/.test(left) || !/^\d+$/.test(right)) {
        return {
          ok: false,
          error: `"${part}" is not a valid range. Enter a starting and ending slide number separated by a dash, such as 1-5.`,
        };
      }
      const startNorm = stripLeadingZeros(left);
      const endNorm = stripLeadingZeros(right);
      if (startNorm === "0" || endNorm === "0") {
        return {
          ok: false,
          error: `Range "${part}" includes 0, but slide numbering starts at 1. ${capitalize(validRangeHint)}.`,
        };
      }
      if (compareDigitStrings(startNorm, endNorm) > 0) {
        const suggestion =
          compareDigitStrings(startNorm, maxStr) <= 0
            ? `such as ${endNorm}-${startNorm}`
            : `between 1 and ${maxSlides}`;
        return {
          ok: false,
          error: `Range "${part}" is backwards. Enter the smaller slide number first, ${suggestion}.`,
        };
      }
      if (compareDigitStrings(endNorm, maxStr) > 0) {
        return {
          ok: false,
          error: `Range "${part}" goes past the end of this deck because ${deckCountPhrase}. ${capitalize(validRangeHint)}.`,
        };
      }
      const start = Number(startNorm);
      const end = Number(endNorm);
      for (let n = start; n <= end; n++) {
        selected.add(n);
      }
      continue;
    }

    return {
      ok: false,
      error: `"${part}" has too many dashes. Enter a single range with two slide numbers, such as 1-5.`,
    };
  }

  return {
    ok: true,
    slides: Array.from(selected).sort((a, b) => a - b),
  };
}
