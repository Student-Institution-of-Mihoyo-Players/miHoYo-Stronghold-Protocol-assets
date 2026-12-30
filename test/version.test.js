import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runBuild } from '../scripts/build.mjs';
import { loadPluginManifest } from '../scripts/lib/manifest.mjs';
import { bumpSemver, compareSemver } from '../scripts/lib/version.mjs';
import { createSyntheticAssetsRepo } from './helpers/fixture.mjs';

test('bumpSemver handles patch, minor, major, and none modes', () => {
  assert.equal(bumpSemver('1.2.3', 'patch'), '1.2.4');
  assert.equal(bumpSemver('1.2.3', 'minor'), '1.3.0');
  assert.equal(bumpSemver('1.2.3', 'major'), '2.0.0');
  assert.equal(bumpSemver('1.2.3', 'none'), '1.2.3');
  assert.ok(compareSemver('1.2.4', '1.2.3') > 0);
  assert.throws(() => bumpSemver('1.2.3', 'invalid'));
});

test('formal asset edit bumps version per --bump mode while archive-only edit does not bump version', () => {
  const { root } = createSyntheticAssetsRepo();
  try {
    runBuild({ repoRoot: root });

    // Archive-only edit: version must remain 1.0.0
    fs.writeFileSync(path.join(root, 'archive', 'alpha-pack', 'assets', 'raw', 'src.png'), 'NEW_ARCHIVE_BYTES');
    const archRes = runBuild({ repoRoot: root, bump: 'patch' });
    assert.equal(archRes.bundleRewritten, false);
    assert.equal(loadPluginManifest(root, 'alpha-pack').version, '1.0.0');

    // Formal asset edit with default patch bump: 1.0.0 -> 1.0.1
    fs.writeFileSync(path.join(root, 'assets', 'alpha-pack', 'assets', 'art', 'a.png'), 'NEW_FORMAL_BYTES_1');
    runBuild({ repoRoot: root, bump: 'patch' });
    assert.equal(loadPluginManifest(root, 'alpha-pack').version, '1.0.1');

    // Formal asset edit with --bump=minor: 1.0.1 -> 1.1.0
    fs.writeFileSync(path.join(root, 'assets', 'alpha-pack', 'assets', 'art', 'a.png'), 'NEW_FORMAL_BYTES_2');
    runBuild({ repoRoot: root, bump: 'minor' });
    assert.equal(loadPluginManifest(root, 'alpha-pack').version, '1.1.0');

    // Formal asset edit with --bump=major: 1.1.0 -> 2.0.0
    fs.writeFileSync(path.join(root, 'assets', 'alpha-pack', 'assets', 'art', 'a.png'), 'NEW_FORMAL_BYTES_3');
    runBuild({ repoRoot: root, bump: 'major' });
    assert.equal(loadPluginManifest(root, 'alpha-pack').version, '2.0.0');

    // Formal asset edit with --bump=none: stays 2.0.0
    fs.writeFileSync(path.join(root, 'assets', 'alpha-pack', 'assets', 'art', 'a.png'), 'NEW_FORMAL_BYTES_4');
    runBuild({ repoRoot: root, bump: 'none' });
    assert.equal(loadPluginManifest(root, 'alpha-pack').version, '2.0.0');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
