/**
 * open-in-browser.spec.ts — M6 visual + integration test.
 *
 * Runs the slides-ng:open-in-browser command in real Obsidian, then:
 *   - verifies the export file lands in the vault at the expected name
 *   - verifies the file is a self-contained HTML doc with embedded:false
 *   - verifies the toolbar shows both Reload + Open-in-browser buttons
 *   - captures a screenshot of the SlidesNG view with both buttons visible
 *
 * What we explicitly DON'T verify: that electron.shell.openExternal
 * actually launched the user's default browser. That's an Electron IPC
 * boundary we can't observe from WDIO. We trust the API; the plugin code
 * just needs to invoke it correctly.
 */

import { browser, $ } from "@wdio/globals";
import { expect } from "expect";
import { SLIDE_IFRAME_SELECTOR } from "./helpers/iframe";
import { mkdirSync, existsSync } from "node:fs";
import { pathToFileURL } from "node:url";
import puppeteer, { type Browser as PuppeteerBrowser, type Page } from "puppeteer";

const SCREENSHOT_DIR = "./test-results/m6";

describe("slides-ng open-in-browser", function () {
  before(async () => {
    if (!existsSync(SCREENSHOT_DIR)) mkdirSync(SCREENSHOT_DIR, { recursive: true });

    // Open the example deck and preview pane.
    await browser.executeObsidian(async ({ app }) => {
      const file = app.vault.getAbstractFileByPath("Decks/example.md");
      if (file) {
        // @ts-expect-error — TFile at runtime
        await app.workspace.getLeaf(false).openFile(file);
      }
    });
    await browser.executeObsidian(({ app }) => {
      // @ts-expect-error — internal API
      app.commands.executeCommandById("slides-ng:open-preview");
    });

    const iframe = await $(SLIDE_IFRAME_SELECTOR);
    await iframe.waitForExist({ timeout: 5000 });
  });

  it("registers the open-in-browser command", async () => {
    const info = await browser.executeObsidian(({ app }) => {
      // @ts-expect-error — findCommand is internal API
      const cmd = app.commands.findCommand("slides-ng:open-in-browser");
      return { found: !!cmd, name: cmd?.name };
    });
    expect(info.found).toBe(true);
    expect(info.name).toMatch(/open in browser/i);
  });

  it("writes a .slides-ng-export-<timestamp>.html file to the vault", async () => {
    const writtenPath = await browser.executeObsidian(async ({ app }) => {
      // Snapshot existing exports first so we can detect the new one.
      // @ts-expect-error — adapter.list is internal API
      const before = (await app.vault.adapter.list("/")).files as string[];
      const beforeSet = new Set(before.filter((p) => p.includes(".slides-ng-export-")));

      // @ts-expect-error — internal API
      await app.commands.executeCommandById("slides-ng:open-in-browser");

      // Poll briefly for the file to appear (write is async).
      let after: string[] = [];
      for (let i = 0; i < 20; i++) {
        // @ts-expect-error — adapter.list is internal API
        after = (await app.vault.adapter.list("/")).files as string[];
        const newFiles = after.filter(
          (p) => p.includes(".slides-ng-export-") && !beforeSet.has(p)
        );
        if (newFiles.length > 0) return newFiles[0];
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      return null;
    });

    expect(writtenPath).not.toBeNull();
    expect(writtenPath).toMatch(/^\.slides-ng-export-example-\d+\.html$/);
  });

  it("the exported HTML is self-contained and uses embedded:false", async () => {
    const result = await browser.executeObsidian(async ({ app }) => {
      // @ts-expect-error — adapter.list is internal API
      const all = (await app.vault.adapter.list("/")).files as string[];
      const exports = all.filter((p) => p.includes(".slides-ng-export-"));
      if (exports.length === 0) return null;
      // Most recent first.
      exports.sort();
      const latest = exports[exports.length - 1];
      // @ts-expect-error — adapter.read is internal API
      const content = (await app.vault.adapter.read(latest)) as string;
      return {
        path: latest,
        length: content.length,
        hasDoctype: content.startsWith("<!doctype html>"),
        hasEmbeddedFalse: content.includes('"embedded":false'),
        hasControlsTrue: content.includes('"controls":true'),
        // URL-form checks only — slide content can legitimately mention
        // the word "localhost" in prose (e.g. example.md has "No localhost.").
        hasNetworkRefs:
          /https?:\/\/(?:cdn\.|unpkg|jsdelivr|localhost|127\.0\.0\.1)/i.test(content),
        hasReveal: content.includes('class="reveal"'),
      };
    });

    expect(result).not.toBeNull();
    // The export is the full inlined deck — ≥100 KB.
    expect(result!.length).toBeGreaterThan(100_000);
    expect(result!.hasDoctype).toBe(true);
    expect(result!.hasEmbeddedFalse).toBe(true);
    expect(result!.hasControlsTrue).toBe(true);
    expect(result!.hasReveal).toBe(true);
    expect(result!.hasNetworkRefs).toBe(false);
  });

  it("toolbar shows both Reload + Open-in-browser buttons", async () => {
    // Use textContent rather than innerText: when the leaf is narrow,
    // a container query hides the label visually (`display: none`) which
    // makes innerText return ''. textContent still reflects the DOM text.
    const buttonTexts = await browser.execute(() => {
      const btns = Array.from(
        document.querySelectorAll(".slides-ng-toolbar .slides-ng-toolbar-btn")
      ) as HTMLButtonElement[];
      return btns.map((b) => (b.textContent ?? "").trim());
    });
    expect(buttonTexts).toContain("Reload");
    expect(buttonTexts).toContain("Open in browser");
  });

  it("captures a screenshot of the M6 toolbar + exported deck", async () => {
    await browser.saveScreenshot(`${SCREENSHOT_DIR}/m6-frame.png`);
  });

  // Open the exported standalone HTML file directly in headless Chrome
  // at its real file:// URL (window.self === window.top) without mutating
  // the exported HTML. Previously this spec spliced an error-capture script
  // via `html.replace("</body>", ...)`, which hit the `</body>` inside the
  // speaker-popup string literal and broke the init <script>, and ran the
  // export in an iframe where `window.self !== window.top` intentionally
  // disables standalone-only enhancements (Grid button, S-key speaker view).
  let chrome: PuppeteerBrowser | null = null;
  let exportPage: Page | null = null;
  let pageErrors: string[] = [];

  async function openLatestExportInChrome(freshPage = false): Promise<Page> {
    if (exportPage && !exportPage.isClosed() && !freshPage) {
      return exportPage;
    }
    const exportAbsPath = await browser.executeObsidian(async ({ app }) => {
      // @ts-expect-error — adapter.list is internal API
      const all = (await app.vault.adapter.list("/")).files as string[];
      const exports = all.filter((p) => p.includes(".slides-ng-export-"));
      if (exports.length === 0) return null;
      exports.sort();
      const latest = exports[exports.length - 1];
      // @ts-expect-error — DesktopAdapter.getFullPath is public at runtime
      return app.vault.adapter.getFullPath(latest) as string;
    });
    expect(exportAbsPath).not.toBeNull();

    if (!chrome) {
      chrome = await puppeteer.launch({
        headless: true,
        args: ["--no-sandbox", "--disable-setuid-sandbox"],
      });
    }
    if (exportPage && !exportPage.isClosed()) {
      await exportPage.close();
    }
    pageErrors = [];
    exportPage = await chrome.newPage();
    await exportPage.setViewport({ width: 1280, height: 800 });
    exportPage.on("pageerror", (err) => {
      pageErrors.push(err instanceof Error ? err.stack || err.message : String(err));
    });

    await exportPage.goto(pathToFileURL(exportAbsPath!).href, {
      waitUntil: "load",
      timeout: 20000,
    });
    // Wait for Reveal to finish initializing.
    for (let i = 0; i < 40; i++) {
      const ready = await exportPage.evaluate(() => {
        const w = window as unknown as { Reveal?: { isReady?: () => boolean } };
        return !!w.Reveal && typeof w.Reveal.isReady === "function" && w.Reveal.isReady();
      });
      if (ready) break;
      await new Promise((r) => setTimeout(r, 200));
    }
    return exportPage;
  }

  after(async () => {
    if (exportPage && !exportPage.isClosed()) {
      await exportPage.close();
      exportPage = null;
    }
    if (chrome) {
      await chrome.close();
      chrome = null;
    }
  });

  describe("hamburger menu in the exported HTML", function () {
    it("the menu opens when the hamburger button is clicked", async () => {
      const page = await openLatestExportInChrome(true);

      // Poll for .slide-menu-button (the menu plugin appends it after Reveal init).
      let menuReady = false;
      for (let i = 0; i < 40; i++) {
        menuReady = await page.evaluate(() => !!document.querySelector(".slide-menu-button"));
        if (menuReady) break;
        await new Promise((r) => setTimeout(r, 200));
      }
      if (!menuReady) {
        const diag = await page.evaluate(() => {
          const w = window as unknown as {
            Reveal?: {
              isReady?: () => boolean;
              getPlugins?: () => Record<string, unknown>;
              getConfig?: () => Record<string, unknown>;
              getPlugin?: (id: string) => unknown;
            };
            RevealMenu?: unknown;
          };
          const plugins =
            w.Reveal && typeof w.Reveal.getPlugins === "function"
              ? Object.keys(w.Reveal.getPlugins())
              : [];
          const btns = Array.from(
            document.querySelectorAll<HTMLElement>("button")
          ).map((b) => b.className || b.id || "(no class/id)");
          return {
            hasReveal: typeof w.Reveal !== "undefined",
            hasRevealMenu: typeof w.RevealMenu !== "undefined",
            revealReady:
              !!w.Reveal &&
              typeof w.Reveal.isReady === "function" &&
              w.Reveal.isReady(),
            allButtons: btns,
            plugins,
            menuCfg:
              w.Reveal && typeof w.Reveal.getConfig === "function"
                ? w.Reveal.getConfig().menu
                : null,
            slideMenuEl: !!document.querySelector(".slide-menu"),
            slideMenuWrapper: !!document.querySelector(".slide-menu-wrapper"),
          };
        });
        // eslint-disable-next-line no-console
        console.log(`[hamburger-diag] ${JSON.stringify({ ...diag, pageErrors }, null, 2)}`);
        throw new Error(
          `Hamburger button never appeared. ` +
            `Reveal=${diag.hasReveal} ready=${diag.revealReady} ` +
            `RevealMenu=${diag.hasRevealMenu} ` +
            `plugins=[${diag.plugins.join(",")}] ` +
            `buttons=[${diag.allButtons.join(",")}]`
        );
      }

      // Click the hamburger and verify the drawer opens.
      await page.click(".slide-menu-button");
      let drawerOpen = false;
      for (let i = 0; i < 20; i++) {
        drawerOpen = await page.evaluate(() => {
          const menu = document.querySelector(".slide-menu");
          if (!menu) return false;
          const bodyHasClass = document.body.classList.contains("has-menu-open");
          const menuHasOpenClass =
            menu.classList.contains("active") ||
            menu.classList.contains("is-open") ||
            menu.classList.contains("open");
          const dataOpen = menu.getAttribute("data-open") === "true";
          return bodyHasClass || menuHasOpenClass || dataOpen;
        });
        if (drawerOpen) break;
        await new Promise((r) => setTimeout(r, 100));
      }

      await page.screenshot({ path: `${SCREENSHOT_DIR}/hamburger-clicked.png` });
      expect(pageErrors).toEqual([]);
      if (!drawerOpen) {
        throw new Error(
          "Hamburger button clicked but the menu drawer didn't open " +
            "(neither body.has-menu-open nor .slide-menu.active|.is-open|.open " +
            "nor [data-open=true] became true within 2 s)."
        );
      }
    });
  });

  describe("reveal keyboard shortcuts in the exported HTML", function () {
    it("pressing M opens the hamburger menu", async () => {
      const page = await openLatestExportInChrome(false);
      // Reset state — close any previously-open menu.
      await page.evaluate(() => {
        const w = window as unknown as {
          Reveal?: { getPlugin?: (id: string) => { closeMenu?: () => void } | null };
        };
        const menuPlugin = w.Reveal?.getPlugin?.("menu");
        if (menuPlugin && typeof menuPlugin.closeMenu === "function") {
          menuPlugin.closeMenu();
        }
      });
      await new Promise((r) => setTimeout(r, 300));

      await page.keyboard.press("m");
      let opened = false;
      for (let i = 0; i < 20; i++) {
        opened = await page.evaluate(() => {
          const menu = document.querySelector(".slide-menu");
          if (!menu) return false;
          return (
            menu.classList.contains("active") ||
            menu.classList.contains("is-open") ||
            menu.classList.contains("open")
          );
        });
        if (opened) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      if (!opened) {
        throw new Error("M key did not open the reveal menu inside the export.");
      }
    });

    it("right-arrow navigates to the next slide", async () => {
      const page = await openLatestExportInChrome(false);
      // Close any open menu so arrow keys reach reveal.
      await page.evaluate(() => {
        const w = window as unknown as {
          Reveal?: {
            getPlugin?: (id: string) => { closeMenu?: () => void } | null;
            slide?: (h: number) => void;
          };
        };
        const menuPlugin = w.Reveal?.getPlugin?.("menu");
        if (menuPlugin && typeof menuPlugin.closeMenu === "function") {
          menuPlugin.closeMenu();
        }
        w.Reveal?.slide?.(0);
      });
      await new Promise((r) => setTimeout(r, 200));
      const startIdx = await page.evaluate(() => {
        const w = window as unknown as { Reveal?: { getIndices?: () => { h: number } } };
        return w.Reveal?.getIndices?.().h ?? 0;
      });

      await page.keyboard.press("ArrowRight");
      let advanced = false;
      for (let i = 0; i < 20; i++) {
        const idx = await page.evaluate(() => {
          const w = window as unknown as { Reveal?: { getIndices?: () => { h: number } } };
          return w.Reveal?.getIndices?.().h ?? 0;
        });
        if (idx > 0) {
          advanced = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 100));
      }
      // eslint-disable-next-line no-console
      console.log(`[reveal-keyboard] startIdx=${startIdx}, advanced=${advanced}`);
      if (!advanced) {
        throw new Error("ArrowRight key did not advance the slide.");
      }
    });

    it("captures a screenshot of the exported HTML with the probe iframe visible", async () => {
      const page = await openLatestExportInChrome(false);
      await page.screenshot({ path: `${SCREENSHOT_DIR}/exported-html-probe.png` });
    });
  });

  describe("standalone-only enhancements", function () {
    it("Grid button is mounted in the corner", async () => {
      const page = await openLatestExportInChrome(false);
      const buttonInfo = await page.evaluate(() => {
        const btn = document.getElementById(
          "slides-ng-grid-btn"
        ) as HTMLElement | null;
        if (!btn) return null;
        const r = btn.getBoundingClientRect();
        return {
          present: true,
          top: Math.round(r.top),
          right: Math.round(window.innerWidth - r.right),
          width: Math.round(r.width),
          height: Math.round(r.height),
        };
      });
      if (!buttonInfo) {
        throw new Error("Grid button (#slides-ng-grid-btn) not found.");
      }
      if (buttonInfo.width <= 0 || buttonInfo.height <= 0) {
        throw new Error(`Grid button has zero size: ${JSON.stringify(buttonInfo)}`);
      }
      if (buttonInfo.top > 50 || buttonInfo.right > 50) {
        throw new Error(
          `Grid button is too far from the top-right corner: ` +
            `${JSON.stringify(buttonInfo)}`
        );
      }
    });

    it("clicking the Grid button opens the slides overview", async () => {
      const page = await openLatestExportInChrome(false);
      await page.click("#slides-ng-grid-btn");
      let overlayPresent = false;
      for (let i = 0; i < 20; i++) {
        overlayPresent = await page.evaluate(
          () => !!document.getElementById("slides-ng-grid")
        );
        if (overlayPresent) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      if (!overlayPresent) {
        throw new Error(
          "Grid overlay (#slides-ng-grid) didn't appear after clicking the Grid button."
        );
      }
      // Close it so subsequent tests aren't affected.
      await page.evaluate(() => {
        const w = window as unknown as { __slidesNgToggleGrid?: () => void };
        w.__slidesNgToggleGrid?.();
      });
    });

    it("S-key speaker view popup function is exposed", async () => {
      const page = await openLatestExportInChrome(false);
      const hasHelper = await page.evaluate(() => {
        const w = window as unknown as {
          __slidesNgOpenSpeakerView?: () => void;
        };
        return typeof w.__slidesNgOpenSpeakerView === "function";
      });
      if (!hasHelper) {
        throw new Error(
          "window.__slidesNgOpenSpeakerView function not exposed in the export. " +
            "The S-key handler wiring is broken."
        );
      }
      // Pass as a string so WDIO's tsx/esbuild keepNames transform does not
      // inject __name(...) wrappers into the serialized browser function.
      const opened = (await page.evaluate(`(() => {
        const originalOpen = window.open;
        let writtenHtml = null;
        window.open = function () {
          return {
            document: {
              open: function () {},
              close: function () {},
              write: function (html) { writtenHtml = html; },
            },
            closed: false,
            focus: function () {},
          };
        };
        try {
          if (typeof window.__slidesNgOpenSpeakerView === "function") {
            window.__slidesNgOpenSpeakerView();
          }
        } finally {
          window.open = originalOpen;
        }
        return writtenHtml;
      })()`)) as string | null;
      if (!opened) {
        throw new Error("window.open was not called by the S-key helper.");
      }
      if (!opened.includes("Speaker view")) {
        throw new Error("Popup HTML missing 'Speaker view' title.");
      }
      if (!opened.includes("Current slide") || !opened.includes("Next slide")) {
        throw new Error(
          "Popup HTML missing 'Current slide' / 'Next slide' panels."
        );
      }
      if (!opened.includes("Speaker notes") || !opened.includes("Timer")) {
        throw new Error("Popup HTML missing 'Speaker notes' / 'Timer' panels.");
      }
    });
  });
});
