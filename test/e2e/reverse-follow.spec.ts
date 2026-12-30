/**
 * reverse-follow.spec.ts — real-Obsidian E2E coverage for reverse cursor follow
 * (preview -> editor).
 *
 * Verifies that moving between slides in the preview (including vertical
 * sub-slides) moves the editor caret to the target slide's first content line,
 * while showing or hiding reveal.js fragments (steps) within a slide never
 * moves the caret — including when forward-follow is off on a fresh preview
 * (case a) or after editing and saving reloads the preview (case b), and that
 * two-way follow does not bounce under default settings.
 */

import { browser } from "@wdio/globals";
import { expect } from "expect";
import {
  switchToSlideFrame,
  switchToTop,
  waitForSlides,
} from "./helpers/iframe";
import { mkdirSync, existsSync } from "node:fs";

const SCREENSHOT_DIR = "./test-results";
const PREVIEW_VIEW_TYPE = "slides-ng-preview";
const DECK_PATH = "Decks/reverse-follow.md";

// 0-based line numbers in e2e-vault/Decks/reverse-follow.md:
const LINE_SLIDE_1 = 5; // "# Slide 1: Steps"
const LINE_SLIDE_2 = 16; // "# Slide 2: Main"
const LINE_SLIDE_2_VERTICAL = 22; // "## Slide 2.2: Vertical"
const LINE_SLIDE_3 = 28; // "# Slide 3: Third"
const LINE_SLIDE_3_STEP_A = 32; // "- Third step A"
const LINE_SLIDE_4 = 39; // "# Slide 4: Final"

// Longer than the 1500 ms post-reload reverse-follow suppression window.
const SUPPRESSION_EXPIRY_MS = 1800;
// Longer than the 120 ms reverse-follow debounce (and 150 ms forward-follow debounce).
const NO_MOVE_SETTLE_MS = 450;

interface PreviewState {
  h: number;
  v: number;
  f: number;
  visibleFragments: number;
}

async function setFollowSettings(
  followCursorInEditor: boolean,
  followPreviewInEditor: boolean
): Promise<void> {
  await browser.executeObsidian(
    async (
      { app },
      { forward, reverse }: { forward: boolean; reverse: boolean }
    ) => {
      // @ts-expect-error — internal plugin registry
      const plugin = app.plugins.plugins["slides-ng"];
      plugin.settings.followCursorInEditor = forward;
      plugin.settings.followPreviewInEditor = reverse;
      await plugin.saveSettings();
    },
    { forward: followCursorInEditor, reverse: followPreviewInEditor }
  );
}

async function readEditorCaretLine(): Promise<number> {
  return await browser.executeObsidian(({ app }, path: string) => {
    for (const leaf of app.workspace.getLeavesOfType("markdown")) {
      const view = leaf.view as {
        file?: { path?: string };
        editor?: { getCursor(): { line: number; ch: number } };
      };
      if (view?.file?.path === path && view.editor) {
        return view.editor.getCursor().line;
      }
    }
    return -1;
  }, DECK_PATH);
}

async function setEditorCaretLine(
  line: number,
  focusEditor = false
): Promise<void> {
  await browser.executeObsidian(
    ({ app }, { path, targetLine, focus }: { path: string; targetLine: number; focus: boolean }) => {
      for (const leaf of app.workspace.getLeavesOfType("markdown")) {
        const view = leaf.view as {
          file?: { path?: string };
          editor?: {
            setCursor(pos: { line: number; ch: number }): void;
            focus(): void;
          };
        };
        if (view?.file?.path === path && view.editor) {
          if (focus) {
            app.workspace.setActiveLeaf(leaf, { focus: true });
            view.editor.focus();
          }
          view.editor.setCursor({ line: targetLine, ch: 0 });
          return;
        }
      }
      throw new Error(`Markdown view for ${path} not found`);
    },
    { path: DECK_PATH, targetLine: line, focus: focusEditor }
  );
}

async function getPreviewState(): Promise<PreviewState> {
  await switchToSlideFrame();
  try {
    return await browser.execute(() => {
      const reveal = (
        window as unknown as {
          Reveal?: {
            getIndices(): { h: number; v: number; f?: number };
          };
        }
      ).Reveal;
      const idx = reveal?.getIndices?.() ?? { h: -1, v: -1, f: -1 };
      const visibleFragments = document.querySelectorAll(
        ".reveal section.present .fragment.visible"
      ).length;
      return {
        h: idx.h,
        v: idx.v ?? 0,
        f: idx.f ?? -1,
        visibleFragments,
      };
    });
  } finally {
    await switchToTop();
  }
}

async function waitForRevealReady(): Promise<void> {
  await switchToSlideFrame();
  try {
    await waitForSlides(5, 10000);
    await browser.waitUntil(
      async () =>
        await browser.execute(() => {
          const reveal = (
            window as unknown as { Reveal?: { isReady?: () => boolean } }
          ).Reveal;
          return typeof reveal?.isReady === "function" && reveal.isReady();
        }),
      { timeout: 10000, timeoutMsg: "Reveal never became ready in preview iframe" }
    );
  } finally {
    await switchToTop();
  }
}

async function waitForPreviewPosition(
  expectedH: number,
  expectedV: number,
  expectedVisibleFragments?: number
): Promise<PreviewState> {
  let last: PreviewState = { h: -1, v: -1, f: -1, visibleFragments: -1 };
  await browser.waitUntil(
    async () => {
      last = await getPreviewState();
      const posOk = last.h === expectedH && last.v === expectedV;
      const fragOk =
        expectedVisibleFragments === undefined ||
        last.visibleFragments === expectedVisibleFragments;
      return posOk && fragOk;
    },
    {
      timeout: 6000,
      timeoutMsg: `preview never reached (${expectedH}, ${expectedV}, fragments=${expectedVisibleFragments ?? "any"}); last=${JSON.stringify(last)}`,
    }
  );
  return last;
}

async function waitForCaretLine(expectedLine: number): Promise<void> {
  let last = -1;
  await browser.waitUntil(
    async () => {
      last = await readEditorCaretLine();
      return last === expectedLine;
    },
    {
      timeout: 4000,
      timeoutMsg: `editor caret never moved to line ${expectedLine} (stayed at ${last})`,
    }
  );
}

async function clickPreviewToolbarButton(label: "Next" | "Prev"): Promise<void> {
  const clicked = await browser.execute((targetLabel: string) => {
    const btns = Array.from(
      document.querySelectorAll(".slides-ng-toolbar .slides-ng-toolbar-btn")
    ) as HTMLButtonElement[];
    const btn = btns.find((b) =>
      (b.textContent ?? "").trim().startsWith(targetLabel)
    );
    if (btn) {
      btn.click();
      return true;
    }
    return false;
  }, label);
  if (!clicked) {
    throw new Error(`Preview toolbar button "${label}" not found`);
  }
}

async function openFreshDeckAndPreview(initialCaretLine = LINE_SLIDE_1): Promise<void> {
  // Close any existing preview leaves so SlidesNGView starts with fresh state.
  await browser.executeObsidian(({ app }, viewType: string) => {
    for (const leaf of app.workspace.getLeavesOfType(viewType)) {
      leaf.detach();
    }
  }, PREVIEW_VIEW_TYPE);

  // Open the deck in a markdown editor leaf in source/editing mode.
  await browser.executeObsidian(
    async ({ app }, { path, line }: { path: string; line: number }) => {
      const file = app.vault.getAbstractFileByPath(path);
      if (!file) throw new Error(`Deck file not found: ${path}`);
      const existingLeaves = app.workspace.getLeavesOfType("markdown");
      const leaf = existingLeaves[0] ?? app.workspace.getLeaf(false);
      // @ts-expect-error — openFile accepts TFile and OpenViewState at runtime
      await leaf.openFile(file, { state: { mode: "source" } });
      app.workspace.setActiveLeaf(leaf, { focus: true });
      const view = leaf.view as {
        editor?: { setCursor(pos: { line: number; ch: number }): void };
      };
      view.editor?.setCursor({ line, ch: 0 });
    },
    { path: DECK_PATH, line: initialCaretLine }
  );

  // Open the preview pane alongside the editor.
  await browser.executeObsidian(({ app }) => {
    // @ts-expect-error — internal API
    app.commands.executeCommandById("slides-ng:open-preview");
  });

  await browser.waitUntil(
    async () =>
      (await browser.executeObsidian(
        ({ app }, viewType: string) => app.workspace.getLeavesOfType(viewType).length,
        PREVIEW_VIEW_TYPE
      )) > 0,
    { timeout: 10000, timeoutMsg: "slides-ng preview leaf never opened" }
  );

  await waitForRevealReady();
}

describe("Reverse follow (preview -> editor) only fires on slide changes", function () {
  let originalDeckContent = "";

  before(async () => {
    if (!existsSync(SCREENSHOT_DIR)) {
      mkdirSync(SCREENSHOT_DIR, { recursive: true });
    }
    await browser.executeObsidian(({ app }) => {
      // Collapse the left file-explorer sidebar so the editor and preview sit side by side.
      // @ts-expect-error — leftSplit is present at runtime
      app.workspace.leftSplit?.collapse?.();
    });
    originalDeckContent = await browser.executeObsidian(async ({ app }, path: string) => {
      const file = app.vault.getAbstractFileByPath(path);
      if (!file) throw new Error(`Missing test deck: ${path}`);
      // @ts-expect-error — TFile at runtime
      return await app.vault.read(file);
    }, DECK_PATH);
  });

  after(async () => {
    // Restore default settings and original deck content.
    await setFollowSettings(true, true);
    if (originalDeckContent) {
      await browser.executeObsidian(
        async ({ app }, { path, content }: { path: string; content: string }) => {
          const file = app.vault.getAbstractFileByPath(path);
          if (file) {
            // @ts-expect-error — TFile at runtime
            await app.vault.modify(file, content);
          }
        },
        { path: DECK_PATH, content: originalDeckContent }
      );
    }
  });

  it("case (a): advancing a step on the first slide leaves a caret placed elsewhere untouched when forward-follow is off", async () => {
    await setFollowSettings(false, true);
    await openFreshDeckAndPreview(LINE_SLIDE_1);
    await waitForPreviewPosition(0, 0, 0);

    // Wait until the initial reload suppression window has passed.
    await browser.pause(SUPPRESSION_EXPIRY_MS);

    // Put the caret on Slide 4 (elsewhere in the deck).
    await setEditorCaretLine(LINE_SLIDE_4);
    expect(await readEditorCaretLine()).toBe(LINE_SLIDE_4);

    // Advance one step (fragment) on Slide 1.
    await clickPreviewToolbarButton("Next");
    await waitForPreviewPosition(0, 0, 1);

    // Wait longer than the 120 ms reverse-follow delay and confirm the caret did not move.
    await browser.pause(NO_MOVE_SETTLE_MS);
    expect(await readEditorCaretLine()).toBe(LINE_SLIDE_4);
  });

  it("horizontal and vertical slide changes move the caret to each slide's first line, while showing and hiding steps leaves a caret elsewhere untouched", async () => {
    await setFollowSettings(false, true);
    await openFreshDeckAndPreview(LINE_SLIDE_1);
    await waitForPreviewPosition(0, 0, 0);
    await browser.pause(SUPPRESSION_EXPIRY_MS);

    // Step through Slide 1's two steps, then move to Slide 2 (h=1, v=0).
    await clickPreviewToolbarButton("Next");
    await waitForPreviewPosition(0, 0, 1);
    await clickPreviewToolbarButton("Next");
    await waitForPreviewPosition(0, 0, 2);
    await clickPreviewToolbarButton("Next");
    await waitForPreviewPosition(1, 0);
    await waitForCaretLine(LINE_SLIDE_2);

    // Move to vertical sub-slide (h=1, v=1).
    await clickPreviewToolbarButton("Next");
    await waitForPreviewPosition(1, 1);
    await waitForCaretLine(LINE_SLIDE_2_VERTICAL);

    // Move to Slide 3 (h=2, v=0).
    await clickPreviewToolbarButton("Next");
    await waitForPreviewPosition(2, 0, 0);
    await waitForCaretLine(LINE_SLIDE_3);

    // Save a screenshot showing the editor and preview side by side.
    await browser.saveScreenshot(`${SCREENSHOT_DIR}/reverse-follow-side-by-side.png`);

    // Place the caret elsewhere (Slide 4), then show and hide steps on Slide 3.
    await setEditorCaretLine(LINE_SLIDE_4);
    expect(await readEditorCaretLine()).toBe(LINE_SLIDE_4);

    // Show step 1.
    await clickPreviewToolbarButton("Next");
    await waitForPreviewPosition(2, 0, 1);
    await browser.pause(NO_MOVE_SETTLE_MS);
    expect(await readEditorCaretLine()).toBe(LINE_SLIDE_4);

    // Show step 2.
    await clickPreviewToolbarButton("Next");
    await waitForPreviewPosition(2, 0, 2);
    await browser.pause(NO_MOVE_SETTLE_MS);
    expect(await readEditorCaretLine()).toBe(LINE_SLIDE_4);

    // Hide step 2.
    await clickPreviewToolbarButton("Prev");
    await waitForPreviewPosition(2, 0, 1);
    await browser.pause(NO_MOVE_SETTLE_MS);
    expect(await readEditorCaretLine()).toBe(LINE_SLIDE_4);

    // Hide step 1.
    await clickPreviewToolbarButton("Prev");
    await waitForPreviewPosition(2, 0, 0);
    await browser.pause(NO_MOVE_SETTLE_MS);
    expect(await readEditorCaretLine()).toBe(LINE_SLIDE_4);
  });

  it("case (b): after editing and saving on slide 3 reloads the preview, advancing a step leaves the caret untouched", async () => {
    await setFollowSettings(false, true);
    await openFreshDeckAndPreview(LINE_SLIDE_1);
    await waitForPreviewPosition(0, 0, 0);
    await browser.pause(SUPPRESSION_EXPIRY_MS);

    // Move to Slide 3 (h=2, v=0) so the editor caret and synced position land on Slide 3.
    await clickPreviewToolbarButton("Next");
    await waitForPreviewPosition(0, 0, 1);
    await clickPreviewToolbarButton("Next");
    await waitForPreviewPosition(0, 0, 2);
    await clickPreviewToolbarButton("Next");
    await waitForPreviewPosition(1, 0);
    await clickPreviewToolbarButton("Next");
    await waitForPreviewPosition(1, 1);
    await clickPreviewToolbarButton("Next");
    await waitForPreviewPosition(2, 0, 0);
    await waitForCaretLine(LINE_SLIDE_3);

    // Edit Slide 3 in the editor and save so the preview reloads back to Slide 1.
    const editedMarker = "edited-case-b";
    try {
      await browser.executeObsidian(
        async ({ app }, { path, line, marker }: { path: string; line: number; marker: string }) => {
          for (const leaf of app.workspace.getLeavesOfType("markdown")) {
            const view = leaf.view as {
              file?: { path?: string };
              editor?: {
                getLine(n: number): string;
                replaceRange(
                  text: string,
                  from: { line: number; ch: number }
                ): void;
              };
              save?: () => Promise<void>;
            };
            if (view?.file?.path === path && view.editor) {
              const text = view.editor.getLine(line);
              view.editor.replaceRange(` ${marker}`, { line, ch: text.length });
              if (typeof view.save === "function") {
                await view.save();
              } else {
                const file = app.vault.getAbstractFileByPath(path);
                // @ts-expect-error — TFile at runtime
                await app.vault.modify(file, view.editor.getValue());
              }
              return;
            }
          }
          throw new Error(`Markdown view for ${path} not found`);
        },
        { path: DECK_PATH, line: LINE_SLIDE_3, marker: editedMarker }
      );

      // Wait for the reloaded iframe to include our edited marker and boot at Slide 1 (0, 0).
      await browser.waitUntil(
        async () => {
          await switchToSlideFrame();
          try {
            return await browser.execute((marker: string) => {
              const reveal = (
                window as unknown as {
                  Reveal?: {
                    isReady?: () => boolean;
                    getIndices?: () => { h: number; v: number };
                  };
                }
              ).Reveal;
              if (!reveal?.isReady?.()) return false;
              const idx = reveal.getIndices?.();
              const text = document.body?.textContent ?? "";
              return idx?.h === 0 && (idx?.v ?? 0) === 0 && text.includes(marker);
            }, editedMarker);
          } catch {
            // Frame may be mid-reload when srcdoc swaps.
            return false;
          } finally {
            await switchToTop();
          }
        },
        { timeout: 10000, timeoutMsg: "preview iframe never reloaded with edited content" }
      );

      // Wait until the 1500 ms post-reload suppression window has elapsed.
      await browser.pause(SUPPRESSION_EXPIRY_MS);
      expect(await readEditorCaretLine()).toBe(LINE_SLIDE_3);
      await waitForPreviewPosition(0, 0, 0);

      // Advance one step on Slide 1 (the slide now shown after reload).
      await clickPreviewToolbarButton("Next");
      await waitForPreviewPosition(0, 0, 1);

      // Wait longer than the 120 ms reverse-follow delay and confirm the caret stayed on Slide 3.
      await browser.pause(NO_MOVE_SETTLE_MS);
      expect(await readEditorCaretLine()).toBe(LINE_SLIDE_3);
    } finally {
      // Restore original deck content even if the assertion fails (e.g. against unfixed code).
      await browser.executeObsidian(
        async ({ app }, { path, content }: { path: string; content: string }) => {
          const file = app.vault.getAbstractFileByPath(path);
          if (file) {
            // @ts-expect-error — TFile at runtime
            await app.vault.modify(file, content);
          }
        },
        { path: DECK_PATH, content: originalDeckContent }
      );
      await browser.waitUntil(
        async () =>
          await browser.executeObsidian(
            ({ app }, { path, marker }: { path: string; marker: string }) => {
              for (const leaf of app.workspace.getLeavesOfType("markdown")) {
                const view = leaf.view as {
                  file?: { path?: string };
                  editor?: { getValue(): string };
                };
                if (view?.file?.path === path && view.editor) {
                  return !view.editor.getValue().includes(marker);
                }
              }
              return true;
            },
            { path: DECK_PATH, marker: editedMarker }
          ),
        { timeout: 5000, timeoutMsg: "editor never synced restored deck content" }
      );
    }
  });

  it("default settings (both follow directions on): no bouncing between editor and preview", async () => {
    await setFollowSettings(true, true);
    await openFreshDeckAndPreview(LINE_SLIDE_1);
    await waitForPreviewPosition(0, 0, 0);
    await browser.pause(SUPPRESSION_EXPIRY_MS);

    // Preview -> editor: navigate to Slide 2 (1, 0) and then vertical sub-slide (1, 1).
    await clickPreviewToolbarButton("Next");
    await waitForPreviewPosition(0, 0, 1);
    await clickPreviewToolbarButton("Next");
    await waitForPreviewPosition(0, 0, 2);
    await clickPreviewToolbarButton("Next");
    await waitForPreviewPosition(1, 0);
    await waitForCaretLine(LINE_SLIDE_2);

    await browser.pause(NO_MOVE_SETTLE_MS);
    expect(await readEditorCaretLine()).toBe(LINE_SLIDE_2);
    expect(await getPreviewState()).toMatchObject({ h: 1, v: 0 });

    // Move to vertical sub-slide (1, 1); forward-follow must NOT bounce preview back to (1, 0).
    await clickPreviewToolbarButton("Next");
    await waitForPreviewPosition(1, 1);
    await waitForCaretLine(LINE_SLIDE_2_VERTICAL);

    await browser.pause(NO_MOVE_SETTLE_MS);
    expect(await readEditorCaretLine()).toBe(LINE_SLIDE_2_VERTICAL);
    expect(await getPreviewState()).toMatchObject({ h: 1, v: 1 });

    // Editor -> preview: place the caret on a non-first line of Slide 3 and focus the editor.
    await setEditorCaretLine(LINE_SLIDE_3_STEP_A, true);
    await waitForPreviewPosition(2, 0);

    // Reverse-follow must NOT echo our forward-follow move and yank the caret to Slide 3's first line.
    await browser.pause(NO_MOVE_SETTLE_MS);
    expect(await readEditorCaretLine()).toBe(LINE_SLIDE_3_STEP_A);
    expect(await getPreviewState()).toMatchObject({ h: 2, v: 0 });

    // Advancing a step on Slide 3 with both follow directions on must leave the caret on line 32.
    await clickPreviewToolbarButton("Next");
    await waitForPreviewPosition(2, 0, 1);
    await browser.pause(NO_MOVE_SETTLE_MS);
    expect(await readEditorCaretLine()).toBe(LINE_SLIDE_3_STEP_A);
    expect(await getPreviewState()).toMatchObject({ h: 2, v: 0, visibleFragments: 1 });
  });
});
