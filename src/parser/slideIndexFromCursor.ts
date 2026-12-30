import { scanDeckSlides } from "./slideBoundaries";

/**
 * Map a cursor line in deck markdown → the horizontal slide index that
 * contains it.
 *
 * Delegates directly to `scanDeckSlides` so cursor-follow always agrees
 * with `parseDeck`, `findSlideRanges`, and `sourceLineForSlide`.
 *
 * Returns a 0-based slide index. Lines inside top-of-file frontmatter yield
 * `0`; lines inside a slide's per-slide settings block yield that slide's
 * index; lines past the end of the document yield the last slide's index.
 */
export function slideIndexFromCursor(
  markdown: string,
  cursorLine: number,
  options: { autoH1Breaks?: boolean } = {}
): number {
  const slides = scanDeckSlides(markdown, {
    autoH1Breaks: options.autoH1Breaks,
  });
  if (slides.length === 0) return 0;

  const target = Math.max(0, cursorLine);
  for (const slide of slides) {
    if (target < slide.endLine) {
      return slide.index;
    }
  }
  return slides[slides.length - 1].index;
}
