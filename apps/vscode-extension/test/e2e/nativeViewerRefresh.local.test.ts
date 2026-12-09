import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { expect, test, type Frame } from '@playwright/test';
import { launchVsCodeWithFixtures } from './vscodeHarness';

const demoDir =
  process.platform === 'win32'
    ? path.join(
        process.env.ProgramFiles ?? String.raw`C:\Program Files`,
        'KiCad',
        '10.0',
        'share',
        'kicad',
        'demos',
        'royalblue54L_feather'
      )
    : '/usr/share/kicad/demos/royalblue54L_feather';

const digest = (source: Buffer | string) =>
  createHash('sha256').update(source).digest('hex');

for (const kind of ['pcb', 'sch'] as const) {
  test(`native official KiCad ${kind}: same-metadata refresh and manual reload (#1071)`, async () => {
    const file = `RoyalBlue54L-Feather.kicad_${kind}`;
    const source = path.join(demoDir, file);
    const enabled =
      (process.platform === 'win32' &&
        process.env.KICADSTUDIO_LOCAL_WINDOWS_ACCEPTANCE === '1') ||
      (process.platform === 'linux' &&
        process.env.KICADSTUDIO_LOCAL_LINUX_ACCEPTANCE === '1');
    // Opt-in only: genuine installed KiCad demo and native desktop host are
    // not supplied by hosted CI; the portable browser contracts run there.
    test.skip(
      !enabled || !fs.existsSync(source),
      'Requires an opted-in local KiCad 10 official demo'
    );
    test.setTimeout(180000);
    const original = fs.readFileSync(source, 'utf8');
    const originalDigest = digest(original);
    // Change real geometry by an equal-length substitution in the copied file.
    const pcbPattern =
      /(\(gr_line\s*\(start 121\.64 93\.55\)\s*\(end 174\.98 93\.55\)\s*\(stroke\s*\(width )0\.1(\))/;
    const updated =
      kind === 'pcb'
        ? original.replace(
            pcbPattern,
            (_match, start: string, end: string) => start + '3.1' + end
          )
        : original.replace(
            /(\(wire\s*\(pts\s*\(xy )([0-9]+)(\.[0-9]+)( [0-9.]+\))/,
            (
              _match,
              start: string,
              integer: string,
              decimal: string,
              end: string
            ) =>
              start +
              String(Number(integer) + 1).padStart(integer.length, '0') +
              decimal +
              end
          );
    expect(digest(updated)).not.toBe(originalDigest);
    expect(Buffer.byteLength(updated)).toBe(Buffer.byteLength(original));
    // Use a unique full geometry expression, not a short repeated substring.
    const beforeMarker =
      kind === 'pcb'
        ? original.match(pcbPattern)?.[0]
        : original.match(
            /\(wire\s*\(pts\s*\(xy [0-9.]+ [0-9.]+\)\s*\(xy [0-9.]+ [0-9.]+\)/
          )?.[0];
    const afterMarker =
      kind === 'pcb'
        ? beforeMarker?.replace('(width 0.1)', '(width 3.1)')
        : updated.match(
            /\(wire\s*\(pts\s*\(xy [0-9.]+ [0-9.]+\)\s*\(xy [0-9.]+ [0-9.]+\)/
          )?.[0];
    if (!beforeMarker || !afterMarker)
      throw new Error('Expected demo geometry not found');
    expect(
      beforeMarker !== afterMarker &&
        !original.includes(afterMarker) &&
        !updated.includes(beforeMarker)
    ).toBe(true);
    const session = await launchVsCodeWithFixtures({
      workspaceSourcePath: demoDir,
      settings: {
        'kicadstudio.kicadCliPath':
          process.platform === 'win32'
            ? path.join(
                process.env.ProgramFiles ?? String.raw`C:\Program Files`,
                'KiCad',
                '10.0',
                'bin',
                'kicad-cli.exe'
              )
            : '/usr/bin/kicad-cli'
      }
    });
    const copy = path.join(session.workspacePath, file);
    try {
      expect(digest(fs.readFileSync(copy))).toBe(originalDigest);
      // Use an exactly representable timestamp before the first render.
      // Date conversion of a fractional mtime can otherwise round by 1ms.
      const fixedTime = new Date(Math.floor(Date.now() / 1000) * 1000 - 10000);
      fs.utimesSync(copy, fixedTime, fixedTime);
      expect(fs.statSync(copy).mtimeMs).toBe(fixedTime.getTime());
      await expect(session.page.locator('.statusbar')).toContainText('MCP', {
        timeout: 45000
      });
      const entry = session.page
        .locator('.explorer-folders-view')
        .getByText(file, { exact: true });
      await expect(entry).toBeVisible({ timeout: 60000 });
      await entry.dblclick();
      await expect(session.page.locator('.tab.active')).toContainText(file);
      let current: Frame | undefined;
      type Drawing = { engine: string; geometry: string; revision: boolean };
      const drawing = async (marker: string): Promise<Drawing | undefined> => {
        for (const candidate of session.page.frames()) {
          try {
            if (
              !(await candidate.locator('#viewer-toolbar').count()) ||
              !(await candidate.locator('#viewer-toolbar').isVisible())
            )
              continue;
            const status = await candidate
              .locator('#viewer-status')
              .textContent({ timeout: 1000 });
            const engine =
              (await candidate
                .locator('#viewer-engine-badge')
                .textContent({ timeout: 1000 })) ?? '';
            if (status === 'Interactive renderer loaded: ' + file) {
              const content = await candidate
                .locator('#viewer-mount kicanvas-source')
                .first()
                .textContent({ timeout: 1000 })
                .catch(() => '');
              current = candidate;
              return {
                engine,
                geometry: '',
                revision: content?.includes(marker) ?? false
              };
            }
            if (status === 'CLI SVG fallback loaded: ' + file) {
              const surface = candidate.locator('#svg-fallback-view svg');
              if (!(await surface.isVisible())) continue;
              // Compare actual drawable geometry; exclude titles, generated
              // IDs and volatile presentation metadata from native plots.
              const geometry = await surface.evaluate((svg) => {
                const elements = [
                  ...svg.querySelectorAll(
                    'path,line,polyline,polygon,circle,ellipse,rect,text,g'
                  )
                ];
                const names = [
                  'd',
                  'points',
                  'x',
                  'y',
                  'x1',
                  'y1',
                  'x2',
                  'y2',
                  'width',
                  'height',
                  'r',
                  'rx',
                  'ry',
                  'cx',
                  'cy',
                  'stroke-width',
                  'stroke',
                  'fill',
                  'transform',
                  'style'
                ];
                return JSON.stringify(
                  elements.map((el) => [
                    el.tagName,
                    ...names.map((name) => el.getAttribute(name)),
                    el.tagName.toLowerCase() === 'text' ? el.textContent : null
                  ])
                );
              });
              if (geometry === '[]') continue;
              current = candidate;
              return { engine, geometry: digest(geometry), revision: false };
            }
          } catch {
            // A webview frame can be replaced while the editor settles.
          }
        }
      };
      let initial: Drawing | undefined;
      await expect
        .poll(
          async () => {
            initial = await drawing(beforeMarker);
            return !!initial && (initial.revision || !!initial.geometry);
          },
          { timeout: 45000 }
        )
        .toBe(true);
      if (!initial) throw new Error('Initial drawing missing');
      const baseline = initial as Drawing;
      console.log(
        'NATIVE_REFRESH_ENGINE',
        JSON.stringify({
          kind,
          engine: baseline.engine,
          geometry: baseline.geometry || undefined
        })
      );
      const waitForRevision = async (
        expected: string,
        expectedGeometry?: string,
        differentFrom?: string
      ) => {
        let actual: Drawing | undefined;
        await expect
          .poll(
            async () => {
              actual = await drawing(expected);
              if (!actual || actual.engine !== baseline.engine) return false;
              if (!baseline.geometry) return actual.revision;
              if (expectedGeometry !== undefined)
                return actual.geometry === expectedGeometry;
              return !!actual.geometry && actual.geometry !== differentFrom;
            },
            { timeout: 45000 }
          )
          .toBe(true);
        if (!actual) throw new Error('Drawing missing after refresh');
        await expect(session.page.locator('.tab.active')).toContainText(file);
        return actual as Drawing;
      };
      const metadata = fs.statSync(copy);
      // Set timestamps on the replacement *before* renaming. The destination
      // never needs a different size or timestamp to deliver its new content.
      const temp = copy + '.refresh-test';
      fs.writeFileSync(temp, updated);
      fs.utimesSync(temp, metadata.atime, metadata.mtime);
      const start = performance.now();
      fs.renameSync(temp, copy);
      expect(fs.statSync(copy).size).toBe(metadata.size);
      expect(Math.trunc(fs.statSync(copy).mtimeMs)).toBe(
        Math.trunc(metadata.mtimeMs)
      );
      expect(digest(fs.readFileSync(copy))).toBe(digest(updated));
      const changed = await waitForRevision(
        afterMarker,
        undefined,
        baseline.geometry
      );
      console.log(
        'NATIVE_SAME_METADATA_REFRESH_PASS',
        JSON.stringify({
          kind,
          elapsedMs: Math.round(performance.now() - start)
        })
      );

      // Change the setting through the actual VS Code settings editor.
      // An external write to settings.json plus a fixed sleep does not
      // establish that the extension host has observed the effective value.
      // Move focus out of the interactive KiCanvas iframe first; otherwise
      // its keyboard handling can swallow the workbench shortcut.
      await entry.click();
      const editor = session.page.locator('.settings-editor');
      await expect(async () => {
        if (!(await editor.isVisible())) {
          await session.page.keyboard.press('Control+,');
        }
        await expect(editor).toBeVisible({ timeout: 4000 });
      }).toPass({ timeout: 30000 });
      await session.page.keyboard.type('@id:kicadstudio.viewer.autoRefresh');
      const toggle = editor.getByRole('checkbox', {
        name: 'kicadstudio.viewer.autoRefresh'
      });
      await expect(toggle).toBeVisible({ timeout: 15000 });
      await expect(toggle).toHaveAttribute('aria-checked', 'true');
      await toggle.click();
      await expect(toggle).toHaveAttribute('aria-checked', 'false');
      // The checkbox's local visual state can change before VS Code commits
      // the setting. Wait for the isolated profile's actual persisted value.
      await expect
        .poll(
          () => {
            try {
              return JSON.parse(
                fs.readFileSync(session.userSettingsPath, 'utf8')
              )['kicadstudio.viewer.autoRefresh'];
            } catch {
              return undefined;
            }
          },
          { timeout: 15000 }
        )
        .toBe(false);
      console.log('NATIVE_AUTO_REFRESH_SETTING_PERSISTED ' + kind);
      const closeSettings = session.page.getByRole('button', {
        name: 'Close Modal Editor (Escape)'
      });
      if (await closeSettings.isVisible()) await closeSettings.click();
      else
        await session.page
          .locator('.tab')
          .filter({ hasText: file })
          .first()
          .click();
      await expect(session.page.locator('.tab.active')).toContainText(file);
      await waitForRevision(afterMarker, changed.geometry || undefined);
      console.log('NATIVE_AUTO_REFRESH_SETTING_DISABLED ' + kind);
      fs.writeFileSync(copy, original);
      fs.utimesSync(copy, metadata.atime, metadata.mtime);
      // Verify the previous revision remains visible throughout the
      // observation window, not just after a potentially missed event.
      for (let sample = 0; sample < 6; sample += 1) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        const visible = await drawing(afterMarker);
        expect(visible?.engine).toBe(changed.engine);
        if (changed.geometry) expect(visible?.geometry).toBe(changed.geometry);
        else expect(visible?.revision).toBe(true);
      }
      console.log('NATIVE_MANUAL_ONLY_PREVIOUS_DRAWING_RETAINED ' + kind);
      const manualStart = performance.now();
      if (!current) throw new Error('Current viewer missing');
      await current.locator('#reload-btn').click();
      await waitForRevision(beforeMarker, baseline.geometry || undefined);
      expect(digest(fs.readFileSync(copy))).toBe(originalDigest);
      console.log(
        'NATIVE_MANUAL_REFRESH_PASS',
        JSON.stringify({
          kind,
          elapsedMs: Math.round(performance.now() - manualStart)
        })
      );
    } finally {
      await session.close();
      expect(digest(fs.readFileSync(source))).toBe(originalDigest);
    }
  });
}
