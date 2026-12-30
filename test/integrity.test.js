import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runBuild } from '../scripts/build.mjs';
import { runCheck } from '../scripts/check.mjs';
import { BUNDLE_FILENAME } from '../scripts/lib/bundle.mjs';
import { createSyntheticAssetsRepo } from './helpers/fixture.mjs';

test('runCheck catches missing files, extra unindexed files, hash mismatches, and tampered/missing dist', () => {
  const { root } = createSyntheticAssetsRepo();
  try {
    assert.equal(runCheck({ repoRoot: root, requireDist: false }).ok, true);
    assert.equal(runCheck({ repoRoot: root, requireDist: true }).ok, false);

    runBuild({ repoRoot: root });
    assert.equal(runCheck({ repoRoot: root, requireDist: true }).ok, true);

    // 1. Extra unindexed file
    const extraPath = path.join(root, 'assets', 'alpha-pack', 'assets', 'art', 'extra.png');
    fs.writeFileSync(extraPath, 'EXTRA');
    let res = runCheck({ repoRoot: root, requireDist: false });
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes('extra unindexed file')));
    fs.rmSync(extraPath);

    // 2. Modified formal file (hash/size mismatch)
    const targetPath = path.join(root, 'assets', 'alpha-pack', 'assets', 'art', 'a.png');
    const original = fs.readFileSync(targetPath);
    fs.writeFileSync(targetPath, 'CORRUPTED');
    res = runCheck({ repoRoot: root, requireDist: false });
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes('file mismatch on disk')));

    // 3. Missing formal file
    fs.rmSync(targetPath);
    res = runCheck({ repoRoot: root, requireDist: false });
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes('missing file on disk')));
    fs.writeFileSync(targetPath, original);

    // 4. Tampered dist bundle caught by --require-dist
    const distPath = path.join(root, 'dist', BUNDLE_FILENAME);
    fs.writeFileSync(distPath, Buffer.from('NOT_A_ZIP'));
    res = runCheck({ repoRoot: root, requireDist: true });
    assert.equal(res.ok, false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
