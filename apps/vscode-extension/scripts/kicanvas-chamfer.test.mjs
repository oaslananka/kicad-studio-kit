import assert from 'node:assert/strict';
import fs from 'node:fs';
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
  const original = fs.readFileSync(
    'apps/vscode-extension/media/kicanvas/kicanvas.js',
    'utf8'
  );
  let current;
  let notice = false;
  const exists = fs.existsSync.bind(fs);
  const stat = fs.statSync.bind(fs);
  const read = fs.readFileSync.bind(fs);
  context.mock.method(fs, 'existsSync', (file) => {
    if (file === 'media/kicanvas/kicanvas.js') return current !== undefined;
    if (file === 'media/kicanvas/NOTICE.txt') return notice;
    return exists(file);
  });
  context.mock.method(fs, 'statSync', (file, ...args) => {
    if (file === 'media/kicanvas/kicanvas.js')
      return { size: Buffer.byteLength(current) };
    return stat(file, ...args);
  });
  context.mock.method(fs, 'readFileSync', (file, ...args) => {
    if (file === 'media/kicanvas/kicanvas.js') return current;
    return read(file, ...args);
  });
  const writes = context.mock.method(fs, 'writeFileSync', (file, value) => {
    assert.equal(file, 'media/kicanvas/kicanvas.js');
    current = value;
  });
  const reject = (message, apply = false) => {
    const before = current;
    const count = writes.mock.callCount();
    assert.throws(() => prepareBundle(apply), message);
    assert.equal(current, before);
    assert.equal(writes.mock.callCount(), count);
  };
  reject(/Missing committed KiCanvas bundle/u);
  current = 'tiny';
  reject(/unexpectedly small/u);
  current = original;
  reject(/Missing KiCanvas NOTICE/u);
  notice = true;
  prepareBundle();
  assert.equal(writes.mock.callCount(), 0);
  prepareBundle(true);
  assert.equal(current, original);
  current = original.replace(
    '/* studio-kit: end chamfer patch */',
    '/* incomplete */'
  );
  reject(/Incomplete KiCanvas chamfer patch/u);
  current = original.replace(
    'function studioChamferContour(pad)',
    'function staleContour(pad)'
  );
  assert.notEqual(current, original);
  reject(/vendor patch is stale/u);
  prepareBundle(true);
  assert.equal(current, original);
  // An older chamfer-only bundle is a valid migration input, but is stale
  // until the endpoint correction has also been applied.
  current = original.replace(
    'let n=new d(this.center.x+Math.cos(r)*this.radius,this.center.y+Math.sin(r)*this.radius);return n.equals(e[e.length-1])||e.push(n),this.direction==="counter-clockwise"&&e.reverse(),e',
    'let i;this.direction==="counter-clockwise"?(e.reverse(),i=t):i=r;let n=new d(this.center.x+Math.cos(i)*this.radius,this.center.y+Math.sin(i)*this.radius);return n.equals(e[e.length-1])||e.push(n),e'
  );
  assert.notEqual(current, original);
  reject(/vendor patch is stale/u);
  prepareBundle(true);
  assert.equal(current, original);
  current = original.replace(
    'let n=new d(this.center.x+Math.cos(r)*this.radius,this.center.y+Math.sin(r)*this.radius);return n.equals(e[e.length-1])||e.push(n),this.direction==="counter-clockwise"&&e.reverse(),e',
    'broken-arc-hook'
  );
  reject(/Unexpected KiCanvas base digest/u, true);
  current = original;
  const marker = 'case"roundrect":case"trapezoid":{if(r.shape==="roundrect")';
  assert.ok(original.includes(marker));
  current = original.replace(marker, 'broken-painter-hook');
  reject(/Unexpected KiCanvas painter hook/u, true);
  current = original + '\n// test drift\n';
  reject(/Unexpected KiCanvas base digest/u, true);
});
