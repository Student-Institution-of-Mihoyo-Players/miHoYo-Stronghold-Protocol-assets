import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runBuild } from '../scripts/build.mjs';
import {
  BUNDLE_FILENAME,
  BUNDLE_FORMAT,
  BUNDLE_SCHEMA_VERSION,
  createAssetBundle,
  createBundleManifest,
  readAssetBundle,
  verifyAssetBundle,
} from '../scripts/lib/bundle.mjs';
import { DEFAULT_LIMITS } from '../scripts/lib/limits.mjs';
import { loadPluginManifest, sha256Hex } from '../scripts/lib/manifest.mjs';
import { inspectZipEntries, zipFiles } from '../scripts/lib/zip.mjs';
import { createSyntheticAssetsRepo, writeFileRec } from './helpers/fixture.mjs';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));
const SCRIPTS_DIR = path.join(REPO_ROOT, 'scripts');

function makeRawZipEntry({
  name,
  data = Buffer.from('x'),
  flags = 0x0800,
  verNeed = 20,
  attr = (0o100644 << 16) >>> 0,
  extra = Buffer.alloc(0),
}) {
  const nameBuf = Buffer.from(name, 'utf8');
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(verNeed, 4);
  local.writeUInt16LE(flags, 6);
  local.writeUInt16LE(0, 8);
  local.writeUInt16LE(0, 10);
  local.writeUInt16LE(0x0021, 12);
  local.writeUInt32LE(0, 14);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(nameBuf.length, 26);
  local.writeUInt16LE(extra.length, 28);

  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(0x0314, 4);
  central.writeUInt16LE(verNeed, 6);
  central.writeUInt16LE(flags, 8);
  central.writeUInt16LE(0, 10);
  central.writeUInt16LE(0, 12);
  central.writeUInt16LE(0x0021, 14);
  central.writeUInt32LE(0, 16);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(nameBuf.length, 28);
  central.writeUInt16LE(extra.length, 30);
  central.writeUInt16LE(0, 32);
  central.writeUInt16LE(0, 34);
  central.writeUInt16LE(0, 36);
  central.writeUInt32LE(attr, 38);
  central.writeUInt32LE(0, 42);

  const centralOff = local.length + nameBuf.length + extra.length + data.length;
  const centralSize = central.length + nameBuf.length + extra.length;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(centralOff, 16);

  return Buffer.concat([local, nameBuf, extra, data, central, nameBuf, extra, end]);
}

function makeSimpleBundle(overrides = {}) {
  const inner = zipFiles([{ name: 'assets/a.png', data: Buffer.from('IMG_A') }]);
  const pluginEntry = {
    id: 'alpha-pack',
    version: '1.0.0',
    name: 'Alpha Pack',
    package: 'alpha-pack-1.0.0-assets.zip',
    bytes: inner.length,
    sha256: sha256Hex(inner),
    formalFiles: 1,
    formalBytes: 5,
  };
  const manifest = {
    format: BUNDLE_FORMAT,
    schemaVersion: BUNDLE_SCHEMA_VERSION,
    gameRepo: 'test/repo',
    compatibleGameVersions: '>=0.4.0 <0.5.0',
    minGameVersion: '0.4.0',
    pluginCount: 1,
    plugins: [pluginEntry],
    ...overrides.manifest,
  };
  const entries = overrides.entries || [
    { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest, null, 2)) },
    { name: pluginEntry.package, data: inner },
  ];
  return { zip: zipFiles(entries), manifest, inner, pluginEntry };
}

test('B01-B06: fresh build, manifest schema, STORE outer ZIP, 2-layer layout, no archive, dynamic plugin count', () => {
  const makePlugins = (count) =>
    Array.from({ length: count }, (_, idx) => ({
      id: `plugin-${String(idx + 1).padStart(2, '0')}`,
      version: '1.0.0',
      name: `Plugin ${idx + 1}`,
      formal: { 'assets/art/p.png': Buffer.from(`IMG_${idx}`) },
      archive: { 'assets/raw/src.png': Buffer.from(`ARCHIVE_${idx}`) },
    }));

  for (const count of [2, 5]) {
    const { root } = createSyntheticAssetsRepo({ plugins: makePlugins(count) });
    try {
      const res = runBuild({ repoRoot: root });
      const distDir = path.join(root, 'dist');
      // B01: single dist bundle
      assert.deepEqual(fs.readdirSync(distDir), [BUNDLE_FILENAME]);
      const buf = fs.readFileSync(res.bundlePath);
      const { manifest, packages } = readAssetBundle(buf);

      // B02: outer manifest schema
      assert.equal(manifest.format, BUNDLE_FORMAT);
      assert.equal(manifest.schemaVersion, 1);
      assert.equal(manifest.generatedAt, undefined);
      assert.equal(manifest.pluginCount, count);
      assert.equal(manifest.plugins.length, count);
      for (const p of manifest.plugins) {
        assert.ok(p.id && p.version && p.name && p.package && p.bytes > 0 && /^[0-9a-f]{64}$/.test(p.sha256));
      }

      // B03: every inner ZIP uses STORE (method === 0)
      for (const h of inspectZipEntries(buf)) {
        if (h.name.endsWith('.zip')) assert.equal(h.method, 0);
        // B04: strict 2-layer (no '/')
        assert.equal(h.name.includes('/'), false);
        assert.ok(h.name === 'manifest.json' || h.name.endsWith('.zip'));
      }

      // B05: archive files never included
      for (const [, innerBuf] of packages.entries()) {
        for (const ih of inspectZipEntries(innerBuf)) {
          assert.equal(ih.name.includes('raw/src.png'), false);
        }
      }
      // B06: dynamic count works cleanly
      assert.equal(packages.size, count);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
});

test('B07-B11: readAssetBundle rejects truncated, oversized, non-2-layer, and hostile ZIP inputs', () => {
  // B07: truncated / non-ZIP
  assert.throws(() => readAssetBundle(Buffer.from('not-a-zip')), /not a zip/);

  // B08: outer ZIP exceeding bundleMaxBytes
  const { zip } = makeSimpleBundle();
  assert.throws(() => readAssetBundle(zip, { ...DEFAULT_LIMITS, bundleMaxBytes: 50 }), /bundleMaxBytes|exceeds/);

  // B09: manifest.json exceeding manifestMaxBytes
  const bigManifestZip = zipFiles([
    { name: 'manifest.json', data: Buffer.from(`{"pad":"${'a'.repeat(500)}"}`) },
    { name: 'a-1.0.0-assets.zip', data: Buffer.from('x') },
  ]);
  assert.throws(
    () => readAssetBundle(bigManifestZip, { ...DEFAULT_LIMITS, manifestMaxBytes: 100 }),
    /manifest\.json.*exceeds/,
  );

  // B10: > maxPlugins or unexpected dir/extra entries
  assert.throws(() => readAssetBundle(zip, { ...DEFAULT_LIMITS, maxPlugins: 0 }), /more than|exceed/);
  const nestedZip = zipFiles([
    { name: 'manifest.json', data: Buffer.from('{}') },
    { name: 'sub/a-1.0.0-assets.zip', data: Buffer.from('x') },
  ]);
  assert.throws(() => readAssetBundle(nestedZip), /2-layer/);
  const extraFileZip = zipFiles([
    { name: 'manifest.json', data: Buffer.from('{}') },
    { name: 'notes.txt', data: Buffer.from('hi') },
  ]);
  assert.throws(() => readAssetBundle(extraFileZip), /non-zip/);

  // B11: zip-slip, backslashes, absolute paths, case collisions, ZIP64, encryption, data descriptors, symlinks
  assert.throws(() => readAssetBundle(makeRawZipEntry({ name: '../evil.png' })), /not a plain path/);
  assert.throws(() => readAssetBundle(makeRawZipEntry({ name: 'a\\b.png' })), /not a plain path/);
  assert.throws(() => readAssetBundle(makeRawZipEntry({ name: '/abs.png' })), /not a plain path/);
  assert.throws(() => readAssetBundle(makeRawZipEntry({ name: 'manifest.json', flags: 0x1 })), /encrypted/);
  assert.throws(() => readAssetBundle(makeRawZipEntry({ name: 'manifest.json', flags: 0x8 })), /data descriptor/);
  assert.throws(() => readAssetBundle(makeRawZipEntry({ name: 'manifest.json', verNeed: 45 })), /ZIP64/);
  assert.throws(
    () => readAssetBundle(makeRawZipEntry({ name: 'manifest.json', attr: (0o120777 << 16) >>> 0 })),
    /symbolic link/,
  );
  const caseCollide = zipFiles([
    { name: 'manifest.json', data: Buffer.from('{}') },
    { name: 'Alpha-1.0.0-assets.zip', data: Buffer.from('1') },
    { name: 'alpha-1.0.0-assets.zip', data: Buffer.from('2') },
  ]);
  assert.throws(() => readAssetBundle(caseCollide), /case/);
});

test('B12-B19: verifyAssetBundle detects manifest, package, hash, inner-file, and size violations', () => {
  // B12: wrong format or schemaVersion
  let b = makeSimpleBundle({ manifest: { format: 'wrong-format' } });
  assert.equal(verifyAssetBundle(b.zip).ok, false);
  b = makeSimpleBundle({ manifest: { schemaVersion: 99 } });
  assert.equal(verifyAssetBundle(b.zip).ok, false);

  // B13: duplicate IDs / unsorted / malformed plugin entry
  const inner = zipFiles([{ name: 'assets/a.png', data: Buffer.from('IMG_A') }]);
  const pA = {
    id: 'alpha-pack',
    version: '1.0.0',
    name: 'Alpha',
    package: 'alpha-pack-1.0.0-assets.zip',
    bytes: inner.length,
    sha256: sha256Hex(inner),
  };
  const pB = {
    id: 'beta-pack',
    version: '1.0.0',
    name: 'Beta',
    package: 'beta-pack-1.0.0-assets.zip',
    bytes: inner.length,
    sha256: sha256Hex(inner),
  };
  b = makeSimpleBundle({
    manifest: { pluginCount: 2, plugins: [pB, pA] },
    entries: [
      {
        name: 'manifest.json',
        data: Buffer.from(
          JSON.stringify({
            format: BUNDLE_FORMAT,
            schemaVersion: 1,
            compatibleGameVersions: '>=0.4.0 <0.5.0',
            pluginCount: 2,
            plugins: [pB, pA],
          }),
        ),
      },
      { name: pA.package, data: inner },
      { name: pB.package, data: inner },
    ],
  });
  assert.equal(verifyAssetBundle(b.zip).ok, false);

  // B14: missing inner ZIP
  b = makeSimpleBundle({
    entries: [
      {
        name: 'manifest.json',
        data: Buffer.from(
          JSON.stringify({
            format: BUNDLE_FORMAT,
            schemaVersion: 1,
            compatibleGameVersions: '>=0.4.0 <0.5.0',
            pluginCount: 1,
            plugins: [pA],
          }),
        ),
      },
    ],
  });
  assert.equal(verifyAssetBundle(b.zip).ok, false);

  // B15: orphan inner ZIP
  b = makeSimpleBundle({
    entries: [
      {
        name: 'manifest.json',
        data: Buffer.from(
          JSON.stringify({
            format: BUNDLE_FORMAT,
            schemaVersion: 1,
            compatibleGameVersions: '>=0.4.0 <0.5.0',
            pluginCount: 1,
            plugins: [pA],
          }),
        ),
      },
      { name: pA.package, data: inner },
      { name: 'orphan-1.0.0-assets.zip', data: inner },
    ],
  });
  assert.equal(verifyAssetBundle(b.zip).ok, false);

  // B16: bytes mismatch
  b = makeSimpleBundle({ manifest: { plugins: [{ ...pA, bytes: pA.bytes + 1 }] } });
  assert.equal(verifyAssetBundle(b.zip).ok, false);

  // B17: sha256 mismatch
  b = makeSimpleBundle({ manifest: { plugins: [{ ...pA, sha256: '0'.repeat(64) }] } });
  assert.equal(verifyAssetBundle(b.zip).ok, false);

  // B18: inner ZIP tampering against expectedPlugins
  b = makeSimpleBundle();
  const resBadExpected = verifyAssetBundle(b.zip, {
    expectedPlugins: [
      {
        id: 'alpha-pack',
        version: '1.0.0',
        formal: { files: { 'assets/a.png': { bytes: 5, sha256: 'f'.repeat(64) } } },
      },
    ],
  });
  assert.equal(resBadExpected.ok, false);

  // B19: innerZipMaxBytes & formalFileMaxBytes
  assert.equal(verifyAssetBundle(b.zip, { limits: { ...DEFAULT_LIMITS, innerZipMaxBytes: 10 } }).ok, false);
  assert.equal(verifyAssetBundle(b.zip, { limits: { ...DEFAULT_LIMITS, formalFileMaxBytes: 2 } }).ok, false);
});

test('B20-B23: single-plugin build, --dry-run, stray dist cleanup, and zero .cache/ creation', () => {
  const { root } = createSyntheticAssetsRepo();
  try {
    // Initial full build + create stray file in dist/
    runBuild({ repoRoot: root });
    const stray = path.join(root, 'dist', 'legacy-extra.zip');
    fs.writeFileSync(stray, 'STRAY');

    // Modify only alpha-pack and run --dry-run (B21)
    const alphaImg = path.join(root, 'assets', 'alpha-pack', 'assets', 'art', 'a.png');
    fs.writeFileSync(alphaImg, 'ALPHA_UPDATED_BYTES');
    const dryRes = runBuild({ repoRoot: root, targetId: 'alpha-pack', dryRun: true });
    assert.equal(dryRes.dryRun, true);
    assert.equal(dryRes.wrote, false);
    assert.equal(loadPluginManifest(root, 'alpha-pack').version, '1.0.0');

    // B20 + B22: single-plugin build outputs complete bundle and cleans stray files
    const singleRes = runBuild({ repoRoot: root, targetId: 'alpha-pack' });
    assert.equal(singleRes.wrote, true);
    assert.equal(loadPluginManifest(root, 'alpha-pack').version, '1.0.1');
    assert.equal(loadPluginManifest(root, 'beta-pack').version, '0.2.0');
    assert.deepEqual(fs.readdirSync(path.join(root, 'dist')), [BUNDLE_FILENAME]);
    assert.equal(fs.existsSync(stray), false);
    const verified = verifyAssetBundle(fs.readFileSync(singleRes.bundlePath));
    assert.equal(verified.ok, true);
    assert.equal(verified.manifest.pluginCount, 2);

    // Unknown single-plugin ID must fail non-zero via CLI
    assert.throws(() => {
      execFileSync(process.execPath, [path.join(SCRIPTS_DIR, 'build.mjs'), 'does-not-exist'], {
        cwd: root,
        stdio: 'pipe',
      });
    });

    // B23: no .cache/ created
    assert.equal(fs.existsSync(path.join(root, '.cache')), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('createBundleManifest and createAssetBundle support SOURCE_DATE_EPOCH determinism', () => {
  const prev = process.env.SOURCE_DATE_EPOCH;
  try {
    delete process.env.SOURCE_DATE_EPOCH;
    const b1 = createAssetBundle({
      plugins: [{ id: 'a', version: '1.0.0', name: 'A', files: [{ name: 'assets/a.png', data: Buffer.from('1') }] }],
      game: { compatibleGameVersions: '>=0.4.0 <0.5.0', minGameVersion: '0.4.0' },
    });
    assert.equal(b1.manifest.generatedAt, undefined);

    process.env.SOURCE_DATE_EPOCH = '1700000000';
    const b2 = createAssetBundle({
      plugins: [{ id: 'a', version: '1.0.0', name: 'A', files: [{ name: 'assets/a.png', data: Buffer.from('1') }] }],
      game: { compatibleGameVersions: '>=0.4.0 <0.5.0', minGameVersion: '0.4.0' },
    });
    assert.equal(b2.manifest.generatedAt, '2023-11-14T22:13:20.000Z');
  } finally {
    if (prev === undefined) delete process.env.SOURCE_DATE_EPOCH;
    else process.env.SOURCE_DATE_EPOCH = prev;
  }
});
