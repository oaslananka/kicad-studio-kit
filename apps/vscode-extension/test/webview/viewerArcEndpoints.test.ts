import { test, expect } from '@playwright/test';
import { PNG } from 'pngjs';
import {
  createViewerHtml,
  dataUri,
  installVsCodeApiMock,
  readAsset,
  withVsCodeApiPrelude
} from './webviewTestHarness';
test('real KiCanvas preserves the counter-clockwise copper arc start', async ({
  page
}) => {
  // Native KiCad's inside polygon contains the endpoint and midpoint
  // witnesses and excludes the background control (issue #1090).
  const source = Buffer.from(
    `(kicad_pcb (version 20250314) (generator "kicad")
(general (thickness 1.6)) (paper "A4")
(layers (0 "F.Cu" signal) (31 "B.Cu" signal) (44 "Edge.Cuts" user))
(setup (pad_to_mask_clearance 0))
(gr_rect (start 121.9 37.7) (end 123.7 38.9) (stroke (width 0.01) (type default)) (fill none) (layer "Edge.Cuts"))
(arc (start 122.427348 38.215287) (mid 122.791508 38.366127) (end 123.155668 38.215287) (width 0.13) (layer "B.Cu") (net 0) (uuid "f47a14f4-c985-4bbc-8d28-67eacf65a4e6"))
)`
  ).toString('base64');
  const points = [
    [122.39906372875254, 38.18700272875253],
    [122.791508, 38.366127],
    [122.227348, 38.015287]
  ];
  const bundle = readAsset('media/kicanvas/kicanvas.js');
  const html = createViewerHtml({
    fileName: 'arc-witness.kicad_pcb',
    fileType: 'board',
    base64: source,
    metadata: {
      layers: ['F.Cu', 'B.Cu', 'Edge.Cuts'].map((name) => ({
        name,
        kind: 'signal',
        visible: true
      }))
    },
    restoreState: {
      zoom: 1,
      grid: false,
      theme: 'kicad',
      toolsPanelCollapsed: false
    },
    kicanvasUri: dataUri('text/javascript', bundle)
  });
  await installVsCodeApiMock(page);
  await page.route('https://studio-test.example/**', (r) =>
    r.fulfill({
      status: 200,
      contentType: 'text/html',
      body: withVsCodeApiPrelude(html)
    })
  );
  await page.goto('https://studio-test.example/viewer');
  await expect(page.locator('#viewer-status')).toContainText(
    'Interactive renderer loaded',
    { timeout: 45000 }
  );
  await page.getByRole('button', { name: 'Focus B.Cu', exact: true }).click();
  await page.locator('#layer-solo-btn').click();
  await page.locator('#side-panel-toggle').click();
  await page.locator('#fit-btn').click();
  await page.evaluate(
    () =>
      new Promise<void>((r) =>
        requestAnimationFrame(() => requestAnimationFrame(() => r()))
      )
  );
  const positions = await page.evaluate((points) => {
    const embed = document.querySelector('kicanvas-embed') as any;
    const app = embed.shadowRoot.querySelector('kc-board-app');
    const renderer = embed.viewer || app.viewer;
    const canvas = app.shadowRoot
      .querySelector('kc-board-viewer')
      .shadowRoot.querySelector('canvas');
    const b = canvas.getBoundingClientRect(),
      m = document.querySelector('#viewer-mount')!.getBoundingClientRect();
    return points.map(([x, y]) => {
      const p = renderer.viewport.camera.world_to_screen({ x: x!, y: y! });
      return [
        Math.round(p.x + b.left - m.left),
        Math.round(p.y + b.top - m.top)
      ];
    });
  }, points);
  const image = PNG.sync.read(await page.locator('#viewer-mount').screenshot());
  const colors = positions.map(([x, y]) => {
    expect(x!).toBeGreaterThan(1);
    expect(y!).toBeGreaterThan(1);
    expect(x!).toBeLessThan(image.width - 1);
    expect(y!).toBeLessThan(image.height - 1);
    const i = (y! * image.width + x!) * 4;
    return Array.from(image.data.subarray(i, i + 3));
  });
  const diff = (a: number[], b: number[]) =>
    a.reduce((n, v, i) => n + Math.abs(v - b[i]!), 0);
  const [witness, copper, bg] = colors;
  console.log('ARC_ENDPOINT_WITNESS', positions, colors);
  expect(diff(copper!, bg!)).toBeGreaterThan(50);
  expect(diff(witness!, copper!)).toBeLessThan(20);
});
