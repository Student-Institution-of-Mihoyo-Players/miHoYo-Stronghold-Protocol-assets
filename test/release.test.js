import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { runBuild } from '../scripts/build.mjs';
import { BUNDLE_FILENAME } from '../scripts/lib/bundle.mjs';
import { loadMasterManifest } from '../scripts/lib/manifest.mjs';
import { runRelease, validateReleaseTag } from '../scripts/release.mjs';
import { createSyntheticAssetsRepo } from './helpers/fixture.mjs';

test('validateReleaseTag rejects floating latest and malformed tags', () => {
  assert.throws(() => validateReleaseTag('latest'), /Floating tag "latest"/);
  assert.throws(() => validateReleaseTag(''), /required/);
  assert.throws(() => validateReleaseTag('0.4.0'), /Invalid release tag/);
  assert.equal(validateReleaseTag('v0.4.0-assets.1'), 'v0.4.0-assets.1');
});

test('runRelease --dry-run runs checks, build, diff vs previous tag, and generates complete release notes without calling gh', () => {
  const { root } = createSyntheticAssetsRepo();
  try {
    runBuild({ repoRoot: root });
    const prevMaster = loadMasterManifest(root);
    // Simulate a previous tag's manifests/manifest.json (master-index schema: mediaDigest, no sha256).
    const prevBundle = {
      ...prevMaster,
      plugins: prevMaster.plugins.map((p) => {
        assert.equal(p.sha256, undefined);
        return p.id === 'alpha-pack' ? { ...p, version: '0.9.0', mediaDigest: '0'.repeat(64) } : p;
      }),
    };

    const ghCalls = [];
    const cmdCalls = [];
    const fakeGit = (_dir, args) => {
      if (args[0] === 'status') return '';
      if (args[0] === 'rev-parse') return 'abc123def4567890';
      if (args[0] === 'tag' && args[1] === '--list' && args[2] === 'v0.4.0-assets.2') return '';
      if (args[0] === 'tag' && args[1] === '--list' && args[2] === 'v*') return 'v0.4.0-assets.1\n';
      if (args[0] === 'ls-remote') return '';
      if (args[0] === 'show' && args[1] === 'v0.4.0-assets.1:manifests/manifest.json') {
        return JSON.stringify(prevBundle);
      }
      throw new Error(`Unexpected git args: ${args.join(' ')}`);
    };

    const res = runRelease({
      repoRoot: root,
      tag: 'v0.4.0-assets.2',
      dryRun: true,
      git: fakeGit,
      gh: (...args) => {
        ghCalls.push(args);
        return '';
      },
      runCmd: (_dir, cmd, args) => {
        cmdCalls.push([cmd, ...args]);
        return '';
      },
    });

    assert.equal(res.dryRun, true);
    assert.equal(res.published, false);
    assert.equal(ghCalls.length, 0);
    assert.deepEqual(cmdCalls, [['npm', 'test']]);
    assert.equal(res.prevTag, 'v0.4.0-assets.1');
    assert.ok(res.releaseNotes.includes('>=0.4.0 <0.5.0'));
    assert.ok(res.releaseNotes.includes(res.bundleSha256));
    assert.ok(res.releaseNotes.includes('Updated** `alpha-pack`: `0.9.0` -> `1.0.0`'));
    const changesSection = res.releaseNotes.split('### Changes')[1].split('### Plugin Versions')[0];
    assert.equal(changesSection.includes('beta-pack'), false, 'unchanged beta-pack must not appear in Changes');
    assert.ok(res.releaseNotes.includes('npm run setup -- --no-assets --no-local --no-scenes --plugin-assets'));
    assert.ok(res.releaseNotes.includes('NOTICE.md'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('runRelease mocked publish executes draft -> single-ZIP upload -> verify -> publish sequence', () => {
  const { root } = createSyntheticAssetsRepo();
  try {
    runBuild({ repoRoot: root });
    const ghCalls = [];
    const fakeGit = (_dir, args) => {
      if (args[0] === 'status') return '';
      if (args[0] === 'rev-parse') return 'deadbeef1234';
      if (args[0] === 'tag' && args[2] === 'v0.4.0-assets.1') return '';
      if (args[0] === 'tag' && args[2] === 'v*') return '';
      if (args[0] === 'ls-remote') return '';
      return '';
    };

    let builtRes;
    const fakeGh = (_dir, args) => {
      ghCalls.push(args);
      if (args[0] === 'release' && args[1] === 'view') {
        const stat = fs.statSync(builtRes?.bundlePath || `${root}/dist/${BUNDLE_FILENAME}`);
        return JSON.stringify({
          tagName: 'v0.4.0-assets.1',
          isDraft: true,
          assets: [{ name: BUNDLE_FILENAME, size: stat.size }],
        });
      }
      return '';
    };

    builtRes = runRelease({
      repoRoot: root,
      tag: 'v0.4.0-assets.1',
      dryRun: false,
      skipTests: true,
      git: fakeGit,
      gh: fakeGh,
      runCmd: () => '',
    });

    assert.equal(builtRes.published, true);
    assert.equal(ghCalls.length, 4);
    assert.equal(ghCalls[0][1], 'create');
    assert.ok(ghCalls[0].includes('--draft'));
    assert.ok(ghCalls[0].includes('--target'));
    assert.equal(ghCalls[1][1], 'upload');
    assert.equal(ghCalls[2][1], 'view');
    assert.equal(ghCalls[3][1], 'edit');
    assert.ok(ghCalls[3].includes('--draft=false'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
