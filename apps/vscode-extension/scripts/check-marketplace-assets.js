#!/usr/bin/env node
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const maxScreenshotBytes = 2 * 1024 * 1024;
const baseImageHost = 'https://raw.githubusercontent.com/';
const listingScreenshots = [
  'assets/screenshots/project-tree.png',
  'assets/screenshots/schematic-viewer.png',
  'assets/screenshots/pcb-viewer.png',
  'assets/screenshots/drc-results.png',
  'assets/screenshots/bom-table.png'
];
const capturedScreenshots = [
  ...listingScreenshots,
  'assets/screenshots/mcp-tools-dashboard.png'
];
const requiredSvgAssets = [
  'assets/marketplace/gallery-banner-background.svg',
  'assets/marketplace/gallery-banner-foreground.svg',
  'assets/marketplace/hero.svg'
];

function fail(message) {
  throw new Error(message);
}

function absolute(relativePath) {
  return path.join(root, relativePath);
}

function assertFile(relativePath) {
  const filePath = absolute(relativePath);
  if (!fs.existsSync(filePath)) {
    fail(`${relativePath} is missing`);
  }
  const stat = fs.statSync(filePath);
  if (!stat.isFile()) {
    fail(`${relativePath} is not a file`);
  }
  if (stat.size === 0) {
    fail(`${relativePath} is empty`);
  }
  return { filePath, stat };
}

function readText(relativePath) {
  const { filePath } = assertFile(relativePath);
  return fs.readFileSync(filePath, 'utf8');
}

function readJson(relativePath) {
  return JSON.parse(readText(relativePath));
}

function readPngSize(relativePath) {
  const { filePath } = assertFile(relativePath);
  const buffer = fs.readFileSync(filePath);
  if (buffer.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') {
    fail(`${relativePath} is not a PNG file`);
  }
  if (buffer.subarray(12, 16).toString('ascii') !== 'IHDR') {
    fail(`${relativePath} does not contain a valid PNG IHDR chunk`);
  }
  return {
    width: buffer.readUInt32BE(16),
    height: buffer.readUInt32BE(20)
  };
}

function assertPng(relativePath, expectedWidth, expectedHeight) {
  const result = assertFile(relativePath);
  const size = readPngSize(relativePath);
  if (size.width !== expectedWidth || size.height !== expectedHeight) {
    fail(
      relativePath +
        ' is ' +
        size.width +
        'x' +
        size.height +
        '; expected ' +
        expectedWidth +
        'x' +
        expectedHeight
    );
  }
  if (result.stat.size >= maxScreenshotBytes) {
    fail(relativePath + ' is too large: ' + result.stat.size + ' bytes');
  }
}
function assertSvg(relativePath) {
  const svg = readText(relativePath);
  if (!svg.includes('<svg')) fail(relativePath + ' is missing an <svg> root');
  if (!/\bwidth="[^"]+"/u.test(svg) || !/\bheight="[^"]+"/u.test(svg)) {
    fail(relativePath + ' must declare width and height');
  }
  if (/\b(?:href|src)="https?:\/\//u.test(svg)) {
    fail(relativePath + ' must not depend on remote assets');
  }
}
function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function captureSourceContents() {
  return new Map([
    ['package.json', fs.readFileSync('package.json')],
    [
      'src/providers/projectTreeProvider.ts',
      fs.readFileSync('src/providers/projectTreeProvider.ts')
    ],
    [
      'src/workspace/projectContext.ts',
      fs.readFileSync('src/workspace/projectContext.ts')
    ],
    [
      'src/workspace/projectDiscovery.ts',
      fs.readFileSync('src/workspace/projectDiscovery.ts')
    ],
    [
      'src/providers/validationViewProvider.ts',
      fs.readFileSync('src/providers/validationViewProvider.ts')
    ],
    [
      'src/providers/bomViewProvider.ts',
      fs.readFileSync('src/providers/bomViewProvider.ts')
    ],
    [
      'src/providers/viewerHtml.ts',
      fs.readFileSync('src/providers/viewerHtml.ts')
    ],
    [
      'src/providers/viewer/viewerControllerScript.ts',
      fs.readFileSync('src/providers/viewer/viewerControllerScript.ts')
    ],
    [
      'media/kicanvas/kicanvas.js',
      fs.readFileSync('media/kicanvas/kicanvas.js')
    ],
    ['media/kicanvas/viewer.css', fs.readFileSync('media/kicanvas/viewer.css')],
    ['media/styles/bom.css', fs.readFileSync('media/styles/bom.css')],
    [
      'src/providers/viewer/schematicFocusBounds.ts',
      fs.readFileSync('src/providers/viewer/schematicFocusBounds.ts')
    ],
    [
      'src/providers/viewer/viewerPayload.ts',
      fs.readFileSync('src/providers/viewer/viewerPayload.ts')
    ],
    ['package.nls.json', fs.readFileSync('package.nls.json')],
    ['media/viewer/bom.html', fs.readFileSync('media/viewer/bom.html')],
    ['media/viewer/bom.js', fs.readFileSync('media/viewer/bom.js')],
    ['test/e2e/vscodeHarness.ts', fs.readFileSync('test/e2e/vscodeHarness.ts')],
    [
      'test/marketplace/marketplaceCapture.test.ts',
      fs.readFileSync('test/marketplace/marketplaceCapture.test.ts')
    ],
    [
      'test/fixtures/benchmark_projects/pass_i2c_sensor_hub/demo.kicad_pro',
      fs.readFileSync(
        'test/fixtures/benchmark_projects/pass_i2c_sensor_hub/demo.kicad_pro'
      )
    ],
    [
      'test/fixtures/benchmark_projects/pass_i2c_sensor_hub/demo.kicad_sch',
      fs.readFileSync(
        'test/fixtures/benchmark_projects/pass_i2c_sensor_hub/demo.kicad_sch'
      )
    ],
    [
      'test/fixtures/benchmark_projects/pass_i2c_sensor_hub/demo.kicad_pcb',
      fs.readFileSync(
        'test/fixtures/benchmark_projects/pass_i2c_sensor_hub/demo.kicad_pcb'
      )
    ],
    [
      'test/fixtures/kicad10/multilayer_traces.kicad_pcb',
      fs.readFileSync('test/fixtures/kicad10/multilayer_traces.kicad_pcb')
    ],
    [
      '../../examples/led-basic/KICAD_TEST.kicad_pro',
      fs.readFileSync('../../examples/led-basic/KICAD_TEST.kicad_pro')
    ],
    [
      '../../examples/led-basic/KICAD_TEST.kicad_sch',
      fs.readFileSync('../../examples/led-basic/KICAD_TEST.kicad_sch')
    ],
    [
      '../../examples/led-basic/KICAD_TEST.kicad_pcb',
      fs.readFileSync('../../examples/led-basic/KICAD_TEST.kicad_pcb')
    ]
  ]);
}

function screenshotFingerprints() {
  return {
    'project-tree.png': sha256(
      fs.readFileSync('assets/screenshots/project-tree.png')
    ),
    'schematic-viewer.png': sha256(
      fs.readFileSync('assets/screenshots/schematic-viewer.png')
    ),
    'pcb-viewer.png': sha256(
      fs.readFileSync('assets/screenshots/pcb-viewer.png')
    ),
    'drc-results.png': sha256(
      fs.readFileSync('assets/screenshots/drc-results.png')
    ),
    'bom-table.png': sha256(
      fs.readFileSync('assets/screenshots/bom-table.png')
    ),
    'mcp-tools-dashboard.png': sha256(
      fs.readFileSync('assets/screenshots/mcp-tools-dashboard.png')
    )
  };
}

function hashFiles(relativePaths) {
  const sourceContents = captureSourceContents();
  const expectedPaths = [...sourceContents.keys()].sort((left, right) =>
    left.localeCompare(right)
  );
  const actualPaths = [...relativePaths].sort((left, right) =>
    left.localeCompare(right)
  );
  if (JSON.stringify(actualPaths) !== JSON.stringify(expectedPaths)) {
    fail(
      'marketplace capture source contract drifted from the checker allowlist'
    );
  }
  const hash = crypto.createHash('sha256');
  for (const relativePath of expectedPaths) {
    hash.update(relativePath);
    hash.update('\0');
    const content = sourceContents.get(relativePath);
    if (relativePath === 'package.json') {
      // Release Please updates the package version without changing screenshots.
      // Every other package metadata field still participates in provenance.
      const packageMetadata = JSON.parse(content.toString('utf8'));
      delete packageMetadata.version;
      hash.update(JSON.stringify(packageMetadata));
    } else {
      // Fingerprint canonical text, not Windows CRLF vs Unix LF checkout bytes.
      hash.update(content.toString('utf8').replace(/\r\n/gu, '\n'));
    }
    hash.update('\0');
  }
  return hash.digest('hex');
}

function assertSection(markdown, heading) {
  if (!markdown.includes('\n## ' + heading + '\n')) {
    fail('MARKETPLACE.md is missing "## ' + heading + '"');
  }
}
function assertPackageMetadata() {
  const packageJson = readJson('package.json');
  if (packageJson.icon !== 'assets/icon.png')
    fail('package.json icon must point to assets/icon.png');
  if (packageJson.galleryBanner?.color !== '#1a1a2e')
    fail('package.json galleryBanner.color must stay #1a1a2e');
  if (packageJson.galleryBanner?.theme !== 'dark')
    fail('package.json galleryBanner.theme must stay dark');
  if (packageJson.sponsor?.url !== 'https://github.com/sponsors/oaslananka') {
    fail('package.json sponsor.url must use github.com/sponsors/oaslananka');
  }
  if (
    packageJson.scripts?.['marketplace:check'] !==
    'node scripts/check-marketplace-assets.js'
  ) {
    fail('package.json must expose marketplace:check');
  }
  if (
    packageJson.scripts?.['marketplace:capture'] !==
    'pnpm run build && playwright test --config playwright.marketplace.config.ts'
  ) {
    fail('package.json must expose the real-host marketplace:capture flow');
  }
  if (
    typeof packageJson.baseImagesUrl !== 'string' ||
    !packageJson.baseImagesUrl.startsWith(baseImageHost)
  ) {
    fail('package.json baseImagesUrl must point to raw.githubusercontent.com');
  }
  const packageScript = readText('scripts/package-extension.js');
  if (
    !packageScript.includes("'--readme-path'") ||
    !packageScript.includes("'MARKETPLACE.md'")
  ) {
    fail('extension packaging must use MARKETPLACE.md through --readme-path');
  }
}
function assertCaptureProvenance() {
  const contract = readJson('scripts/marketplace-capture-sources.json');
  const manifest = readJson('assets/screenshots/capture-manifest.json');
  if (contract.version !== 5 || !Array.isArray(contract.sources)) {
    fail('marketplace capture source contract is invalid');
  }
  for (const source of contract.sources) assertFile(source);
  if (manifest.schemaVersion !== 1)
    fail('capture manifest schemaVersion must be 1');
  if (manifest.captureMode !== 'real-vscode-extension-host') {
    fail(
      'marketplace screenshots must come from the real VS Code extension host'
    );
  }
  if (manifest.viewport?.width !== 1280 || manifest.viewport?.height !== 720) {
    fail('capture manifest viewport must be 1280x720');
  }
  if (manifest.theme !== 'Default Dark Modern')
    fail('capture manifest theme drifted');
  if (
    manifest.fixture !== 'test/fixtures/benchmark_projects/pass_i2c_sensor_hub'
  ) {
    fail('capture manifest must use the sanitized marketplace fixture');
  }
  if (manifest.sourceContractVersion !== contract.version)
    fail('capture manifest source contract version is stale');
  if (manifest.sourceFingerprint !== hashFiles(contract.sources)) {
    fail(
      'marketplace screenshots are stale: capture source fingerprint changed; rerun marketplace:capture'
    );
  }
  if (
    typeof manifest.kicadVersion !== 'string' ||
    manifest.kicadVersion === 'unknown'
  ) {
    fail('capture manifest must record the KiCad CLI version');
  }
  const currentFingerprints = screenshotFingerprints();
  for (const screenshot of capturedScreenshots) {
    assertPng(screenshot, 1280, 720);
    const fileName = path.basename(screenshot);
    const expected = manifest.screenshots?.[fileName];
    const actual = currentFingerprints[fileName];
    if (expected !== actual) {
      fail(
        screenshot +
          ' does not match capture-manifest.json; rerun marketplace:capture'
      );
    }
  }
}
function assertNoSyntheticProductAssets() {
  if (fs.existsSync('scripts/generate_screenshots.py')) {
    fail('legacy synthetic screenshot generator must not exist');
  }
  const obsoletePresence = new Map([
    [
      'assets/marketplace/core-workflow.gif',
      fs.existsSync('assets/marketplace/core-workflow.gif')
    ],
    [
      'assets/screenshots/ai-assistant.png',
      fs.existsSync('assets/screenshots/ai-assistant.png')
    ],
    [
      'assets/screenshots/component-search.png',
      fs.existsSync('assets/screenshots/component-search.png')
    ],
    [
      'assets/screenshots/git-diff.png',
      fs.existsSync('assets/screenshots/git-diff.png')
    ],
    [
      'assets/screenshots/quality-gates.png',
      fs.existsSync('assets/screenshots/quality-gates.png')
    ]
  ]);
  for (const [relativePath, exists] of obsoletePresence) {
    if (exists) {
      fail(
        'obsolete synthetic marketplace asset must be removed: ' + relativePath
      );
    }
  }
  const iconGenerator = readText('scripts/generate-icon.js');
  if (
    /screenshotsDir|createScreenshot|createQualityGatesScreenshot|assets\/screenshots/u.test(
      iconGenerator
    )
  ) {
    fail('generate-icon.js must not generate product screenshots');
  }
}
function assertMarketplacePublicLinks(marketplace) {
  const mandatoryLinks = [
    ['GitHub Sponsors', 'https://github.com/sponsors/oaslananka'],
    ['Buy Me a Coffee', 'https://www.buymeacoffee.com/oaslananka'],
    [
      'Support',
      'https://github.com/oaslananka/kicad-studio-kit/blob/main/SUPPORT.md'
    ],
    ['GitHub Issues', 'https://github.com/oaslananka/kicad-studio-kit/issues']
  ];
  for (const [label, url] of mandatoryLinks) {
    if (!marketplace.includes('](' + url + ')')) {
      fail('MARKETPLACE.md is missing ' + label + ' link');
    }
  }
}
function assertPublishedVersionClaim(marketplace, expectedVersion) {
  const publishedVersion = marketplace.match(
    /\b(?:published\s+(?:extension|VSIX)|currently\s+distributed\s+VSIX)\s+(?:(?:is|version)\s+)?v?(\d+\.\d+\.\d+)\b/iu
  )?.[1];
  if (publishedVersion && publishedVersion !== expectedVersion) {
    fail(
      'MARKETPLACE.md contains an obsolete published version claim: ' +
        publishedVersion
    );
  }
}
function assertMarketplaceMarkdown() {
  const packageJson = readJson('package.json');
  const marketplace = readText('MARKETPLACE.md');
  const repoReadme = readText('README.md');
  const baseImagesUrl = packageJson.baseImagesUrl.replace(/\/$/u, '');
  for (const heading of [
    'Quick Start',
    'What You Get',
    'Real Product Captures',
    'Requirements and Compatibility',
    'Privacy and Network Access',
    'License and Support',
    'Sponsor Development'
  ]) {
    assertSection(marketplace, heading);
  }
  for (const forbidden of [
    'core-workflow.gif',
    'ai-assistant.png',
    'quality-gates.png',
    'component-search.png',
    'git-diff.png',
    'Marketplace Dry Run',
    'Local Development',
    'img.shields.io',
    '/actions/workflows/'
  ]) {
    if (marketplace.includes(forbidden)) {
      fail(
        'MARKETPLACE.md contains repo-maintainer or synthetic content: ' +
          forbidden
      );
    }
  }
  assertMarketplacePublicLinks(marketplace);
  if (/(?:currently distributed VSIX|2025-11-25)/iu.test(marketplace)) {
    fail('MARKETPLACE.md contains an obsolete published version claim');
  }
  assertPublishedVersionClaim(marketplace, packageJson.version);
  for (const screenshot of listingScreenshots) {
    const target = baseImagesUrl + '/' + screenshot;
    if (!marketplace.includes(target)) {
      fail('MARKETPLACE.md is missing real screenshot: ' + screenshot);
    }
  }
  const imagePattern = /!\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/gu;
  let productImageCount = 0;
  for (const match of marketplace.matchAll(imagePattern)) {
    const target = match[1];
    if (!target?.startsWith(baseImagesUrl + '/')) {
      fail(
        'MARKETPLACE.md images must use package.json baseImagesUrl: ' + target
      );
    }
    const relative = target.slice((baseImagesUrl + '/').length);
    assertFile(relative);
    productImageCount += 1;
  }
  if (productImageCount !== listingScreenshots.length) {
    fail(
      'MARKETPLACE.md must contain exactly ' +
        listingScreenshots.length +
        ' authentic product screenshots; found ' +
        productImageCount
    );
  }
  if (/<details|<summary|<script|<style|<iframe/iu.test(marketplace)) {
    fail('MARKETPLACE.md uses unsupported Marketplace HTML');
  }
  if (
    repoReadme.includes('core-workflow.gif') ||
    repoReadme.includes('ai-assistant.png') ||
    repoReadme.includes('quality-gates.png')
  ) {
    fail('README.md still references removed synthetic marketplace media');
  }
}
function assertBrandAssets() {
  for (const asset of requiredSvgAssets) assertSvg(asset);
  assertPng('assets/marketplace/icon-128.png', 128, 128);
  assertPng('assets/marketplace/icon-256.png', 256, 256);
  assertPng('assets/marketplace/hero.png', 1280, 520);
}
function runMarketplaceCheck() {
  const previousCwd = process.cwd();
  process.chdir(root);
  try {
    assertPackageMetadata();
    assertBrandAssets();
    assertCaptureProvenance();
    assertNoSyntheticProductAssets();
    assertMarketplaceMarkdown();
    return 'Marketplace check passed: 5 listing screenshots, 6 provenance-tracked captures, dedicated Marketplace copy, and no synthetic product UI.';
  } finally {
    process.chdir(previousCwd);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  console.log(runMarketplaceCheck());
}

module.exports = { runMarketplaceCheck };
