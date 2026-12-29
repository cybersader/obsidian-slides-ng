import { describe, expect, test } from "bun:test";
import { parseSlideRange } from "../src/parser/slideRange";

describe("parseSlideRange", () => {
  test("treats empty or whitespace-only input as all slides (null)", () => {
    expect(parseSlideRange("", 10)).toEqual({ ok: true, slides: null });
    expect(parseSlideRange("   ", 10)).toEqual({ ok: true, slides: null });
    expect(parseSlideRange("\t \n ", 10)).toEqual({ ok: true, slides: null });
    expect(parseSlideRange("", 0)).toEqual({ ok: true, slides: null });
  });

  test("parses single slide numbers, ranges, and comma-separated lists", () => {
    expect(parseSlideRange("1", 10)).toEqual({ ok: true, slides: [1] });
    expect(parseSlideRange(" 8 ", 10)).toEqual({ ok: true, slides: [8] });
    expect(parseSlideRange("1-5,8", 10)).toEqual({
      ok: true,
      slides: [1, 2, 3, 4, 5, 8],
    });
    expect(parseSlideRange("1 - 5 , 8", 10)).toEqual({
      ok: true,
      slides: [1, 2, 3, 4, 5, 8],
    });
    expect(parseSlideRange("3-3", 10)).toEqual({ ok: true, slides: [3] });
    expect(parseSlideRange("01-03", 10)).toEqual({ ok: true, slides: [1, 2, 3] });
  });

  test("accepts an en dash as the range separator", () => {
    expect(parseSlideRange("2\u20134, 8", 10)).toEqual({
      ok: true,
      slides: [2, 3, 4, 8],
    });
    expect(parseSlideRange(" 2 \u2013 4 ", 10)).toEqual({
      ok: true,
      slides: [2, 3, 4],
    });
  });

  test("deduplicates overlaps and always returns slides in deck order", () => {
    expect(parseSlideRange("8, 1-3, 2-4, 8, 2", 10)).toEqual({
      ok: true,
      slides: [1, 2, 3, 4, 8],
    });
    expect(parseSlideRange("9, 5, 2", 10)).toEqual({
      ok: true,
      slides: [2, 5, 9],
    });
  });

  test("rejects letters and symbols with a message naming the bad part", () => {
    for (const bad of ["abc", "1-5a", "2;4", "1.5", "1..5", "1+2", "1\u20145"]) {
      const res = parseSlideRange(bad, 10);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error).toContain(bad);
        expect(res.error.toLowerCase()).toContain("enter");
      }
    }
  });

  test("rejects space-separated numbers without a comma or dash", () => {
    const res = parseSlideRange("1 2", 10);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toContain("1 2");
    }

    const res2 = parseSlideRange("1 2-5", 10);
    expect(res2.ok).toBe(false);
    if (!res2.ok) {
      expect(res2.error).toContain("1 2-5");
    }
  });

  test("rejects zero in single numbers and ranges", () => {
    for (const bad of ["0", "00", "0-3", "1-0", "2, 0, 4"]) {
      const res = parseSlideRange(bad, 10);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error).toContain("1");
        expect(res.error.toLowerCase()).toContain("starts at 1");
      }
    }
  });

  test("rejects backwards ranges", () => {
    const res = parseSlideRange("5-1", 10);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toContain("5-1");
      expect(res.error.toLowerCase()).toContain("backwards");
      expect(res.error).toContain("1-5");
    }

    const resEnDash = parseSlideRange("5\u20131", 10);
    expect(resEnDash.ok).toBe(false);
    if (!resEnDash.ok) {
      expect(resEnDash.error).toContain("5\u20131");
      expect(resEnDash.error.toLowerCase()).toContain("backwards");
    }
  });

  test("rejects incomplete ranges and extra dashes", () => {
    for (const bad of ["3-", "-3", "-", "3\u2013", "\u20133"]) {
      const res = parseSlideRange(bad, 10);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error).toContain(bad);
        expect(res.error.toLowerCase()).toContain("incomplete");
      }
    }

    for (const bad of ["1-3-5", "1--3"]) {
      const res = parseSlideRange(bad, 10);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error).toContain(bad);
        expect(res.error.toLowerCase()).toContain("dashes");
      }
    }
  });

  test("rejects empty comma parts", () => {
    for (const bad of [",", ",1", "1,", "1,,3", "1, , 3"]) {
      const res = parseSlideRange(bad, 10);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.toLowerCase()).toContain("comma");
      }
    }
  });

  test("rejects numbers past the end of the deck and names the deck slide count", () => {
    const single = parseSlideRange("11", 10);
    expect(single.ok).toBe(false);
    if (!single.ok) {
      expect(single.error).toContain("11");
      expect(single.error).toContain("10 slides");
    }

    const range = parseSlideRange("3-12", 9);
    expect(range.ok).toBe(false);
    if (!range.ok) {
      expect(range.error).toContain("3-12");
      expect(range.error).toContain("9 slides");
    }

    const oneSlideDeck = parseSlideRange("2", 1);
    expect(oneSlideDeck.ok).toBe(false);
    if (!oneSlideDeck.ok) {
      expect(oneSlideDeck.error).toContain("1 slide");
      expect(oneSlideDeck.error).not.toContain("1 slides");
    }

    const zeroSlideDeck = parseSlideRange("1", 0);
    expect(zeroSlideDeck.ok).toBe(false);
    if (!zeroSlideDeck.ok) {
      expect(zeroSlideDeck.error).toContain("0 slides");
    }
  });

  test("rejects huge ranges such as 1-999999999 immediately without looping", () => {
    const start = performance.now();
    const res = parseSlideRange("1-999999999", 10);
    const elapsedMs = performance.now() - start;

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toContain("1-999999999");
      expect(res.error).toContain("10 slides");
    }
    expect(elapsedMs).toBeLessThan(100);

    const gigantic = parseSlideRange("1-999999999999999999999999", 10);
    expect(gigantic.ok).toBe(false);
    if (!gigantic.ok) {
      expect(gigantic.error).toContain("10 slides");
    }
  });
});
