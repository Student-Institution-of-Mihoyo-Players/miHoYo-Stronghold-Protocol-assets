import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runBuild } from '../scripts/build.mjs';
import { BUNDLE_FILENAME } from '../scripts/lib/bundle.mjs';
import { loadMasterManifest, loadPluginManifest, sha256Hex } from '../scripts/lib/manifest.mjs';
import { runTransaction } from '../scripts/lib/transaction.mjs';
import { createSyntheticAssetsRepo } from './helpers/fixture.mjs';

test('runTransaction rolls back all writes and deletes on apply failure', () => {
  const { root } = createSyntheticAssetsRepo();
  try {
    const fileA = path.join(root, 'manifests', 'manifest.json');
    const origA = fs.readFileSync(fileA);
    const fileNew = path.join(root, 'manifests', 'new-extra.json');

    assert.throws(() => {
      runTransaction(
        [
          { type: 'write', path: fileA, data: Buffer.from('CORRUPT') },
          { type: 'write', path: fileNew, data: Buffer.from('SHOULD_ROLLBACK') },
        ],
        {
          onAfterEachApply: (_op, idx) => {
            if (idx === 0) throw new Error('Simulated mid-commit crash');
          },
        },
      );
    }, /Simulated mid-commit crash/);

    assert.equal(Buffer.compare(fs.readFileSync(fileA), origA), 0);
    assert.equal(fs.existsSync(fileNew), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('build rolls back dist and manifests cleanly when commit fails', () => {
  const { root } = createSyntheticAssetsRepo();
  try {
    runBuild({ repoRoot: root });
    const distPath = path.join(root, 'dist', BUNDLE_FILENAME);
    const prevBundleSha = sha256Hex(fs.readFileSync(distPath));
    const prevAlphaVersion = loadPluginManifest(root, 'alpha-pack').version;
    const prevMasterDigest = loadMasterManifest(root).bundleSha256;

    fs.writeFileSync(path.join(root, 'assets', 'alpha-pack', 'assets', 'art', 'a.png'), 'NEW_ALPHA_BYTES');
    assert.throws(() => {
      runBuild({
        repoRoot: root,
        onBeforeCommit: () => {
          throw new Error('Injected build commit failure');
        },
      });
    }, /Injected build commit failure/);

    assert.equal(sha256Hex(fs.readFileSync(distPath)), prevBundleSha);
    assert.equal(loadPluginManifest(root, 'alpha-pack').version, prevAlphaVersion);
    assert.equal(loadMasterManifest(root).bundleSha256, prevMasterDigest);
    assert.equal(fs.existsSync(path.join(root, '.cache')), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
