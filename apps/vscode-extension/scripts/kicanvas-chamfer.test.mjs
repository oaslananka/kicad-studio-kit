import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { URL } from 'node:url';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const contour = require('./kicanvas-chamfer.js');
const { prepareBundle } = require('./bundle-kicanvas.js');
const allCorners = {
  top_left: true,
  top_right: true,
  bottom_left: true,
  bottom_right: true
};
const base = { size: { x: 4, y: 4 }, chamfer_ratio: 0.25, chamfer: allCorners };

test('chamfer geometry preserves cuts, ordinary corners and touching vertices', () => {
  assert.deepEqual(contour(base), [
    [-2, -1],
    [-1, -2],
    [1, -2],
    [2, -1],
    [2, 1],
    [1, 2],
    [-1, 2],
    [-2, 1]
  ]);
  assert.deepEqual(contour({ ...base, chamfer_ratio: 0.5 }), [
    [-2, 0],
    [0, -2],
    [2, 0],
    [0, 2]
  ]);
  assert.deepEqual(contour({ ...base, chamfer: { top_left: true } }), [
    [-2, -1],
    [-1, -2],
    [2, -2],
    [2, 2],
    [-2, 2]
  ]);
  const mixed = contour({
    ...base,
    roundrect_rratio: 0.25,
    chamfer: { ...allCorners, bottom_left: false }
  });
  assert.deepEqual(mixed.slice(0, 6), contour(base).slice(0, 6));
  for (const [x, y] of mixed.slice(6))
    assert.ok(Math.abs(Math.hypot(x + 1, y - 1) - 1) < 1e-10);
  const large = contour({
    ...base,
    size: { x: 1e9, y: 1e9 },
    chamfer: { top_left: true },
    roundrect_rratio: 0.5
  });
  assert.ok(large.length > 4 && large.length <= 197);
  assert.ok(large.every((p) => p.every(Number.isFinite)));
});

test('unsupported or degenerate input stays on the existing painter path', () => {
  for (const ratio of [0, -0.1, 0.51, Infinity, NaN])
    assert.equal(contour({ ...base, chamfer_ratio: ratio }), null);
  for (const size of [
    { x: 0, y: 4 },
    { x: Infinity, y: 4 },
    { x: 4, y: Infinity },
    { x: 4, y: -1 }
  ])
    assert.equal(contour({ ...base, size }), null);
  assert.equal(contour({ ...base, chamfer: undefined }), null);
  assert.equal(contour({ ...base, chamfer: {} }), null);
  assert.equal(contour({ ...base, roundrect_rratio: NaN }), null);
});

test('bundle verifier rejects drift, and reapplication is deterministic', (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-chamfer-'));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const media = path.join(root, 'media/kicanvas');
  fs.mkdirSync(media, { recursive: true });
  const bundle = path.join(media, 'kicanvas.js');
  const notice = path.join(media, 'NOTICE.txt');
  const original = fs.readFileSync(
    new URL('../media/kicanvas/kicanvas.js', import.meta.url),
    'utf8'
  );
  const run = (...args) => prepareBundle(root, ...args);
  const reject = (message, ...args) =>
    assert.throws(() => run(...args), message);
  reject(/Missing committed KiCanvas bundle/u);
  fs.writeFileSync(bundle, 'tiny');
  reject(/unexpectedly small/u);
  fs.writeFileSync(bundle, original);
  reject(/Missing KiCanvas NOTICE/u);
  fs.writeFileSync(notice, 'test notice');
  run();
  run(true);
  assert.equal(fs.readFileSync(bundle, 'utf8'), original);
  fs.writeFileSync(
    bundle,
    original.replace('/* studio-kit: end chamfer patch */', '/* incomplete */')
  );
  reject(/Incomplete KiCanvas chamfer patch/u);
  const stale = original.replace(
    'function studioChamferContour(pad)',
    'function staleContour(pad)'
  );
  assert.notEqual(stale, original);
  fs.writeFileSync(bundle, stale);
  reject(/chamfer patch is stale/u);
  run(true);
  assert.equal(fs.readFileSync(bundle, 'utf8'), original);
  const marker = 'case"roundrect":case"trapezoid":{if(r.shape==="roundrect")';
  assert.ok(original.includes(marker));
  fs.writeFileSync(bundle, original.replace(marker, 'broken-painter-hook'));
  reject(/Unexpected KiCanvas painter hook/u, true);
  const tampered = original + '\n// test drift\n';
  fs.writeFileSync(bundle, tampered);
  reject(/Unexpected KiCanvas base digest/u, true);
  assert.equal(fs.readFileSync(bundle, 'utf8'), tampered);
});
