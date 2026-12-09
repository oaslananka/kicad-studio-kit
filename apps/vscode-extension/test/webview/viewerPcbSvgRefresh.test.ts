import { expect, test } from '@playwright/test';
import {
  countMessages,
  installVsCodeApiMock,
  readFixtureBase64,
  setViewerContent
} from './webviewTestHarness';

const svg =
  '<svg xmlns="http://www.w3.org/2000/svg" width="297" height="210" viewBox="0 0 297 210"><rect width="297" height="210" fill="white"/><text id="revision-marker" x="20" y="20">INITIAL</text></svg>';

test('refreshes a bounded composite PCB plot without remounting KiCanvas and keeps the last good plot', async ({
  page
}) => {
  await installVsCodeApiMock(page, svg);
  // Exercise a source larger than the interactive retained-frame limit.
  const base64 = Buffer.concat([
    Buffer.from(readFixtureBase64('sample.kicad_pcb'), 'base64'),
    Buffer.alloc(2 * 1024 * 1024, 32)
  ]).toString('base64');
  await setViewerContent(
    page,
    {
      fileName: 'sample.kicad_pcb',
      fileType: 'board',
      base64,
      metadata: { layers: [{ name: 'F.Cu', kind: 'signal', visible: true }] }
    },
    { surface: 'none' }
  );
  await expect(page.locator('#viewer-engine-badge')).toHaveText(
    'CLI SVG fallback',
    { timeout: 15000 }
  );
  await page.locator('#fit-btn').click();
  for (let index = 0; index < 3; index++) {
    await page.locator('#zoom-in-btn').click();
  }
  const zoom = await page.locator('#zoom-level').textContent();
  const beforePan = await page.locator('#svg-fallback-view').evaluate((el) => {
    el.scrollLeft = 50;
    el.scrollTop = 60;
    return { left: el.scrollLeft, top: el.scrollTop };
  });
  expect(beforePan.left + beforePan.top).toBeGreaterThan(0);
  await page.evaluate(
    ({ encoded, plot }) => {
      const messages = (window as any).__vscodeMessages as Array<any>;
      const originalPush = messages.push.bind(messages);
      let requests = 0;
      messages.push = (...entries) => {
        for (const entry of entries) {
          if (entry.type !== 'requestSvgFallback') continue;
          requests += 1;
          const marker = requests === 1 ? 'OBSOLETE' : 'LATEST';
          const response =
            requests === 3
              ? {
                  type: 'svgFallback',
                  payload: {
                    requestId: entry.payload.requestId,
                    svg: '<invalid />'
                  }
                }
              : requests === 4
                ? {
                    type: 'svgFallbackUnavailable',
                    payload: { requestId: entry.payload.requestId }
                  }
                : {
                    type: 'svgFallback',
                    payload: {
                      requestId: entry.payload.requestId,
                      svg:
                        requests === 5
                          ? ' '.repeat(4 * 1024 * 1024 + 1)
                          : plot.replace(
                              'INITIAL',
                              requests === 6 ? 'RECOVERED' : marker
                            )
                    }
                  };
          if (requests === 1) {
            // Deliberately deliver the superseded request after the latest.
            setTimeout(() => {
              window.dispatchEvent(
                new MessageEvent('message', { data: response })
              );
              requestAnimationFrame(() =>
                requestAnimationFrame(() => {
                  mount.setAttribute('data-qa-late-response', 'sent');
                })
              );
            }, 200);
          } else {
            queueMicrotask(() =>
              window.dispatchEvent(
                new MessageEvent('message', { data: response })
              )
            );
          }
        }
        return originalPush(...entries);
      };
      const mount = document.getElementById('viewer-mount')!;
      const observer = new MutationObserver(() => {
        if (
          !mount.querySelector('#svg-fallback-view') ||
          mount.classList.contains('is-hidden') ||
          mount.querySelector('kicanvas-embed')
        ) {
          observer.disconnect();
          mount.setAttribute('data-qa-blank', 'true');
        }
      });
      observer.observe(mount, {
        childList: true,
        subtree: true,
        attributes: true
      });
      const payload = {
        base64: encoded,
        metadata: { layers: [{ name: 'B.Cu', kind: 'signal', visible: true }] }
      };
      window.dispatchEvent(
        new MessageEvent('message', { data: { type: 'refresh', payload } })
      );
      window.dispatchEvent(
        new MessageEvent('message', { data: { type: 'refresh', payload } })
      );
    },
    { encoded: base64, plot: svg }
  );
  await expect(page.locator('#svg-fallback-view #revision-marker')).toHaveText(
    'LATEST',
    { timeout: 15000 }
  );
  await expect(page.locator('#layer-list')).toContainText('B.Cu');
  await expect(page.locator('#layer-list')).not.toContainText('F.Cu');
  await expect(page.locator('#viewer-mount')).toHaveAttribute(
    'data-qa-late-response',
    'sent'
  );
  await expect(page.locator('#svg-fallback-view #revision-marker')).toHaveText(
    'LATEST'
  );
  await expect(page.locator('#zoom-level')).toHaveText(zoom || '');
  await expect
    .poll(async () => {
      const pan = await page.locator('#svg-fallback-view').evaluate((el) => ({
        left: el.scrollLeft,
        top: el.scrollTop
      }));
      return Math.max(
        Math.abs(pan.left - beforePan.left),
        Math.abs(pan.top - beforePan.top)
      );
    })
    .toBeLessThanOrEqual(3);
  await expect(page.locator('#viewer-mount')).not.toHaveAttribute(
    'data-qa-blank',
    'true'
  );
  await page.evaluate(
    (encoded) =>
      window.dispatchEvent(
        new MessageEvent('message', {
          data: { type: 'refresh', payload: { base64: encoded } }
        })
      ),
    base64
  );
  await expect(page.locator('#viewer-status')).toContainText('stale');
  await expect(page.locator('#svg-fallback-view #revision-marker')).toHaveText(
    'LATEST'
  );
  await expect(page.locator('#zoom-level')).toHaveText(zoom || '');
  await expect(page.locator('#viewer-mount')).not.toHaveAttribute(
    'data-qa-blank',
    'true'
  );
  await expect.poll(() => countMessages(page, 'requestSvgFallback')).toBe(4);
  for (const expectedCount of [5, 6]) {
    await page.evaluate(
      (encoded) =>
        window.dispatchEvent(
          new MessageEvent('message', {
            data: { type: 'refresh', payload: { base64: encoded } }
          })
        ),
      base64
    );
    await expect
      .poll(() => countMessages(page, 'requestSvgFallback'))
      .toBe(expectedCount);
    await expect(page.locator('#viewer-status')).toContainText('stale');
    await expect(
      page.locator('#svg-fallback-view #revision-marker')
    ).toHaveText('LATEST');
  }
  await expect(page.locator('#viewer-mount')).not.toHaveAttribute(
    'data-qa-blank',
    'true'
  );

  await page.locator('#side-panel-toggle').click();
  await page.getByRole('button', { name: 'Retry KiCanvas' }).click();
  await expect.poll(() => countMessages(page, 'requestRefresh')).toBe(1);
  // The host must supply a fresh source before the interactive retry starts.
  await expect(page.locator('#svg-fallback-view #revision-marker')).toHaveText(
    'LATEST'
  );
  await page.evaluate(
    (encoded) =>
      window.dispatchEvent(
        new MessageEvent('message', {
          data: { type: 'refresh', payload: { base64: encoded } }
        })
      ),
    base64
  );
  await expect(page.locator('#svg-fallback-view #revision-marker')).toHaveText(
    'RECOVERED'
  );
  await expect(page.locator('#viewer-mount')).toHaveAttribute(
    'data-qa-blank',
    'true'
  );
  await expect.poll(() => countMessages(page, 'requestSvgFallback')).toBe(7);
});

test('does not treat an explicit native copper layer as a composite PCB fallback', async ({
  page
}) => {
  const base64 = readFixtureBase64('sample.kicad_pcb');
  const metadata = {
    layers: [{ name: 'F.Cu', kind: 'signal', visible: true }]
  };
  await installVsCodeApiMock(page, svg);
  await setViewerContent(page, {
    fileName: 'sample.kicad_pcb',
    fileType: 'board',
    base64,
    metadata
  });
  await expect(page.locator('#viewer-status')).toHaveText(
    'Interactive renderer loaded: sample.kicad_pcb'
  );
  await page.locator('#side-panel-toggle').click();
  await page.getByRole('button', { name: 'Inspect native layer' }).click();
  await expect
    .poll(() => countMessages(page, 'requestNativeInnerLayer'))
    .toBe(1);
  await page.evaluate((plot) => {
    const messages = (window as any).__vscodeMessages as Array<any>;
    const request = messages.findLast(
      (entry) => entry.type === 'requestNativeInnerLayer'
    );
    window.dispatchEvent(
      new MessageEvent('message', {
        data: {
          type: 'nativeInnerLayerSvg',
          payload: { requestId: request.payload.requestId, svg: plot }
        }
      })
    );
  }, svg);
  await expect(page.locator('#viewer-status')).toContainText(
    'Native KiCad F.Cu plot'
  );
  await expect(
    page.getByRole('button', { name: 'Retry KiCanvas' })
  ).toBeHidden();
  await page.evaluate(
    ({ encoded, layers }) =>
      window.dispatchEvent(
        new MessageEvent('message', {
          data: {
            type: 'refresh',
            payload: { base64: encoded, metadata: layers }
          }
        })
      ),
    { encoded: base64, layers: metadata }
  );
  await expect(page.locator('#viewer-status')).toHaveText(
    'Interactive renderer loaded: sample.kicad_pcb'
  );
  await expect.poll(() => countMessages(page, 'requestSvgFallback')).toBe(0);
  await expect(
    page.getByRole('button', { name: 'Retry KiCanvas' })
  ).toBeHidden();
});
