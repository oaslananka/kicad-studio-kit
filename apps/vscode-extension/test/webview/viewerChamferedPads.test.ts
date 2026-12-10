import { expect, test } from '@playwright/test';
import { PNG } from 'pngjs';
import {
  createViewerHtml,
  dataUri,
  installVsCodeApiMock,
  readAsset,
  withVsCodeApiPrelude
} from './webviewTestHarness';

test('real KiCanvas cuts the requested corners of rotated front and back pads', async ({
  page
}) => {
  await installVsCodeApiMock(page);
  const layers = ['F.Cu', 'B.Cu', 'Edge.Cuts'].map((name) => ({
    name,
    kind: 'signal',
    visible: true
  }));
  // The large pads occupy enough pixels to sample well inside each corner.
  // All are SMD; no drill or text overlaps the geometric witnesses.
  const source = `(kicad_pcb (version 20250314) (generator "kicad")
    (general (thickness 1.6)) (paper "A4")
    (layers (0 "F.Cu" signal) (31 "B.Cu" signal) (44 "Edge.Cuts" user))
    (setup (pad_to_mask_clearance 0))
    (gr_rect (start 90 90) (end 130 120) (stroke (width 0.05) (type default)) (fill none) (layer "Edge.Cuts"))
    (footprint "Test:Front" (layer "F.Cu") (at 100 100 90)
      (pad "" smd roundrect (at 0 0 90) (size 8 6) (layers "F.Cu")
        (roundrect_rratio 0.15) (chamfer_ratio 0.4) (chamfer top_left bottom_right)))
    (footprint "Test:Back" (layer "B.Cu") (at 120 110 270)
      (pad "" smd roundrect (at 0 0 270) (size 8 6) (layers "B.Cu")
        (roundrect_rratio 0.15) (chamfer_ratio 0.4) (chamfer top_right bottom_left)))
  )`;
  const html = createViewerHtml({
    fileName: 'chamfered-pads.kicad_pcb',
    fileType: 'board',
    base64: Buffer.from(source).toString('base64'),
    metadata: { layers },
    restoreState: {
      zoom: 1,
      grid: false,
      theme: 'kicad',
      toolsPanelCollapsed: false
    },
    kicanvasUri: dataUri(
      'text/javascript',
      readAsset('media/kicanvas/kicanvas.js')
    )
  });
  await page.route('https://studio-test.example/**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: withVsCodeApiPrelude(html)
    })
  );
  await page.goto('https://studio-test.example/viewer');
  await expect(page.locator('#viewer-status')).toContainText(
    'Interactive renderer loaded',
    { timeout: 30000 }
  );
  for (const [layer, center, degrees, corners] of [
    [
      'F.Cu',
      [100, 100],
      90,
      [
        [-3.4, -2.4],
        [3.4, 2.4],
        [3.4, -2.4],
        [-3.4, 2.4]
      ]
    ],
    [
      'B.Cu',
      [120, 110],
      270,
      [
        [3.4, -2.4],
        [-3.4, 2.4],
        [-3.4, -2.4],
        [3.4, 2.4]
      ]
    ]
  ] as const) {
    await page
      .getByRole('button', { name: 'Focus ' + layer, exact: true })
      .click();
    if (layer === 'F.Cu') await page.locator('#layer-solo-btn').click();
    await expect(page.locator('#layer-hint')).toContainText('Solo: ' + layer);
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        )
    );
    const positions = await page.evaluate(
      ({ center, degrees, corners }) => {
        const embed = document.querySelector('kicanvas-embed') as any;
        const renderer =
          embed?.viewer ||
          embed?.shadowRoot?.querySelector('kc-board-app')?.viewer;
        const camera = renderer.viewport.camera;
        const canvas = embed.shadowRoot
          .querySelector('kc-board-app')
          .shadowRoot.querySelector('kc-board-viewer')
          .shadowRoot.querySelector('canvas');
        const bounds = canvas.getBoundingClientRect();
        const mount = document
          .querySelector('#viewer-mount')!
          .getBoundingClientRect();
        const angle = (degrees * Math.PI) / 180;
        return [[0, 0], [0, -4.5], ...corners].map(([x, y]) => {
          const p = camera.world_to_screen({
            x: center[0] + x * Math.cos(angle) + y * Math.sin(angle),
            y: center[1] - x * Math.sin(angle) + y * Math.cos(angle)
          });
          return [
            Math.round(p.x + bounds.left - mount.left),
            Math.round(p.y + bounds.top - mount.top)
          ];
        });
      },
      { center, degrees, corners }
    );
    const image = PNG.sync.read(
      await page.locator('#viewer-mount').screenshot()
    );
    const colors = positions.map(([x, y]) => {
      expect(x).toBeGreaterThan(1);
      expect(y).toBeGreaterThan(1);
      expect(x).toBeLessThan(image.width - 1);
      expect(y).toBeLessThan(image.height - 1);
      const index = (y! * image.width + x!) * 4;
      return Array.from(image.data.subarray(index, index + 3));
    });
    const distance = (a: number[], b: number[]) =>
      a.reduce((n, v, i) => n + Math.abs(v - b[i]!), 0);
    const [copper, background, cut1, cut2, keep1, keep2] = colors;
    console.log('CHAMFER_WITNESS', layer, positions, colors);
    expect(distance(copper!, background!)).toBeGreaterThan(50);
    expect(distance(cut1!, background!)).toBeLessThan(20);
    expect(distance(cut2!, background!)).toBeLessThan(20);
    expect(distance(keep1!, copper!)).toBeLessThan(20);
    expect(distance(keep2!, copper!)).toBeLessThan(20);
  }
});
