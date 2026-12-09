import * as fs from 'node:fs';
import * as path from 'node:path';
import { expect, test } from '@playwright/test';
import { launchVsCodeWithFixtures } from './vscodeHarness';

test.describe('KiCad Studio VS Code E2E', () => {
  test('activates the extension and renders KiCad workspace affordances', async () => {
    const session = await launchVsCodeWithFixtures();

    try {
      await expect(session.page.locator('body')).toContainText(
        'sample.kicad_sch'
      );
      await expect(session.page.locator('body')).toContainText(
        'sample.kicad_pcb'
      );
      await expectCommandPaletteEntry(
        session.page,
        'KiCad Studio: Open Task Hub'
      );

      const statusBar = session.page.locator('.statusbar');
      // These items exist after activation whether kicad-cli is installed or
      // not. A missing CLI intentionally renders only "KiCad" with a warning
      // icon; numeric version text is shown only when detection succeeded.
      // DRC/ERC items are hidden until reports have actually been collected.
      await expect(statusBar).toContainText(/\bKiCad\b/);
      await expect(statusBar).toContainText(/\bAI\b/);
      await expect(statusBar).toContainText(/\bMCP\b/);
    } finally {
      await session.close();
    }
  });

  test('retains a stale PCB on refresh failure and recovers when no prior drawing exists (#1074)', async () => {
    const session = await launchVsCodeWithFixtures({
      mockKiCadCli: true,
      settings: { 'kicadstudio.viewer.autoRefresh': false }
    });

    try {
      // This is a fresh VS Code session. Ensure the extension has activated
      // and registered its custom editors before opening the PCB; otherwise a
      // slow runner can race file opening against provider registration.
      await expectCommandPaletteEntry(
        session.page,
        'KiCad Studio: Open Task Hub'
      );
      await openWorkspaceFile(session.page, 'sample.kicad_pcb');
      // Electron may still render with KiCanvas when WebGL is disabled.
      // Induce a real KiCanvas mount failure in the loaded extension webview
      // instead of relying on browser GPU flags or timing-sensitive init scripts.
      let viewerFrame: import('@playwright/test').Frame | undefined;
      await expect
        .poll(
          async () => {
            for (const frame of session.page.frames()) {
              if ((await frame.locator('#viewer-engine-badge').count()) > 0) {
                viewerFrame = frame;
                return true;
              }
            }
            return false;
          },
          { timeout: 30000 }
        )
        .toBe(true);
      if (!viewerFrame) {
        throw new Error('PCB viewer iframe did not load.');
      }

      const status = viewerFrame.locator('#viewer-status');
      const badge = viewerFrame.locator('#viewer-engine-badge');
      const embed = viewerFrame.locator('#viewer-mount kicanvas-embed');
      const source = embed.locator('kicanvas-source');
      await expect(status).toHaveText(
        'Interactive renderer loaded: sample.kicad_pcb',
        { timeout: 60000 }
      );
      await expect(badge).toHaveText('KiCanvas');
      await expect(embed).toBeVisible();
      await expect(source).toContainText('(end 20 10)');
      const previous = await embed.elementHandle();
      if (!previous) throw new Error('Previous drawing missing');
      await injectMountFailure(viewerFrame);
      const pcb = path.join(session.workspacePath, 'sample.kicad_pcb');
      const original = fs.readFileSync(pcb, 'utf8');
      const updated = original.replace('(end 20 10)', '(end 21 10)');
      expect(updated).not.toBe(original);
      fs.writeFileSync(pcb, updated, 'utf8');

      // A saved-source reload has a usable earlier drawing. A failed mount
      // must preserve that exact drawing, explicitly labelled stale.
      await viewerFrame.locator('#reload-btn').click();
      await expect(status).toContainText(
        'Update failed — showing previous preview',
        { timeout: 60000 }
      );
      await expect.poll(() => blockedMounts(viewerFrame!)).toBeGreaterThan(0);
      await expect(badge).toHaveText('KiCanvas');
      await expect(embed).toBeVisible();
      expect(await previous.evaluate((node) => node.isConnected)).toBe(true);
      await expect(source).toContainText('(end 20 10)');
      await expect(source).not.toContainText('(end 21 10)');
      console.log('NATIVE_STALE_DRAWING_PRESERVED');

      await restoreMount(viewerFrame);
      await viewerFrame.locator('#reload-btn').click();
      await expect(status).toHaveText(
        'Interactive renderer loaded: sample.kicad_pcb',
        { timeout: 60000 }
      );
      await expect(source).toContainText('(end 21 10)');
      await expect(embed).toBeVisible();
      expect(await previous.evaluate((node) => node.isConnected)).toBe(false);
      console.log('NATIVE_FRESH_SOURCE_RECOVERED');

      // Deliberately remove the old surface to model a renderer with no
      // usable previous drawing. Do not alter the product's state or status.
      await viewerFrame.evaluate(async () => {
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        );
        document.querySelector('#viewer-mount kicanvas-embed')?.remove();
      });
      await expect(embed).toHaveCount(0);
      await injectMountFailure(viewerFrame);
      await viewerFrame.locator('#reload-btn').click();
      await expect(badge).toHaveText('CLI SVG fallback', { timeout: 60000 });
      await expect(status).toHaveText(
        'CLI SVG fallback loaded: sample.kicad_pcb'
      );
      await expect(viewerFrame.locator('#svg-fallback-view svg')).toBeVisible();
      await expect.poll(() => blockedMounts(viewerFrame!)).toBeGreaterThan(0);
      console.log('NATIVE_NO_PRIOR_DRAWING_CLI_FALLBACK');
      await restoreMount(viewerFrame);
    } finally {
      await session.close();
    }
  });
});

type MountFailureState = Window & {
  __kicadBlockedMounts?: number;
  __kicadOriginalAppendChild?: typeof Element.prototype.appendChild;
};

async function injectMountFailure(frame: import('@playwright/test').Frame) {
  await frame.evaluate(() => {
    const state = window as MountFailureState;
    const original = Element.prototype.appendChild;
    state.__kicadOriginalAppendChild = original;
    state.__kicadBlockedMounts = 0;
    Element.prototype.appendChild = function <T extends Node>(child: T): T {
      if (
        this.localName === 'kicanvas-embed' &&
        child instanceof Element &&
        child.localName === 'kicanvas-source'
      ) {
        state.__kicadBlockedMounts = (state.__kicadBlockedMounts ?? 0) + 1;
        throw new Error('Simulated KiCanvas source-mount failure');
      }
      return original.call(this, child);
    };
  });
}

async function restoreMount(frame: import('@playwright/test').Frame) {
  await frame.evaluate(() => {
    const state = window as MountFailureState;
    if (!state.__kicadOriginalAppendChild)
      throw new Error('Missing original mount function');
    Element.prototype.appendChild = state.__kicadOriginalAppendChild;
    delete state.__kicadOriginalAppendChild;
  });
}

async function blockedMounts(frame: import('@playwright/test').Frame) {
  return frame.evaluate(
    () => (window as MountFailureState).__kicadBlockedMounts ?? 0
  );
}

async function openWorkspaceFile(
  page: import('@playwright/test').Page,
  fileName: string
) {
  const quickInput = page.locator('.quick-input-widget');
  await page.keyboard.press('Control+P');
  await expect(quickInput).toBeVisible({ timeout: 5000 });
  const input = quickInput.locator('input');
  await input.fill(fileName);
  await expect(quickInput).toContainText(fileName, { timeout: 5000 });
  await page.keyboard.press('Enter');
  await expect(quickInput).toBeHidden({ timeout: 5000 });
}

async function expectCommandPaletteEntry(
  page: import('@playwright/test').Page,
  query: string
) {
  const quickInput = page.locator('.quick-input-widget');
  // The extension registers its commands during activation, which on slow CI
  // runners can lag behind the first palette open. A single fill snapshots the
  // command registry once; if the command is registered a moment later, the
  // quick-open list never re-filters and the assertion times out (the Ubuntu
  // viewer flake). Re-open and re-filter until the entry is present so we await
  // a concrete readiness signal rather than a one-shot pre-activation snapshot.
  await expect(async () => {
    await page.keyboard.press('Control+Shift+P');
    await expect(quickInput).toBeVisible({ timeout: 5000 });
    const input = quickInput.locator('input');
    // Clear before re-filling so VS Code recomputes the picks against the
    // current registry even when the query text is unchanged between attempts.
    await input.fill('');
    await input.fill(`>${query}`);
    await expect(quickInput).toContainText(query, { timeout: 2000 });
  }).toPass({ timeout: 30000 });
  await page.keyboard.press('Escape');
  await expect(quickInput).toBeHidden();
}
