import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  INDEX_FORMAT,
  computeMediaDigest,
  listPluginManifests,
  loadGameConfig,
  loadMasterManifest,
  validateMasterManifest,
  validatePluginManifest,
} from '../scripts/lib/manifest.mjs';
import { loadLimits } from '../scripts/lib/limits.mjs';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));

test('config/game.json and config/limits.json satisfy V5 schema', () => {
  const game = loadGameConfig(REPO_ROOT);
  assert.equal(game.schemaVersion, 1);
  assert.equal(game.compatibleGameVersions, '>=0.4.0 <0.5.0');
  assert.equal(game.minGameVersion, '0.4.0');
  assert.equal(game.pluginApi, 3);

  const limits = loadLimits(REPO_ROOT);
  assert.equal(limits.formalFileWarnBytes, 4 * 1024 * 1024);
  assert.equal(limits.formalFileMaxBytes, 5 * 1024 * 1024);
  assert.equal(limits.innerZipWarnBytes, 28 * 1024 * 1024);
  assert.equal(limits.innerZipMaxBytes, 32 * 1024 * 1024);
  assert.equal(limits.bundleWarnBytes, 180 * 1024 * 1024);
  assert.equal(limits.bundleMaxBytes, 200 * 1024 * 1024);
  assert.equal(limits.installedTotalWarnBytes, 270 * 1024 * 1024);
  assert.equal(limits.installedTotalMaxBytes, 300 * 1024 * 1024);
  assert.equal(limits.archiveFileWarnBytes, 10 * 1024 * 1024);
  assert.equal(limits.archiveFileMaxBytes, 20 * 1024 * 1024);
  assert.equal(limits.archiveTotalWarnBytes, 400 * 1024 * 1024);
  assert.equal(limits.archiveTotalMaxBytes, 500 * 1024 * 1024);
  assert.equal(limits.manifestMaxBytes, 1 * 1024 * 1024);
  assert.equal(limits.maxPlugins, 512);
  assert.equal(limits.maxPluginEntries, 5000);
});

test('manifests/manifest.json and manifests/plugins/*.json pass schema validation and sort order', () => {
  const game = loadGameConfig(REPO_ROOT);
  const pluginManifests = listPluginManifests(REPO_ROOT);
  const master = loadMasterManifest(REPO_ROOT);

  assert.equal(master.format, INDEX_FORMAT);
  for (const pm of pluginManifests) {
    assert.deepEqual(validatePluginManifest(pm, pm.id), []);
  }
  assert.deepEqual(validateMasterManifest(master, pluginManifests, game), []);

  const ids = master.plugins.map((p) => p.id);
  const sorted = [...ids].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  assert.deepEqual(ids, sorted);
});

test('computeMediaDigest is deterministic regardless of key insertion order', () => {
  const a = computeMediaDigest({
    'voice/b.ogg': { sha256: 'b'.repeat(64), bytes: 20 },
    'assets/a.png': { sha256: 'a'.repeat(64), bytes: 10 },
  });
  const b = computeMediaDigest({
    'assets/a.png': { sha256: 'a'.repeat(64), bytes: 10 },
    'voice/b.ogg': { sha256: 'b'.repeat(64), bytes: 20 },
  });
  assert.equal(a, b);
});
