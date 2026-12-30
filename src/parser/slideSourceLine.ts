import { scanDeckSlides, splitLinesNoCR } from "./slideBoundaries";

/**
 * v0.13.6: inverse of `slideIndexFromCursor` — map a reveal.js slide
 * position (horizontal `h`, vertical `v`) back to the 0-based source
 * line where that slide's content begins. Powers the "Find in note"
 * button and reverse follow (preview → editor jump).
 *
 * Delegates directly to `scanDeckSlides` so it always agrees with
 * `parseDeck`, `findSlideRanges`, and `slideIndexFromCursor`.
 *
 * Returns the 0-based line of the first non-blank content of that slide
 * (or the slide's boundary line for an empty slide), or the last line if
 * `h`/`v` overrun the document.
 */
export function sourceLineForSlide(
  markdown: string,
  h: number,
  v = 0,
  options: { autoH1Breaks?: boolean } = {}
): number {
  const lines = splitLinesNoCR(markdown);
  const lastLine = Math.max(0, lines.length - 1);
  const slides = scanDeckSlides(markdown, {
    autoH1Breaks: options.autoH1Breaks,
  });

  if (h < 0 || h >= slides.length) {
    return lastLine;
  }

  const slide = slides[h];
  if (v < 0 || v >= slide.verticals.length) {
    return lastLine;
  }

  const span = slide.verticals[v];
  for (let i = span.startLine; i < span.endLine; i++) {
    if (lines[i].trim().length > 0) {
      return i;
    }
  }

  // Empty slide or empty vertical sub-slide: pick a line inside the slide's
  // own span so round-tripping with `slideIndexFromCursor` stays on `h`.
  if (span.startLine < span.endLine) {
    return Math.min(span.startLine, lastLine);
  }
  return Math.max(0, Math.min(span.startLine - 1, lastLine));
}
