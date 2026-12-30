import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runBuild } from '../scripts/build.mjs';
import { BUNDLE_FILENAME, readAssetBundle } from '../scripts/lib/bundle.mjs';
import { sha256Hex } from '../scripts/lib/manifest.mjs';
import { createSyntheticAssetsRepo } from './helpers/fixture.mjs';

test('incremental build skips writes when unchanged, reuses unchanged inner ZIPs, and skips bundle rewrite on archive-only edit', () => {
  const { root } = createSyntheticAssetsRepo();
  try {
    // 1. Initial build
    const first = runBuild({ repoRoot: root });
    assert.equal(first.wrote, true);
    assert.equal(first.rebuiltPlugins, 2);
    assert.equal(first.reusedPlugins, 0);

    const distPath = path.join(root, 'dist', BUNDLE_FILENAME);
    const stat1 = fs.statSync(distPath);
    const sha1 = sha256Hex(fs.readFileSync(distPath));
    const betaBytesBefore = readAssetBundle(fs.readFileSync(distPath)).packages.get('beta-pack-0.2.0-assets.zip');

    // 2. Repeat build with zero changes -> zero writes
    const second = runBuild({ repoRoot: root });
    assert.equal(second.skipped, true);
    assert.equal(second.wrote, false);
    const stat2 = fs.statSync(distPath);
    assert.equal(stat2.mtimeMs, stat1.mtimeMs);
    assert.equal(sha256Hex(fs.readFileSync(distPath)), sha1);

    // 3. Edit only alpha-pack formal asset -> beta-pack inner ZIP reused byte-for-byte
    fs.writeFileSync(path.join(root, 'assets', 'alpha-pack', 'assets', 'art', 'a.png'), 'MODIFIED_ALPHA');
    const third = runBuild({ repoRoot: root });
    assert.equal(third.wrote, true);
    assert.equal(third.reusedPlugins, 1);
    assert.equal(third.rebuiltPlugins, 1);
    const betaBytesAfter = readAssetBundle(fs.readFileSync(distPath)).packages.get('beta-pack-0.2.0-assets.zip');
    assert.equal(Buffer.compare(betaBytesBefore, betaBytesAfter), 0);

    // 4. Archive-only edit -> updates manifests only, bundle ZIP is untouched
    const statBeforeArchive = fs.statSync(distPath);
    const shaBeforeArchive = sha256Hex(fs.readFileSync(distPath));
    fs.writeFileSync(path.join(root, 'archive', 'alpha-pack', 'assets', 'raw', 'src.png'), 'ARCHIVE_V2');
    const fourth = runBuild({ repoRoot: root });
    assert.equal(fourth.wrote, true);
    assert.equal(fourth.bundleRewritten, false);
    assert.equal(fs.statSync(distPath).mtimeMs, statBeforeArchive.mtimeMs);
    assert.equal(sha256Hex(fs.readFileSync(distPath)), shaBeforeArchive);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
