import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrateFromGameRepo } from '../scripts/lib/migration.mjs';
import { listPluginManifests, loadMasterManifest, loadPluginManifest, sha256Hex } from '../scripts/lib/manifest.mjs';
import { isValidSemver } from '../scripts/lib/version.mjs';
import { createSyntheticGameRepo, makeTempDir, writeFileRec } from './helpers/fixture.mjs';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));

test('live repository manifests and migrated formal/archive files are internally consistent', () => {
  const master = loadMasterManifest(REPO_ROOT);
  const pluginManifests = listPluginManifests(REPO_ROOT);
  assert.ok(master, 'manifests/manifest.json must exist');
  assert.ok(pluginManifests.length > 0, 'at least one plugin manifest must exist');
  assert.equal(master.totals.plugins, pluginManifests.length);
  assert.equal(master.plugins.length, pluginManifests.length);

  let expectedFormalFiles = 0;
  let expectedFormalBytes = 0;
  let expectedArchiveFiles = 0;
  let expectedArchiveBytes = 0;

  for (const pm of pluginManifests) {
    assert.ok(isValidSemver(pm.version), `${pm.id}: invalid semver ${pm.version}`);
    assert.ok(pm.formal.count > 0, `${pm.id}: must have formal files`);
    expectedFormalFiles += pm.formal.count;
    expectedFormalBytes += pm.formal.bytes;
    expectedArchiveFiles += pm.archive.count;
    expectedArchiveBytes += pm.archive.bytes;

    for (const [rel, pin] of Object.entries(pm.formal.files)) {
      const file = path.join(REPO_ROOT, 'assets', pm.id, rel);
      assert.ok(fs.existsSync(file), `Missing formal file: assets/${pm.id}/${rel}`);
      const data = fs.readFileSync(file);
      assert.equal(data.length, pin.bytes);
      assert.equal(sha256Hex(data), pin.sha256);
    }
    for (const [rel, pin] of Object.entries(pm.archive.files)) {
      const file = path.join(REPO_ROOT, 'archive', pm.id, rel);
      assert.ok(fs.existsSync(file), `Missing archive file: archive/${pm.id}/${rel}`);
      const data = fs.readFileSync(file);
      assert.equal(data.length, pin.bytes);
      assert.equal(sha256Hex(data), pin.sha256);
    }
  }

  assert.equal(master.totals.formalFiles, expectedFormalFiles);
  assert.equal(master.totals.formalBytes, expectedFormalBytes);
  assert.equal(master.totals.archiveFiles, expectedArchiveFiles);
  assert.equal(master.totals.archiveBytes, expectedArchiveBytes);
});

test('migration separates locked vs unlocked files, respects release locks, preserves versions, and rolls back on tampered source', () => {
  const gameRoot = createSyntheticGameRepo([
    {
      id: 'hsr-march-test',
      version: '1.0.4',
      name: { en: 'HSR · March 7th', zh: '三月七' },
      releaseLockPath: 'tools/assets/march7-release.json',
      locked: {
        'assets/art/avatar.png': Buffer.from('LOCKED_AVATAR'),
        'fx/hit.png': Buffer.from('LOCKED_FX'),
        'voice/hi.ogg': Buffer.from('LOCKED_VOICE'),
      },
      unlocked: {
        'assets/raw/concept.png': Buffer.from('UNLOCKED_CONCEPT'),
      },
    },
    {
      id: 'custom-no-id',
      omitId: true,
      version: '0.3.1',
      name: { zh: '测试插件', en: 'Test Plugin' },
      locked: {
        'assets/art/card.png': Buffer.from('LOCKED_CARD'),
      },
      unlocked: {
        'voice/outtake.ogg': Buffer.from('UNLOCKED_VOICE'),
      },
    },
  ]);

  const assetsRoot = makeTempDir('sp-migrate-dest-');
  writeFileRec(
    path.join(assetsRoot, 'config', 'game.json'),
    JSON.stringify({
      schemaVersion: 1,
      gameRepo: 'test/repo',
      compatibleGameVersions: '>=0.4.0 <0.5.0',
      minGameVersion: '0.4.0',
      pluginApi: 3,
    }),
  );

  try {
    const res = migrateFromGameRepo({ gameRepoRoot: gameRoot, assetsRepoRoot: assetsRoot });
    assert.equal(res.totals.plugins, 2);
    assert.equal(res.totals.formalFiles, 4);
    assert.equal(res.totals.archiveFiles, 2);

    assert.equal(
      sha256Hex(fs.readFileSync(path.join(assetsRoot, 'assets', 'hsr-march-test', 'assets', 'art', 'avatar.png'))),
      sha256Hex(Buffer.from('LOCKED_AVATAR')),
    );
    assert.equal(
      sha256Hex(fs.readFileSync(path.join(assetsRoot, 'archive', 'hsr-march-test', 'assets', 'raw', 'concept.png'))),
      sha256Hex(Buffer.from('UNLOCKED_CONCEPT')),
    );
    assert.equal(
      sha256Hex(fs.readFileSync(path.join(assetsRoot, 'archive', 'custom-no-id', 'voice', 'outtake.ogg'))),
      sha256Hex(Buffer.from('UNLOCKED_VOICE')),
    );
    assert.equal(loadPluginManifest(assetsRoot, 'hsr-march-test').version, '1.0.4');
    assert.equal(loadPluginManifest(assetsRoot, 'custom-no-id').version, '0.3.1');

    // Tamper a locked file in game repo and verify migration aborts and rolls back cleanly.
    fs.writeFileSync(path.join(gameRoot, 'plugins', 'custom-no-id', 'assets', 'art', 'card.png'), 'TAMPERED');
    assert.throws(
      () => migrateFromGameRepo({ gameRepoRoot: gameRoot, assetsRepoRoot: assetsRoot }),
      /SHA-256\/size mismatch/,
    );
    assert.equal(
      fs.readFileSync(path.join(assetsRoot, 'assets', 'custom-no-id', 'assets', 'art', 'card.png'), 'utf8'),
      'LOCKED_CARD',
    );
  } finally {
    fs.rmSync(gameRoot, { recursive: true, force: true });
    fs.rmSync(assetsRoot, { recursive: true, force: true });
  }
});
