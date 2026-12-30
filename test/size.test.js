import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkBundleSizeLimits, checkPluginSizeLimits, DEFAULT_LIMITS } from '../scripts/lib/limits.mjs';

test('size checks enforce all 6 warn and hard thresholds', () => {
  const limits = DEFAULT_LIMITS;

  // 1. Formal file warn (4 MiB) & hard (5 MiB)
  let r = checkPluginSizeLimits(
    {
      id: 'p1',
      formal: { files: { 'assets/a.png': { bytes: limits.formalFileWarnBytes + 1 } } },
      archive: { files: {} },
    },
    1024,
    limits,
  );
  assert.equal(r.warnings.length, 1);
  assert.equal(r.errors.length, 0);

  r = checkPluginSizeLimits(
    {
      id: 'p1',
      formal: { files: { 'assets/a.png': { bytes: limits.formalFileMaxBytes + 1 } } },
      archive: { files: {} },
    },
    1024,
    limits,
  );
  assert.equal(r.errors.length, 1);

  // 2. Inner ZIP warn (28 MiB) & hard (32 MiB)
  r = checkPluginSizeLimits(
    { id: 'p1', formal: { files: {} }, archive: { files: {} } },
    limits.innerZipWarnBytes + 1,
    limits,
  );
  assert.equal(r.warnings.length, 1);
  assert.equal(r.errors.length, 0);

  r = checkPluginSizeLimits(
    { id: 'p1', formal: { files: {} }, archive: { files: {} } },
    limits.innerZipMaxBytes + 1,
    limits,
  );
  assert.equal(r.errors.length, 1);

  // 3. Archive file warn (10 MiB) & hard (20 MiB)
  r = checkPluginSizeLimits(
    {
      id: 'p1',
      formal: { files: {} },
      archive: { files: { 'assets/raw.png': { bytes: limits.archiveFileWarnBytes + 1 } } },
    },
    1024,
    limits,
  );
  assert.equal(r.warnings.length, 1);
  assert.equal(r.errors.length, 0);

  r = checkPluginSizeLimits(
    {
      id: 'p1',
      formal: { files: {} },
      archive: { files: { 'assets/raw.png': { bytes: limits.archiveFileMaxBytes + 1 } } },
    },
    1024,
    limits,
  );
  assert.equal(r.errors.length, 1);

  // 4. Outer bundle warn (180 MiB) & hard (200 MiB)
  let b = checkBundleSizeLimits(
    { bundleBytes: limits.bundleWarnBytes + 1, totalFormalBytes: 1000, totalArchiveBytes: 0 },
    limits,
  );
  assert.equal(b.warnings.length, 1);
  assert.equal(b.errors.length, 0);

  b = checkBundleSizeLimits(
    { bundleBytes: limits.bundleMaxBytes + 1, totalFormalBytes: 1000, totalArchiveBytes: 0 },
    limits,
  );
  assert.equal(b.errors.length, 1);

  // 5. Installed formal total warn (270 MiB) & hard (300 MiB)
  b = checkBundleSizeLimits(
    { bundleBytes: 1000, totalFormalBytes: limits.installedTotalWarnBytes + 1, totalArchiveBytes: 0 },
    limits,
  );
  assert.equal(b.warnings.length, 1);
  assert.equal(b.errors.length, 0);

  b = checkBundleSizeLimits(
    { bundleBytes: 1000, totalFormalBytes: limits.installedTotalMaxBytes + 1, totalArchiveBytes: 0 },
    limits,
  );
  assert.equal(b.errors.length, 1);

  // 6. Archive total warn (400 MiB) & hard (500 MiB)
  b = checkBundleSizeLimits(
    { bundleBytes: 1000, totalFormalBytes: 1000, totalArchiveBytes: limits.archiveTotalWarnBytes + 1 },
    limits,
  );
  assert.equal(b.warnings.length, 1);
  assert.equal(b.errors.length, 0);

  b = checkBundleSizeLimits(
    { bundleBytes: 1000, totalFormalBytes: 1000, totalArchiveBytes: limits.archiveTotalMaxBytes + 1 },
    limits,
  );
  assert.equal(b.errors.length, 1);
});
