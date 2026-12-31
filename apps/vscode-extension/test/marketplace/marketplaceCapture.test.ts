import * as crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import {
  launchVsCodeWithFixtures,
  type VsCodeSession
} from '../e2e/vscodeHarness';

const CAPTURE_DIR = path.resolve(
  __dirname,
  '..',
  '..',
  'assets',
  'screenshots'
);
const VIEWPORT = { width: 1280, height: 720 };
const CAPTURE_FILES = [
  'project-tree.png',
  'schematic-viewer.png',
  'pcb-viewer.png',
  'drc-results.png',
  'bom-table.png',
  'mcp-tools-dashboard.png'
] as const;
const DEMO_WORKSPACE = path.resolve(
  __dirname,
  '..',
  'fixtures',
  'benchmark_projects',
  'pass_i2c_sensor_hub'
);

test.describe('KiCad Studio marketplace captures', () => {
  test('captures real extension host product surfaces', async () => {
    // First-run native KiCad DRC may need to initialize footprint libraries.
    test.setTimeout(420000);
    // Prepare the real multi-project fixture before launching VS Code. The
    // Quick Open index need not notice files added after startup on Windows.
    const captureSource = fs.mkdtempSync(
      path.join(os.tmpdir(), 'kicad-studio-marketplace-source-')
    );
    fs.cpSync(DEMO_WORKSPACE, captureSource, { recursive: true });
    for (const ext of ['kicad_pro', 'kicad_sch', 'kicad_pcb']) {
      fs.copyFileSync(
        path.resolve(
          __dirname,
          '../../../../examples/led-basic/KICAD_TEST.' + ext
        ),
        path.join(captureSource, 'KICAD_TEST.' + ext)
      );
    }
    fs.copyFileSync(
      path.resolve(
        __dirname,
        '../fixtures/kicad10/multilayer_traces.kicad_pcb'
      ),
      path.join(captureSource, 'multilayer_traces.kicad_pcb')
    );
    const session = await launchVsCodeWithFixtures({
      workspaceSourcePath: captureSource,
      workspaceName: 'KiCad Studio Demo',
      softwareWebgl: true,
      settings: {
        'kicadstudio.kicadCliPath':
          process.env.KICADSTUDIO_MARKETPLACE_KICAD_CLI || '/usr/bin/kicad-cli',
        'workbench.colorTheme': 'Default Dark Modern',
        'window.zoomLevel': 0,
        'editor.minimap.enabled': false,
        'workbench.tips.enabled': false,
        'extensions.autoUpdate': false,
        'update.mode': 'none'
      }
    }).catch((error) => {
      fs.rmSync(captureSource, { recursive: true, force: true });
      throw error;
    });

    try {
      await session.page.setViewportSize(VIEWPORT);

      await waitForCommand(session.page, 'KiCad Studio: Open Task Hub');
      await dismissWelcomeNotification(session.page);
      await closeSecondarySidebar(session.page);

      // Open a real KiCad file through Explorer before capturing the project
      // tree: VS Code's Quick Open can return zero results for these extensions
      // despite the files already being visible in the native Explorer.
      await openWorkspaceFile(session.page, 'KICAD_TEST.kicad_sch');
      await session.page.keyboard.press('Control+W');
      // The Explorer file list becomes visible before the extension finishes
      // activating and discovers the project. Capture only a ready project.
      await expect(
        session.page.getByRole('button', { name: /Active KiCad project:/u })
      ).toBeVisible({ timeout: 90000 });
      await openKiCadStudioSidebar(session.page);
      await expect(session.page.locator('body')).toContainText('KiCad Project');
      await capture(session, 'project-tree.png');

      // The benchmark hub schematic is not supported by this pinned KiCanvas.
      // Capture the real, pre-indexed KiCad 10 LED sheet instead.
      await openWorkspaceFile(session.page, 'KICAD_TEST.kicad_sch');
      await waitForViewerReady(session.page, 'KICAD_TEST.kicad_sch');
      await capture(session, 'schematic-viewer.png');

      // Capture a genuine board with explicit KiCad layer metadata. Its file
      // was indexed before VS Code launched, like the schematic fixture.
      await openWorkspaceFile(session.page, 'multilayer_traces.kicad_pcb');
      await waitForViewerReady(session.page, 'multilayer_traces.kicad_pcb');
      await showPcbLayerPanel(session.page);
      await capture(session, 'pcb-viewer.png');

      await openWorkspaceFile(session.page, 'demo.kicad_pcb');
      await waitForViewerReady(session.page, 'demo.kicad_pcb');
      await invokeCommand(
        session.page,
        'KiCad: Run Design Rule Check (DRC)',
        true
      );
      // Open the native Problems panel explicitly. Some Windows VS Code hosts
      // do not auto-reveal it while the DRC command is still finishing.
      // The actual kicad-cli findings, not panel visibility, prove the result.
      await session.page.keyboard.press('Control+Shift+M');
      const problemsPanel = session.page.locator('.markers-panel');
      await expect(problemsPanel).toBeVisible({ timeout: 10000 });
      await expect(
        problemsPanel
          .locator('.monaco-list-row')
          .filter({ hasText: 'kicad-cli:drc' })
          .first()
      ).toBeVisible({ timeout: 180000 });
      await capture(session, 'drc-results.png');

      await session.page.keyboard.press('Control+Shift+M');
      await openWorkspaceFile(session.page, 'KICAD_TEST.kicad_sch');
      await waitForViewerReady(session.page, 'KICAD_TEST.kicad_sch');
      await openBomView(session.page);
      await capture(session, 'bom-table.png');

      await invokeCommand(
        session.page,
        'KiCad Studio: Focus on MCP & Tools View'
      );
      // The status bar always says "MCP", so wait for the view's own rows.
      await expect(session.page.locator('.sidebar')).toContainText(
        'Compatibility dashboard',
        { timeout: 60000 }
      );
      await capture(session, 'mcp-tools-dashboard.png');

      writeCaptureManifest();
    } finally {
      await session.close();
      fs.rmSync(captureSource, { recursive: true, force: true });
    }
  });
});

async function waitForCommand(page: Page, query: string): Promise<void> {
  const quickInput = page.locator('.quick-input-widget');
  await expect(async () => {
    await page.keyboard.press('Control+Shift+P');
    await expect(quickInput).toBeVisible({ timeout: 5000 });
    const input = quickInput.locator('input');
    await input.fill('');
    await input.fill(`>${query}`);
    await expect(quickInput).toContainText(query, { timeout: 2000 });
  }).toPass({ timeout: 30000 });
  await page.keyboard.press('Escape');
  await expect(quickInput).toBeHidden();
}

async function dismissWelcomeNotification(page: Page): Promise<void> {
  const maybeLater = page.getByText('Maybe Later', { exact: true });
  await maybeLater
    .first()
    .waitFor({ state: 'visible', timeout: 1200 })
    .catch(() => undefined);
  if (
    (await maybeLater.count()) > 0 &&
    (await maybeLater.first().isVisible())
  ) {
    await maybeLater.first().click();
    await expect(maybeLater.first()).toBeHidden({ timeout: 5000 });
  }
}

async function invokeCommand(
  page: Page,
  title: string,
  exactDrc = false
): Promise<void> {
  const quickInput = page.locator('.quick-input-widget');
  await page.keyboard.press('Control+Shift+P');
  if (!(await quickInput.isVisible())) {
    // Webview focus can keep the shortcut from reaching the workbench.
    // Use VS Code's visible Quick Access button instead of a hidden API.
    await page.getByRole('button', { name: 'Open Quick Access' }).click();
  }
  await expect(quickInput).toBeVisible({ timeout: 5000 });
  const input = quickInput.locator('input');
  await input.fill('');
  await input.fill('>' + title);
  await expect(quickInput).toContainText(title, { timeout: 5000 });
  if (exactDrc) {
    // Native VS Code can rank an unrelated Debug command before KiCad DRC.
    await quickInput
      .getByText('Run Design Rule Check (DRC)', { exact: false })
      .click();
  } else {
    await page.keyboard.press('Enter');
  }
  await expect(quickInput).toBeHidden({ timeout: 5000 });
}

async function openBomView(page: Page): Promise<void> {
  await invokeCommand(page, 'KiCad Studio: Focus on Bill of Materials View');

  await expect
    .poll(
      async () => {
        for (const frame of page.frames()) {
          const rows = frame.locator('#bom-rows tr');
          if ((await rows.count()) > 0) {
            return await rows.count();
          }
        }
        return 0;
      },
      { timeout: 30000 }
    )
    .toBeGreaterThan(0);

  // Verify real visibility: iframe-local viewport intersection alone is a false positive.
  for (const frame of page.frames()) {
    const row = frame.locator('#bom-rows tr').first();
    if ((await row.count()) === 0) continue;
    const rect = await row.boundingBox();
    const table = await frame.locator('#table-wrapper').boundingBox();
    expect(rect).not.toBeNull();
    expect(table).not.toBeNull();
    const intersection = (
      a: { x: number; y: number; width: number; height: number },
      b: { x: number; y: number; width: number; height: number }
    ) => {
      const x = Math.max(a.x, b.x);
      const y = Math.max(a.y, b.y);
      return {
        x,
        y,
        width: Math.max(0, Math.min(a.x + a.width, b.x + b.width) - x),
        height: Math.max(0, Math.min(a.y + a.height, b.y + b.height) - y)
      };
    };
    let clip = { x: 0, y: 0, ...VIEWPORT };
    for (let f = frame; f.parentFrame(); f = f.parentFrame()!) {
      const box = await (await f.frameElement()).boundingBox();
      expect(box).not.toBeNull();
      clip = intersection(clip, box!);
    }
    clip = intersection(clip, table!);
    const visible = intersection(clip, rect!);
    // A BOM table is intentionally wider than a sidebar. Require an actual
    // visible row and its actionable reference/quantity/value cells, not
    // every horizontally scrollable column at once.
    expect(
      visible.height / rect!.height,
      'First BOM component row must be fully visible vertically'
    ).toBeGreaterThanOrEqual(0.8);
    for (const index of [0, 1, 2]) {
      const cell = await row.locator('td').nth(index).boundingBox();
      expect(cell).not.toBeNull();
      const onScreen = intersection(clip, cell!);
      expect(
        (onScreen.width * onScreen.height) / (cell!.width * cell!.height),
        'BOM Reference, Qty and Value cells must be readable on screen'
      ).toBeGreaterThanOrEqual(0.8);
    }
    return;
  }
  throw new Error('BOM rows disappeared before visibility assertion');
}

async function closeSecondarySidebar(page: Page): Promise<void> {
  const auxiliaryBar = page.locator('[id="workbench.parts.auxiliarybar"]');
  if ((await auxiliaryBar.count()) === 0 || !(await auxiliaryBar.isVisible())) {
    return;
  }

  const closeButton = auxiliaryBar.locator(
    '[aria-label*="Close"], [title*="Close"]'
  );
  for (let index = 0; index < (await closeButton.count()); index += 1) {
    const candidate = closeButton.nth(index);
    if (await candidate.isVisible()) {
      await candidate.click();
      await expect(auxiliaryBar).toBeHidden({ timeout: 5000 });
      return;
    }
  }

  await page.keyboard.press('Control+Alt+B');
  await expect(auxiliaryBar).toBeHidden({ timeout: 5000 });
}

async function openKiCadStudioSidebar(page: Page): Promise<void> {
  const candidates = [
    page.locator('.activitybar [aria-label="KiCad Studio"]'),
    page.locator('.activitybar [aria-label^="KiCad Studio"]'),
    page.getByLabel('KiCad Studio', { exact: true })
  ];
  for (const candidate of candidates) {
    if ((await candidate.count()) > 0) {
      await candidate.first().click();
      await expect(page.locator('body'))
        .toContainText('KiCad Project', {
          timeout: 10000
        })
        .catch(() => undefined);
      return;
    }
  }

  const labels = await page
    .locator('.activitybar [aria-label]')
    .evaluateAll((nodes) =>
      nodes.map((node) => node.getAttribute('aria-label'))
    );
  throw new Error(
    `KiCad Studio activity item not found. Activity labels: ${labels.join(', ')}`
  );
}

async function openWorkspaceFile(page: Page, fileName: string): Promise<void> {
  // Open an actual workspace file using the native Explorer UI instead of
  // depending on the Quick Open index (which may omit KiCad file extensions).
  await page.keyboard.press('Control+Shift+E');
  const entry = page
    .locator('.explorer-folders-view .monaco-list-row')
    .filter({
      hasText: fileName
    })
    .first();
  await expect(entry).toBeVisible({ timeout: 30000 });
  await entry.dblclick();
}

async function showPcbLayerPanel(page: Page): Promise<void> {
  for (const frame of page.frames()) {
    const status = frame.locator('#viewer-status');
    if (
      (await status.count()) === 0 ||
      !(await status.isVisible()) ||
      !(await status.textContent())?.includes('multilayer_traces.kicad_pcb')
    ) {
      continue;
    }
    const toggle = frame.locator('#side-panel-toggle');
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') {
      // Native UI button click inside the active embedded VS Code webview.
      // CDP clicks can be intercepted by an Electron webview overlay on Linux.
      await toggle.evaluate((button: HTMLButtonElement) => button.click());
    }
    await expect(frame.locator('#layers-section')).toBeVisible({
      timeout: 12000
    });
    await expect(
      frame.locator('.layer-swatch[data-color-source="renderer"]').first()
    ).toBeVisible({ timeout: 12000 });
    return;
  }
  throw new Error(
    'Active PCB viewer layer panel could not be found for real-host capture.'
  );
}

async function waitForViewerReady(
  page: Page,
  expectedFile?: string
): Promise<void> {
  await expect
    .poll(
      async () => {
        for (const frame of page.frames()) {
          const toolbar = frame.locator('#viewer-toolbar');
          if ((await toolbar.count()) === 0 || !(await toolbar.isVisible())) {
            continue;
          }

          const loading = frame.locator('#loading-overlay');
          const error = frame.locator('#error-overlay');
          const mount = frame.locator('#viewer-mount');
          const badge = frame.locator('#viewer-engine-badge');
          const status =
            (await frame.locator('#viewer-status').textContent())?.trim() ?? '';
          const engineKind =
            (await badge.getAttribute('data-engine-kind')) ?? '';
          if (expectedFile && !status.includes(expectedFile)) {
            continue;
          }
          const loadingHidden =
            (await loading.count()) > 0 &&
            ((await loading.getAttribute('hidden')) !== null ||
              !(await loading.isVisible()));
          const errorHidden =
            (await error.count()) === 0 ||
            (await error.getAttribute('hidden')) !== null ||
            !(await error.isVisible());
          const mountVisible =
            (await mount.count()) > 0 && (await mount.isVisible());
          return {
            ready:
              loadingHidden &&
              errorHidden &&
              mountVisible &&
              !/loading|rendering|preparing/i.test(status),
            engineKind,
            status
          };
        }
        return { ready: false, engineKind: '', status: '' };
      },
      { timeout: 90000 }
    )
    .toMatchObject({ ready: true });
}

async function capture(
  session: VsCodeSession,
  fileName: string
): Promise<void> {
  await hideTransientUi(session.page);
  // Reject local-user or secret text BEFORE writing any screenshot bytes.
  const body = await session.page.locator('body').innerText();
  for (const forbidden of [
    process.env.HOME,
    process.env.USER,
    process.env.USERNAME,
    'ghp_',
    'github_pat_',
    'sk-'
  ]) {
    if (forbidden && forbidden.length >= 3) {
      expect(body).not.toContain(forbidden);
    }
  }
  fs.mkdirSync(CAPTURE_DIR, { recursive: true });
  const target = path.join(CAPTURE_DIR, fileName);
  await session.page.screenshot({
    path: target,
    fullPage: false,
    animations: 'disabled'
  });
}

async function hideTransientUi(page: Page): Promise<void> {
  await dismissWelcomeNotification(page);
  // The real DRC CLI progress toast can contain a local temp report path.
  // Dismiss it through VS Code instead of just covering pixels or weakening
  // the screenshot's sensitive-content assertion.
  const palette = page.locator('.quick-input-widget');
  await page.keyboard.press('Control+Shift+P');
  if (!(await palette.isVisible())) {
    await page.getByRole('button', { name: 'Open Quick Access' }).click();
  }
  await expect(palette).toBeVisible({ timeout: 5000 });
  await palette
    .locator('input')
    .fill('>Notifications: Clear All Notifications');
  await expect(palette).toContainText('Clear All Notifications', {
    timeout: 5000
  });
  await palette
    .getByText('Clear All Notifications', { exact: false })
    .first()
    .click();
  await expect(palette).toBeHidden({ timeout: 5000 });
  await page.keyboard.press('Escape').catch(() => undefined);
  await page.evaluate(() => {
    document
      .querySelectorAll('.notifications-center, .notifications-toasts')
      .forEach((node) => ((node as HTMLElement).style.visibility = 'hidden'));
  });
}

function writeCaptureManifest(): void {
  const extensionRoot = path.resolve(__dirname, '..', '..');
  const sourceContract = JSON.parse(
    fs.readFileSync(
      path.join(extensionRoot, 'scripts', 'marketplace-capture-sources.json'),
      'utf8'
    )
  ) as { version: number; sources: string[] };

  const sourceFingerprint = hashFiles(extensionRoot, sourceContract.sources);
  const screenshots = Object.fromEntries(
    CAPTURE_FILES.map((fileName) => [
      fileName,
      sha256(fs.readFileSync(path.join(CAPTURE_DIR, fileName)))
    ])
  );

  const kicadCli =
    process.env.KICADSTUDIO_MARKETPLACE_KICAD_CLI || '/usr/bin/kicad-cli';
  let kicadVersion = 'unknown';
  try {
    kicadVersion = execFileSync(kicadCli, ['--version'], {
      encoding: 'utf8'
    }).trim();
  } catch {
    // DRC capture already verifies that the configured CLI is usable.
  }

  fs.writeFileSync(
    path.join(CAPTURE_DIR, 'capture-manifest.json'),
    JSON.stringify(
      {
        schemaVersion: 1,
        captureMode: 'real-vscode-extension-host',
        viewport: VIEWPORT,
        theme: 'Default Dark Modern',
        fixture: 'test/fixtures/benchmark_projects/pass_i2c_sensor_hub',
        vscodeVersion: getCaptureVsCodeVersion(),
        kicadVersion,
        sourceContractVersion: sourceContract.version,
        sourceFingerprint,
        screenshots
      },
      null,
      2
    ) + '\n',
    'utf8'
  );
}

function getCaptureVsCodeVersion(): string {
  const localExecutable = process.env['KICADSTUDIO_TEST_VSCODE_EXECUTABLE'];
  if (!localExecutable) {
    return '1.122.0';
  }
  // Live Windows Extension Development Hosts may hold the VS Code
  // single-instance mutex. Code.exe --version can then hang despite
  // being an installed binary. Read its actual Windows VERSIONINFO.
  const versionOutput =
    process.platform === 'win32'
      ? execFileSync(
          'powershell.exe',
          [
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            "(Get-Item -LiteralPath '" +
              localExecutable.replaceAll("'", "''") +
              "').VersionInfo.ProductVersion"
          ],
          { encoding: 'utf8', timeout: 10000 }
        )
      : execFileSync(localExecutable, ['--version'], {
          encoding: 'utf8',
          timeout: 10000
        });
  const version = versionOutput.trim().split(/\r?\n/u)[0] ?? '';
  if (!/^\d+\.\d+\.\d+$/u.test(version)) {
    throw new Error('Cannot confirm local VS Code capture host version.');
  }
  return version;
}

function hashFiles(root: string, relativePaths: string[]): string {
  const hash = crypto.createHash('sha256');
  for (const relativePath of [...relativePaths].sort((left, right) =>
    left.localeCompare(right)
  )) {
    hash.update(relativePath);
    hash.update('\0');
    const content = fs.readFileSync(path.join(root, relativePath));
    if (relativePath === 'package.json') {
      const packageMetadata = JSON.parse(content.toString('utf8')) as Record<
        string,
        unknown
      >;
      delete packageMetadata['version'];
      hash.update(JSON.stringify(packageMetadata));
    } else {
      // Fingerprint canonical text, not Windows CRLF vs Unix LF checkout bytes.
      hash.update(content.toString('utf8').replace(/\r\n/gu, '\n'));
    }
    hash.update('\0');
  }
  return hash.digest('hex');
}

function sha256(value: Buffer): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}
