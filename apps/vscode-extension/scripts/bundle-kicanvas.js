#!/usr/bin/env node

const fs = require('node:fs');
const { createHash } = require('node:crypto');
const studioChamferContour = require('./kicanvas-chamfer');
const path = require('node:path');

// The original committed artifact predates a recorded upstream revision.
// Verify its exact bytes and one unique painter hook instead of guessing
// a source revision or silently patching a different upstream bundle.
const baseSha256 =
  'c96f9c2f71bfccd7a1eb76e33a9947691b7ed6cd23c00282610840cbb207d27b';
const start = '/* studio-kit: chamfer patch #1082 */\n';
const end = '\n/* studio-kit: end chamfer patch */\n';
const hook =
  'case"roundrect":case"trapezoid":{let _=Math.min(r.size.x,r.size.y)*(r.roundrect_rratio??0)';
const patchedHook =
  'case"roundrect":case"trapezoid":{if(r.shape==="roundrect"){const contour=studioChamferContour(r);if(contour){this.gfx.polygon(new J(contour.map(([x,y])=>new d(x,y)),i));break}}let _=Math.min(r.size.x,r.size.y)*(r.roundrect_rratio??0)';

// Complete the increasing-angle polyline before reversing it (#1090).
const arcHook =
  'let i;this.direction==="counter-clockwise"?(e.reverse(),i=t):i=r;let n=new d(this.center.x+Math.cos(i)*this.radius,this.center.y+Math.sin(i)*this.radius);return n.equals(e[e.length-1])||e.push(n),e';
const patchedArcHook =
  'let n=new d(this.center.x+Math.cos(r)*this.radius,this.center.y+Math.sin(r)*this.radius);return n.equals(e[e.length-1])||e.push(n),this.direction==="counter-clockwise"&&e.reverse(),e';

function replaceOnce(source, oldText, newText) {
  const index = source.indexOf(oldText);
  if (index < 0 || source.includes(oldText, index + oldText.length)) {
    throw new Error(
      'Unexpected KiCanvas painter hook; review the vendor patch.'
    );
  }
  return (
    source.slice(0, index) + newText + source.slice(index + oldText.length)
  );
}

function prepareBundle(apply = false) {
  const minimumBundleBytes = 50 * 1024;

  if (!fs.existsSync('media/kicanvas/kicanvas.js')) {
    throw new Error(
      'Missing committed KiCanvas bundle at media/kicanvas/kicanvas.js.'
    );
  }

  const stat = fs.statSync('media/kicanvas/kicanvas.js');
  if (stat.size < minimumBundleBytes) {
    throw new Error(
      `KiCanvas bundle is unexpectedly small: ${stat.size} bytes.`
    );
  }

  if (!fs.existsSync('media/kicanvas/NOTICE.txt')) {
    throw new Error('Missing KiCanvas NOTICE file.');
  }

  const current = fs.readFileSync('media/kicanvas/kicanvas.js', 'utf8');
  let base = current;
  if (current.startsWith(start)) {
    const boundary = current.indexOf(end, start.length);
    if (boundary < 0) throw new Error('Incomplete KiCanvas chamfer patch.');
    base = replaceOnce(current.slice(boundary + end.length), patchedHook, hook);
  }
  if (base.includes(patchedArcHook)) {
    base = replaceOnce(base, patchedArcHook, arcHook);
  }
  if (createHash('sha256').update(base).digest('hex') !== baseSha256) {
    throw new Error(
      'Unexpected KiCanvas base digest; review the vendor patch.'
    );
  }
  const expected =
    start +
    studioChamferContour.toString() +
    end +
    replaceOnce(replaceOnce(base, hook, patchedHook), arcHook, patchedArcHook);
  if (apply) {
    fs.writeFileSync('media/kicanvas/kicanvas.js', expected);
  } else if (current !== expected) {
    throw new Error(
      'KiCanvas vendor patch is stale; run bundle-kicanvas.js --apply and review the diff.'
    );
  }
}

module.exports = { prepareBundle };

// The CLI always operates on its own checkout, not a caller-supplied path.
if (require.main?.filename === __filename) {
  process.chdir(path.resolve(__dirname, '..'));
  prepareBundle(process.argv.includes('--apply'));
}
