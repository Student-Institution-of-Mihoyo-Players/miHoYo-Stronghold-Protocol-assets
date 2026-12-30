import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runBuild } from '../scripts/build.mjs';
import { BUNDLE_FILENAME, readAssetBundle } from '../scripts/lib/bundle.mjs';
import { inspectZipEntries, readZip } from '../scripts/lib/zip.mjs';
import { createSyntheticAssetsRepo } from './helpers/fixture.mjs';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));

test('packaging enforces STORE for media/inner-zips, DEFLATE for compressible JSON, DOS timestamps, 0o100644, and clean dist', () => {
  const { root } = createSyntheticAssetsRepo({
    plugins: [
      {
        id: 'pack-check',
        version: '1.0.0',
        name: 'Pack Check',
        formal: {
          'assets/art/img.png': Buffer.from('PNG_BYTES_123'),
          'assets/data/big.json': Buffer.from(JSON.stringify({ repeated: 'abcdef1234567890'.repeat(40) })),
        },
        archive: {},
      },
    ],
  });

  try {
    runBuild({ repoRoot: root });
    assert.equal(fs.existsSync(path.join(root, '.cache')), false);
    const distFiles = fs.readdirSync(path.join(root, 'dist'));
    assert.deepEqual(distFiles, [BUNDLE_FILENAME]);

    const outerBuf = fs.readFileSync(path.join(root, 'dist', BUNDLE_FILENAME));
    const outerHeaders = inspectZipEntries(outerBuf);
    for (const h of outerHeaders) {
      assert.equal(h.dosTime, 0);
      assert.equal(h.dosDate, (0 << 9) | (1 << 5) | 1);
      assert.equal((h.attr >>> 16) & 0o177777, 0o100644);
      if (h.name.endsWith('.zip')) {
        assert.equal(h.method, 0, 'outer inner-ZIP must use STORE');
      }
    }

    const { packages } = readAssetBundle(outerBuf);
    const innerBuf = packages.get('pack-check-1.0.0-assets.zip');
    assert.ok(innerBuf);
    const innerHeaders = inspectZipEntries(innerBuf);
    const pngHeader = innerHeaders.find((e) => e.name === 'assets/art/img.png');
    const jsonHeader = innerHeaders.find((e) => e.name === 'assets/data/big.json');
    assert.equal(pngHeader.method, 0, 'PNG must use STORE');
    assert.equal(jsonHeader.method, 8, 'compressible JSON must use DEFLATE');
    assert.equal(readZip(innerBuf).length, 2);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('real repository dist bundle contains only miHoYo-Stronghold-Protocol-assets.zip and zero .cache/', () => {
  assert.equal(fs.existsSync(path.join(REPO_ROOT, '.cache')), false);
  const distDir = path.join(REPO_ROOT, 'dist');
  if (fs.existsSync(distDir)) {
    assert.deepEqual(fs.readdirSync(distDir), [BUNDLE_FILENAME]);
  }
});
