/**
 * editable-notes.spec.ts — v0.8.2 integration test for the speaker
 * view's "Edit notes" round-trip.
 *
 * Flow: open a deck → open speaker view → click Edit → type new notes
 * → click Save → assert the deck file was actually modified.
 */

import { browser } from "@wdio/globals";
import { expect } from "expect";
import { switchToSlideFrame, switchToTop, waitForSlides } from "./helpers/iframe";

const PREVIEW = "slides-ng-preview";
const SPEAKER = "slides-ng-speaker";
const TEST_DECK = "Decks/__editable-notes__.md";
const INITIAL_DECK = [
  "---",
  "slides-ng-theme: black",
  "---",
  "",
  "# First slide",
  "",
  "Some content.",
  "",
  "<!-- initial note -->",
  "",
  "---",
  "",
  "# Second slide",
  "",
  "Body text.",
  "",
].join("\n");

async function detachAll(): Promise<void> {
  await browser.executeObsidian(({ app }) => {
    for (const t of ["slides-ng-speaker", "slides-ng-preview"]) {
      for (const leaf of app.workspace.getLeavesOfType(t)) leaf.detach();
    }
  });
}

describe("v0.8.2 — editable speaker notes", function () {
  before(async () => {
    await detachAll();
    await browser.executeObsidian(
      async ({ app }, payload: { path: string; body: string }) => {
        const { path, body } = payload;
        const existing = app.vault.getAbstractFileByPath(path);
        if (existing) {
          // @ts-expect-error delete accepts TFile at runtime
          await app.vault.delete(existing);
        }
        // @ts-expect-error create returns TFile at runtime
        await app.vault.create(path, body);
        const file = app.vault.getAbstractFileByPath(path);
        // @ts-expect-error openFile accepts TFile at runtime
        await app.workspace.getLeaf(false).openFile(file);
        // @ts-expect-error internal API
        app.commands.executeCommandById("slides-ng:open-preview");
      },
      { path: TEST_DECK, body: INITIAL_DECK }
    );
    await browser.waitUntil(
      async () =>
        (await browser.executeObsidian(
          ({ app }, t: string) => app.workspace.getLeavesOfType(t).length,
          PREVIEW
        )) > 0,
      { timeout: 10000 }
    );
    await switchToSlideFrame();
    try {
      await waitForSlides(2, 8000);
    } finally {
      await switchToTop();
    }
    await browser.executeObsidian(({ app }) => {
      // @ts-expect-error
      app.commands.executeCommandById("slides-ng:open-speaker-view");
    });
    await browser.waitUntil(
      async () =>
        (await browser.executeObsidian(
          ({ app }, t: string) => app.workspace.getLeavesOfType(t).length,
          SPEAKER
        )) > 0,
      { timeout: 8000 }
    );
    await browser.waitUntil(
      async () => {
        const t = await browser.execute(() => {
          const el = document.querySelector(".slides-ng-speaker-position") as HTMLElement | null;
          return el?.textContent?.trim() ?? "";
        });
        return /Slide \d+ of \d+/.test(t);
      },
      { timeout: 8000 }
    );
  });

  after(async () => {
    // Cleanup the test deck.
    await browser.executeObsidian(async ({ app }, path: string) => {
      const f = app.vault.getAbstractFileByPath(path);
      if (f) {
        // @ts-expect-error delete accepts TFile at runtime
        await app.vault.delete(f);
      }
    }, TEST_DECK);
  });

  it("clicking Edit swaps the notes panel into a textarea with the current notes", async () => {
    await browser.execute(() => {
      const btn = document.querySelector(
        ".slides-ng-speaker-notes-edit"
      ) as HTMLButtonElement | null;
      btn?.click();
    });

    await browser.waitUntil(
      async () =>
        await browser.execute(
          () => !!document.querySelector(".slides-ng-speaker-notes-textarea")
        ),
      { timeout: 3000, timeoutMsg: "edit textarea never appeared" }
    );

    const value = await browser.execute(() => {
      const ta = document.querySelector(
        ".slides-ng-speaker-notes-textarea"
      ) as HTMLTextAreaElement | null;
      return ta?.value ?? "";
    });
    expect(value).toBe("initial note");
  });

  it("clicking Save writes the new notes back to the deck file", async () => {
    const newNote = "EDITED-NOTE-FOR-TEST-" + Date.now();

    // Set the textarea value + click Save.
    await browser.execute(
      (note: string) => {
        const ta = document.querySelector(
          ".slides-ng-speaker-notes-textarea"
        ) as HTMLTextAreaElement | null;
        if (ta) ta.value = note;
        const buttons = Array.from(
          document.querySelectorAll(".slides-ng-speaker-notes-actions button")
        ) as HTMLButtonElement[];
        const save = buttons.find((b) => (b.textContent ?? "").trim() === "Save");
        save?.click();
      },
      newNote
    );

    // Wait for the edit mode to exit (textarea gone).
    await browser.waitUntil(
      async () =>
        await browser.execute(
          () => !document.querySelector(".slides-ng-speaker-notes-textarea")
        ),
      { timeout: 5000, timeoutMsg: "edit mode never exited after Save" }
    );

    // Read the deck file from disk and confirm the new note is in it.
    const fileBody = await browser.executeObsidian(
      async ({ app }, path: string) => {
        const f = app.vault.getAbstractFileByPath(path);
        if (!f) return "";
        // @ts-expect-error vault.read accepts TFile
        return await app.vault.read(f);
      },
      TEST_DECK
    );

    expect(fileBody).toContain(`<!-- ${newNote} -->`);
    expect(fileBody).not.toContain("<!-- initial note -->");
  });

  it("clicking Cancel discards the edit and restores the prior notes view", async () => {
    // Open editor again.
    await browser.execute(() => {
      const btn = document.querySelector(
        ".slides-ng-speaker-notes-edit"
      ) as HTMLButtonElement | null;
      btn?.click();
    });
    await browser.waitUntil(
      async () =>
        await browser.execute(
          () => !!document.querySelector(".slides-ng-speaker-notes-textarea")
        ),
      { timeout: 3000 }
    );

    // Type something then Cancel.
    await browser.execute(() => {
      const ta = document.querySelector(
        ".slides-ng-speaker-notes-textarea"
      ) as HTMLTextAreaElement | null;
      if (ta) ta.value = "SHOULD-NOT-PERSIST";
      const buttons = Array.from(
        document.querySelectorAll(".slides-ng-speaker-notes-actions button")
      ) as HTMLButtonElement[];
      const cancel = buttons.find((b) => (b.textContent ?? "").trim() === "Cancel");
      cancel?.click();
    });

    await browser.waitUntil(
      async () =>
        await browser.execute(
          () => !document.querySelector(".slides-ng-speaker-notes-textarea")
        ),
      { timeout: 3000 }
    );

    const fileBody = await browser.executeObsidian(
      async ({ app }, path: string) => {
        const f = app.vault.getAbstractFileByPath(path);
        if (!f) return "";
        // @ts-expect-error
        return await app.vault.read(f);
      },
      TEST_DECK
    );

    expect(fileBody).not.toContain("SHOULD-NOT-PERSIST");
  });
});

describe("no-vanishing-slides and per-slide settings note targeting", function () {
  const SETTINGS_DECK = "Decks/__per-slide-settings-notes__.md";
  const SETTINGS_DECK_BODY = [
    "---",
    "slides-ng-theme: black",
    "---",
    "",
    "# Slide 0",
    "",
    "Intro content.",
    "",
    "---",
    "layout: center",
    "---",
    "",
    "# Slide 1",
    "",
    "Centered content.",
    "",
    "---",
    "",
    "# Slide 2",
    "",
    "Final content.",
    "",
  ].join("\n");

  after(async () => {
    await detachAll();
    await browser.executeObsidian(async ({ app }, path: string) => {
      const f = app.vault.getAbstractFileByPath(path);
      if (f) {
        // @ts-expect-error delete accepts TFile at runtime
        await app.vault.delete(f);
      }
    }, SETTINGS_DECK);
  });

  it("renders 'Who am I' in Decks/01-conference-talk.md even with no blank line after ---", async () => {
    await detachAll();
    await browser.executeObsidian(async ({ app }) => {
      const file = app.vault.getAbstractFileByPath("Decks/01-conference-talk.md");
      if (!file) throw new Error("Decks/01-conference-talk.md not found in e2e-vault");
      // @ts-expect-error openFile accepts TFile at runtime
      await app.workspace.getLeaf(false).openFile(file);
      // @ts-expect-error internal API
      app.commands.executeCommandById("slides-ng:open-preview");
    });

    await browser.waitUntil(
      async () =>
        (await browser.executeObsidian(
          ({ app }, t: string) => app.workspace.getLeavesOfType(t).length,
          PREVIEW
        )) > 0,
      { timeout: 10000 }
    );

    await switchToSlideFrame();
    try {
      await waitForSlides(10, 8000);
      const slideTexts = await browser.execute(() => {
        return Array.from(document.querySelectorAll(".reveal .slides > section")).map(
          (s) => (s.textContent ?? "").trim()
        );
      });
      expect(slideTexts.length).toBe(10);
      expect(slideTexts[1]).toContain("Who am I");
      expect(slideTexts[1]).toContain("10 years building backend systems");
      expect(slideTexts[2]).toContain("Today's agenda");
    } finally {
      await switchToTop();
    }
  });

  it("edits a note in the right slide when the deck uses per-slide settings (layout: center)", async () => {
    await detachAll();
    await browser.executeObsidian(
      async ({ app }, payload: { path: string; body: string }) => {
        const existing = app.vault.getAbstractFileByPath(payload.path);
        if (existing) {
          // @ts-expect-error delete accepts TFile at runtime
          await app.vault.delete(existing);
        }
        // @ts-expect-error create returns TFile at runtime
        await app.vault.create(payload.path, payload.body);
        const file = app.vault.getAbstractFileByPath(payload.path);
        // @ts-expect-error openFile accepts TFile at runtime
        await app.workspace.getLeaf(false).openFile(file);
        // @ts-expect-error internal API
        app.commands.executeCommandById("slides-ng:open-preview");
      },
      { path: SETTINGS_DECK, body: SETTINGS_DECK_BODY }
    );

    await browser.waitUntil(
      async () =>
        (await browser.executeObsidian(
          ({ app }, t: string) => app.workspace.getLeavesOfType(t).length,
          PREVIEW
        )) > 0,
      { timeout: 10000 }
    );

    await switchToSlideFrame();
    try {
      await waitForSlides(3, 8000);
    } finally {
      await switchToTop();
    }

    await browser.executeObsidian(({ app }) => {
      // @ts-expect-error internal API
      app.commands.executeCommandById("slides-ng:open-speaker-view");
    });

    await browser.waitUntil(
      async () =>
        (await browser.executeObsidian(
          ({ app }, t: string) => app.workspace.getLeavesOfType(t).length,
          SPEAKER
        )) > 0,
      { timeout: 8000 }
    );

    await browser.waitUntil(
      async () => {
        const t = await browser.execute(() => {
          const el = document.querySelector(".slides-ng-speaker-position") as HTMLElement | null;
          return el?.textContent?.trim() ?? "";
        });
        return t === "Slide 1 of 3";
      },
      { timeout: 8000, timeoutMsg: "speaker view never reported Slide 1 of 3" }
    );

    // A just-opened preview first settles on the caret's slide, which would
    // undo an immediate click.
    await browser.pause(1700);

    // Advance to Slide 2 of 3 (index 1, which has per-slide `layout: center` settings).
    await browser.execute(() => {
      const btns = Array.from(
        document.querySelectorAll<HTMLButtonElement>(
          ".slides-ng-speaker button.slides-ng-speaker-btn"
        )
      );
      const nextBtn = btns.find((b) => (b.textContent ?? "").includes("Next"));
      nextBtn?.click();
    });

    await browser.waitUntil(
      async () => {
        const t = await browser.execute(() => {
          const el = document.querySelector(".slides-ng-speaker-position") as HTMLElement | null;
          return el?.textContent?.trim() ?? "";
        });
        return t === "Slide 2 of 3";
      },
      { timeout: 8000, timeoutMsg: "speaker view never advanced to Slide 2 of 3" }
    );

    // Edit and save notes on Slide 2 (index 1).
    await browser.execute(() => {
      const btn = document.querySelector(
        ".slides-ng-speaker-notes-edit"
      ) as HTMLButtonElement | null;
      btn?.click();
    });

    await browser.waitUntil(
      async () =>
        await browser.execute(
          () => !!document.querySelector(".slides-ng-speaker-notes-textarea")
        ),
      { timeout: 3000, timeoutMsg: "edit textarea never appeared on Slide 2" }
    );

    const newNote = "PER-SLIDE-SETTINGS-NOTE-" + Date.now();
    await browser.execute((note: string) => {
      const ta = document.querySelector(
        ".slides-ng-speaker-notes-textarea"
      ) as HTMLTextAreaElement | null;
      if (ta) ta.value = note;
      const buttons = Array.from(
        document.querySelectorAll(".slides-ng-speaker-notes-actions button")
      ) as HTMLButtonElement[];
      const save = buttons.find((b) => (b.textContent ?? "").trim() === "Save");
      save?.click();
    }, newNote);

    await browser.waitUntil(
      async () =>
        await browser.execute(
          () => !document.querySelector(".slides-ng-speaker-notes-textarea")
        ),
      { timeout: 5000, timeoutMsg: "edit mode never exited after Save" }
    );

    const fileBody = await browser.executeObsidian(
      async ({ app }, path: string) => {
        const f = app.vault.getAbstractFileByPath(path);
        if (!f) return "";
        // @ts-expect-error vault.read accepts TFile
        return await app.vault.read(f);
      },
      SETTINGS_DECK
    );

    // The per-slide settings block must remain untouched.
    expect(fileBody).toContain("---\nlayout: center\n---");
    // The note must land inside Slide 1's body (after Centered content., before # Slide 2).
    const noteToken = `<!-- ${newNote} -->`;
    expect(fileBody).toContain(noteToken);
    const centeredIdx = fileBody.indexOf("Centered content.");
    const noteIdx = fileBody.indexOf(noteToken);
    const slide2Idx = fileBody.indexOf("# Slide 2");
    expect(noteIdx).toBeGreaterThan(centeredIdx);
    expect(noteIdx).toBeLessThan(slide2Idx);
  });
});

describe("safe note edits — slide with colon annotation", function () {
  const COLON_DECK = "Decks/__editable-notes-colon__.md";
  const COLON_INITIAL = [
    "---",
    "slides-ng-theme: black",
    "---",
    "",
    "# Annotated slide",
    "",
    "Body text.",
    "",
    '<!-- slide: class="hero" -->',
    "",
  ].join("\n");

  before(async () => {
    await detachAll();
    await browser.executeObsidian(
      async ({ app }, payload: { path: string; body: string }) => {
        const { path, body } = payload;
        const existing = app.vault.getAbstractFileByPath(path);
        if (existing) {
          // @ts-expect-error delete accepts TFile at runtime
          await app.vault.delete(existing);
        }
        // @ts-expect-error create returns TFile at runtime
        await app.vault.create(path, body);
        const file = app.vault.getAbstractFileByPath(path);
        // @ts-expect-error openFile accepts TFile at runtime
        await app.workspace.getLeaf(false).openFile(file);
        // @ts-expect-error internal API
        app.commands.executeCommandById("slides-ng:open-preview");
      },
      { path: COLON_DECK, body: COLON_INITIAL }
    );
    await browser.waitUntil(
      async () =>
        (await browser.executeObsidian(
          ({ app }, t: string) => app.workspace.getLeavesOfType(t).length,
          PREVIEW
        )) > 0,
      { timeout: 10000 }
    );
    await switchToSlideFrame();
    try {
      await waitForSlides(1, 8000);
    } finally {
      await switchToTop();
    }
    await browser.executeObsidian(({ app }) => {
      // @ts-expect-error
      app.commands.executeCommandById("slides-ng:open-speaker-view");
    });
    await browser.waitUntil(
      async () =>
        (await browser.executeObsidian(
          ({ app }, t: string) => app.workspace.getLeavesOfType(t).length,
          SPEAKER
        )) > 0,
      { timeout: 8000 }
    );
    await browser.waitUntil(
      async () => {
        const t = await browser.execute(() => {
          const el = document.querySelector(".slides-ng-speaker-position") as HTMLElement | null;
          return el?.textContent?.trim() ?? "";
        });
        return /Slide \d+ of \d+/.test(t);
      },
      { timeout: 8000 }
    );
  });

  after(async () => {
    await detachAll();
    await browser.executeObsidian(async ({ app }, path: string) => {
      const f = app.vault.getAbstractFileByPath(path);
      if (f) {
        // @ts-expect-error delete accepts TFile at runtime
        await app.vault.delete(f);
      }
    }, COLON_DECK);
  });

  it("does not show or overwrite <!-- slide: class=\"hero\" --> when editing notes", async () => {
    await browser.execute(() => {
      const btn = document.querySelector(
        ".slides-ng-speaker-notes-edit"
      ) as HTMLButtonElement | null;
      btn?.click();
    });

    await browser.waitUntil(
      async () =>
        await browser.execute(
          () => !!document.querySelector(".slides-ng-speaker-notes-textarea")
        ),
      { timeout: 3000, timeoutMsg: "edit textarea never appeared" }
    );

    const initialValue = await browser.execute(() => {
      const ta = document.querySelector(
        ".slides-ng-speaker-notes-textarea"
      ) as HTMLTextAreaElement | null;
      return ta?.value ?? "";
    });
    expect(initialValue).toBe("");

    const newNote = "COLON-ANN-NOTE-" + Date.now();
    await browser.execute(
      (note: string) => {
        const ta = document.querySelector(
          ".slides-ng-speaker-notes-textarea"
        ) as HTMLTextAreaElement | null;
        if (ta) ta.value = note;
        const buttons = Array.from(
          document.querySelectorAll(".slides-ng-speaker-notes-actions button")
        ) as HTMLButtonElement[];
        const save = buttons.find((b) => (b.textContent ?? "").trim() === "Save");
        save?.click();
      },
      newNote
    );

    await browser.waitUntil(
      async () =>
        await browser.execute(
          () => !document.querySelector(".slides-ng-speaker-notes-textarea")
        ),
      { timeout: 5000, timeoutMsg: "edit mode never exited after Save" }
    );

    const fileBody = await browser.executeObsidian(
      async ({ app }, path: string) => {
        const f = app.vault.getAbstractFileByPath(path);
        if (!f) return "";
        // @ts-expect-error vault.read accepts TFile
        return await app.vault.read(f);
      },
      COLON_DECK
    );

    expect(fileBody).toContain('<!-- slide: class="hero" -->');
    expect(fileBody).toContain("Body text.");
    expect(fileBody).toContain(`<!-- ${newNote} -->`);
  });
});
