import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const { runMarketplaceCheck } = require('./check-marketplace-assets.js');
const originalReadFileSync = fs.readFileSync.bind(fs);
const originalExistsSync = fs.existsSync.bind(fs);

test('#710 marketplace checker validates the live repository contract', () => {
  assert.match(
    runMarketplaceCheck(),
    /5 listing screenshots, 6 provenance-tracked captures/iu
  );
});

test('#710 marketplace checker rejects package metadata drift', (context) => {
  mockTextFile(context, 'package.json', (original) => {
    const value = JSON.parse(original);
    value.icon = 'assets/wrong-icon.png';
    return JSON.stringify(value, null, 2) + '\n';
  });
  assert.throws(runMarketplaceCheck, /icon must point to assets\/icon\.png/iu);
});

test('#726 marketplace provenance ignores release-only version bumps', (context) => {
  mockTextFile(context, 'package.json', (original) => {
    const metadata = JSON.parse(original);
    metadata.version = '99.88.77';
    return JSON.stringify(metadata, null, 2) + '\n';
  });
  assert.match(
    runMarketplaceCheck(),
    /5 listing screenshots, 6 provenance-tracked captures/iu
  );
});

test('#726 marketplace provenance detects other package metadata drift', (context) => {
  mockTextFile(context, 'package.json', (original) => {
    const metadata = JSON.parse(original);
    metadata.displayName = 'Drifted Marketplace Name';
    return JSON.stringify(metadata, null, 2) + '\n';
  });
  assert.throws(runMarketplaceCheck, /capture source fingerprint changed/iu);
});

test('#906 marketplace provenance tracks real KiCad 10 schematic fixture bytes', (context) => {
  mockTextFile(
    context,
    '../../examples/led-basic/KICAD_TEST.kicad_sch',
    (original) => original + '\n; evidence input changed\n'
  );
  assert.throws(runMarketplaceCheck, /capture source fingerprint changed/iu);
});

test('#1064 marketplace provenance tracks shared project discovery source', (context) => {
  mockTextFile(
    context,
    'src/workspace/projectDiscovery.ts',
    (original) => original + '\n// discovery source changed\n'
  );
  assert.throws(runMarketplaceCheck, /capture source fingerprint changed/iu);
});

test('#1082 marketplace provenance tracks the actual KiCanvas bundle', (context) => {
  mockTextFile(
    context,
    'media/kicanvas/kicanvas.js',
    (original) => original + '\n// renderer source changed\n'
  );
  assert.throws(runMarketplaceCheck, /capture source fingerprint changed/iu);
});

test('#710 marketplace checker rejects stale capture schema', (context) => {
  mockTextFile(
    context,
    'assets/screenshots/capture-manifest.json',
    (original) => {
      const value = JSON.parse(original);
      value.schemaVersion = 99;
      return JSON.stringify(value, null, 2) + '\n';
    }
  );
  assert.throws(runMarketplaceCheck, /schemaVersion must be 1/iu);
});

test('#710 marketplace checker requires the current capture contract version', (context) => {
  mockTextFile(
    context,
    'scripts/marketplace-capture-sources.json',
    (original) => {
      const value = JSON.parse(original);
      value.version = 2;
      return JSON.stringify(value, null, 2) + '\n';
    }
  );
  assert.throws(runMarketplaceCheck, /capture source contract is invalid/iu);
});

test('#710 marketplace checker rejects source-contract drift', (context) => {
  mockTextFile(
    context,
    'scripts/marketplace-capture-sources.json',
    (original) => {
      const value = JSON.parse(original);
      value.sources = value.sources.slice(1);
      return JSON.stringify(value, null, 2) + '\n';
    }
  );
  assert.throws(runMarketplaceCheck, /source contract drifted/iu);
});

test('#710 marketplace checker rejects screenshot fingerprint drift', (context) => {
  mockTextFile(
    context,
    'assets/screenshots/capture-manifest.json',
    (original) => {
      const value = JSON.parse(original);
      value.screenshots['project-tree.png'] = '0'.repeat(64);
      return JSON.stringify(value, null, 2) + '\n';
    }
  );
  assert.throws(runMarketplaceCheck, /does not match capture-manifest/iu);
});

test('#710 marketplace checker rejects missing listing sections', (context) => {
  mockTextFile(context, 'MARKETPLACE.md', (original) =>
    original.replace('## Quick Start', '## Start Here')
  );
  assert.throws(runMarketplaceCheck, /missing "## Quick Start"/iu);
});

test('#710 marketplace checker rejects repository-maintainer listing content', (context) => {
  mockTextFile(
    context,
    'MARKETPLACE.md',
    (original) => original + '\n![build](https://img.shields.io/example.svg)\n'
  );
  assert.throws(runMarketplaceCheck, /repo-maintainer or synthetic content/iu);
});

test('#710 marketplace checker rejects obsolete synthetic assets', (context) => {
  context.mock.method(fs, 'existsSync', (file) =>
    String(file)
      .replaceAll('\\', '/')
      .endsWith('assets/screenshots/quality-gates.png')
      ? true
      : originalExistsSync(file)
  );
  assert.throws(runMarketplaceCheck, /obsolete synthetic marketplace asset/iu);
});

function mockTextFile(context, relativePath, mutate) {
  context.mock.method(fs, 'readFileSync', (file, options) => {
    const current = originalReadFileSync(file, options);
    const normalized = String(file).replaceAll('\\', '/');
    if (
      normalized !== relativePath &&
      !normalized.endsWith('/' + relativePath)
    ) {
      return current;
    }

    const text = Buffer.isBuffer(current)
      ? current.toString('utf8')
      : String(current);
    const next = mutate(text);
    return Buffer.isBuffer(current) ? Buffer.from(next) : next;
  });
}

test('#853 marketplace checker requires native sponsor metadata', (context) => {
  mockTextFile(context, 'package.json', (original) => {
    const metadata = JSON.parse(original);
    delete metadata.sponsor;
    return JSON.stringify(metadata, null, 2) + '\n';
  });
  assert.throws(runMarketplaceCheck, /sponsor\.url.*github\.com\/sponsors/iu);
});

test('#853 marketplace checker requires explicit sponsor and support links in listing', (context) => {
  mockTextFile(context, 'MARKETPLACE.md', (original) =>
    original.replace(
      'https://github.com/sponsors/oaslananka',
      'https://example.invalid/missing-sponsor'
    )
  );
  assert.throws(runMarketplaceCheck, /marketplace.*github sponsors/iu);
});

test('#853 marketplace checker forbids obsolete published-version claims', (context) => {
  mockTextFile(
    context,
    'MARKETPLACE.md',
    (original) =>
      original + '\nThe currently distributed VSIX v1.17.1 is supported.\n'
  );
  assert.throws(runMarketplaceCheck, /obsolete.*version/iu);
});

test('#853 marketplace checker rejects other stale published-version claims', (context) => {
  mockTextFile(
    context,
    'MARKETPLACE.md',
    (original) => original + '\nThe published extension is v0.0.0.\n'
  );
  assert.throws(runMarketplaceCheck, /obsolete published version claim/u);
});

test('#853 marketplace checker accepts a current published-version claim', (context) => {
  const version = JSON.parse(
    originalReadFileSync(require.resolve('../package.json'), 'utf8')
  ).version;
  mockTextFile(
    context,
    'MARKETPLACE.md',
    (original) => original + `\nThe published extension is v${version}.\n`
  );
  assert.doesNotThrow(runMarketplaceCheck);
});
