import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_LIMITS = Object.freeze({
  schemaVersion: 1,
  formalFileWarnBytes: 4 * 1024 * 1024,
  formalFileMaxBytes: 5 * 1024 * 1024,
  innerZipWarnBytes: 28 * 1024 * 1024,
  innerZipMaxBytes: 32 * 1024 * 1024,
  bundleWarnBytes: 180 * 1024 * 1024,
  bundleMaxBytes: 200 * 1024 * 1024,
  installedTotalWarnBytes: 270 * 1024 * 1024,
  installedTotalMaxBytes: 300 * 1024 * 1024,
  archiveFileWarnBytes: 10 * 1024 * 1024,
  archiveFileMaxBytes: 20 * 1024 * 1024,
  archiveTotalWarnBytes: 400 * 1024 * 1024,
  archiveTotalMaxBytes: 500 * 1024 * 1024,
  manifestMaxBytes: 1 * 1024 * 1024,
  maxPlugins: 512,
  maxPluginEntries: 5000,
});

export function formatBytes(bytes) {
  const mib = bytes / (1024 * 1024);
  return `${mib.toFixed(2)} MiB (${bytes.toLocaleString('en-US')} B)`;
}

export function loadLimits(repoRoot) {
  const file = path.join(repoRoot, 'config', 'limits.json');
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const requiredKeys = Object.keys(DEFAULT_LIMITS);
  for (const key of requiredKeys) {
    if (!Number.isSafeInteger(raw[key]) || raw[key] <= 0) {
      throw new Error(`Invalid config/limits.json value for "${key}": ${raw[key]}`);
    }
  }
  return raw;
}

export function checkPluginSizeLimits(pluginManifest, innerZipBytes = null, limits = DEFAULT_LIMITS) {
  const warnings = [];
  const errors = [];
  const id = pluginManifest.id;

  for (const [rel, meta] of Object.entries(pluginManifest.formal?.files || {})) {
    if (meta.bytes > limits.formalFileMaxBytes) {
      errors.push(
        `${id}/${rel}: formal file ${formatBytes(meta.bytes)} exceeds hard limit ${formatBytes(limits.formalFileMaxBytes)}`,
      );
    } else if (meta.bytes > limits.formalFileWarnBytes) {
      warnings.push(
        `${id}/${rel}: formal file ${formatBytes(meta.bytes)} exceeds warning threshold ${formatBytes(limits.formalFileWarnBytes)}`,
      );
    }
  }

  if (typeof innerZipBytes === 'number') {
    if (innerZipBytes > limits.innerZipMaxBytes) {
      errors.push(
        `${id}: inner ZIP ${formatBytes(innerZipBytes)} exceeds hard limit ${formatBytes(limits.innerZipMaxBytes)}`,
      );
    } else if (innerZipBytes > limits.innerZipWarnBytes) {
      warnings.push(
        `${id}: inner ZIP ${formatBytes(innerZipBytes)} exceeds warning threshold ${formatBytes(limits.innerZipWarnBytes)}`,
      );
    }
  }

  for (const [rel, meta] of Object.entries(pluginManifest.archive?.files || {})) {
    if (meta.bytes > limits.archiveFileMaxBytes) {
      errors.push(
        `${id}/archive/${rel}: archive file ${formatBytes(meta.bytes)} exceeds hard limit ${formatBytes(limits.archiveFileMaxBytes)}`,
      );
    } else if (meta.bytes > limits.archiveFileWarnBytes) {
      warnings.push(
        `${id}/archive/${rel}: archive file ${formatBytes(meta.bytes)} exceeds warning threshold ${formatBytes(limits.archiveFileWarnBytes)}`,
      );
    }
  }

  return { warnings, errors };
}

export function checkBundleSizeLimits(
  { bundleBytes = null, totalFormalBytes = 0, totalArchiveBytes = 0, pluginResults = [] },
  limits = DEFAULT_LIMITS,
) {
  const warnings = [];
  const errors = [];

  for (const res of pluginResults) {
    if (res?.warnings?.length) warnings.push(...res.warnings);
    if (res?.errors?.length) errors.push(...res.errors);
  }

  if (totalFormalBytes > limits.installedTotalMaxBytes) {
    errors.push(
      `Installed formal total ${formatBytes(totalFormalBytes)} exceeds hard limit ${formatBytes(limits.installedTotalMaxBytes)}`,
    );
  } else if (totalFormalBytes > limits.installedTotalWarnBytes) {
    warnings.push(
      `Installed formal total ${formatBytes(totalFormalBytes)} exceeds warning threshold ${formatBytes(limits.installedTotalWarnBytes)}`,
    );
  }

  if (totalArchiveBytes > limits.archiveTotalMaxBytes) {
    errors.push(
      `Archive total ${formatBytes(totalArchiveBytes)} exceeds hard limit ${formatBytes(limits.archiveTotalMaxBytes)}`,
    );
  } else if (totalArchiveBytes > limits.archiveTotalWarnBytes) {
    warnings.push(
      `Archive total ${formatBytes(totalArchiveBytes)} exceeds warning threshold ${formatBytes(limits.archiveTotalWarnBytes)}`,
    );
  }

  if (typeof bundleBytes === 'number') {
    if (bundleBytes > limits.bundleMaxBytes) {
      errors.push(`Bundle ZIP ${formatBytes(bundleBytes)} exceeds hard limit ${formatBytes(limits.bundleMaxBytes)}`);
    } else if (bundleBytes > limits.bundleWarnBytes) {
      warnings.push(
        `Bundle ZIP ${formatBytes(bundleBytes)} exceeds warning threshold ${formatBytes(limits.bundleWarnBytes)}`,
      );
    }
  }

  return { warnings, errors };
}
