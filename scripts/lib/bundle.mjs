import fs from 'node:fs';
import { DEFAULT_LIMITS } from './limits.mjs';
import { PLUGIN_ID_RE, SHA256_RE, MEDIA_PATH_RE, sha256Hex } from './manifest.mjs';
import { isValidSemver } from './version.mjs';
import { readZip, zipFiles, isPackPath } from './zip.mjs';

export const BUNDLE_FORMAT = 'stronghold-plugin-assets';
export const BUNDLE_SCHEMA_VERSION = 1;
export const BUNDLE_FILENAME = 'miHoYo-Stronghold-Protocol-assets.zip';

function resolveGeneratedAt(explicit) {
  if (explicit === null) return undefined;
  if (typeof explicit === 'string' && explicit.trim()) return explicit.trim();
  const epoch = process.env.SOURCE_DATE_EPOCH;
  if (epoch !== undefined && String(epoch).trim() !== '') {
    const n = Number(epoch);
    if (!Number.isFinite(n)) throw new Error(`Invalid SOURCE_DATE_EPOCH: ${epoch}`);
    return new Date(n * 1000).toISOString();
  }
  return undefined;
}

/**
 * Create the outer bundle `manifest.json` object.
 * `generatedAt` is omitted unless explicitly provided or `SOURCE_DATE_EPOCH` is set.
 */
export function createBundleManifest({ plugins, game, generatedAt } = {}) {
  if (!Array.isArray(plugins)) throw new Error('createBundleManifest requires plugins[]');
  const sorted = [...plugins]
    .map((p) => ({
      id: p.id,
      version: p.version,
      name: p.name,
      package: p.package || `${p.id}-${p.version}-assets.zip`,
      bytes: p.bytes,
      sha256: p.sha256,
      formalFiles: p.formalFiles,
      formalBytes: p.formalBytes,
    }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const doc = {
    format: BUNDLE_FORMAT,
    schemaVersion: BUNDLE_SCHEMA_VERSION,
    gameRepo: game?.gameRepo || 'Student-Institution-of-Mihoyo-Players/miHoYo-Stronghold-Protocol',
    compatibleGameVersions: game?.compatibleGameVersions || '>=0.4.0 <0.5.0',
    minGameVersion: game?.minGameVersion || '0.4.0',
  };
  const ts = resolveGeneratedAt(generatedAt);
  if (ts !== undefined) doc.generatedAt = ts;
  doc.pluginCount = sorted.length;
  doc.plugins = sorted;
  return doc;
}

/**
 * Build the complete V5 single-ZIP asset bundle (`manifest.json` + STORE inner `<id>-<version>-assets.zip`).
 */
export function createAssetBundle({ plugins, game, generatedAt } = {}) {
  if (!Array.isArray(plugins)) throw new Error('createAssetBundle requires plugins[]');
  const built = plugins.map((p) => {
    const pkgName = p.package || `${p.id}-${p.version}-assets.zip`;
    const zipBuffer = Buffer.isBuffer(p.zipBuffer) ? p.zipBuffer : zipFiles(p.files || []);
    const sha256 = sha256Hex(zipBuffer);
    return {
      id: p.id,
      version: p.version,
      name: p.name,
      package: pkgName,
      bytes: zipBuffer.length,
      sha256,
      formalFiles: p.formalFiles ?? (Array.isArray(p.files) ? p.files.length : 0),
      formalBytes: p.formalBytes ?? (Array.isArray(p.files) ? p.files.reduce((sum, f) => sum + f.data.length, 0) : 0),
      zipBuffer,
    };
  });

  const sorted = [...built].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const manifest = createBundleManifest({ plugins: sorted, game, generatedAt });
  const manifestBuffer = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  const entries = [
    { name: 'manifest.json', data: manifestBuffer },
    ...sorted.map((p) => ({ name: p.package, data: p.zipBuffer })),
  ];
  const zipBuffer = zipFiles(entries);
  return { manifest, manifestBuffer, zipBuffer, entries };
}

/**
 * Parse outer bundle ZIP, enforcing outer size limits, ZIP security rules, and strict 2-layer structure.
 */
export function readAssetBundle(zipBuffer, limits = DEFAULT_LIMITS) {
  const buf = Buffer.isBuffer(zipBuffer) ? zipBuffer : Buffer.from(zipBuffer);
  if (buf.length > limits.bundleMaxBytes) {
    throw new Error(`Bundle ZIP size ${buf.length} exceeds hard limit ${limits.bundleMaxBytes}`);
  }
  const entries = readZip(buf, {
    maxFiles: limits.maxPlugins + 1,
    maxBytes: limits.bundleMaxBytes,
  });

  let manifestEntry = null;
  const packages = new Map();
  for (const entry of entries) {
    if (entry.name.includes('/')) {
      throw new Error(`Outer bundle must be 2-layer only; unexpected nested path "${entry.name}"`);
    }
    if (entry.name === 'manifest.json') {
      manifestEntry = entry;
      continue;
    }
    if (!entry.name.endsWith('.zip')) {
      throw new Error(`Unexpected non-zip entry in outer bundle: "${entry.name}"`);
    }
    packages.set(entry.name, entry.data);
  }

  if (!manifestEntry) {
    throw new Error('Outer bundle is missing manifest.json');
  }
  if (manifestEntry.data.length > limits.manifestMaxBytes) {
    throw new Error(
      `Outer bundle manifest.json (${manifestEntry.data.length} B) exceeds limit ${limits.manifestMaxBytes}`,
    );
  }
  if (packages.size > limits.maxPlugins) {
    throw new Error(`Outer bundle contains ${packages.size} plugins, exceeding limit ${limits.maxPlugins}`);
  }

  let manifest;
  try {
    manifest = JSON.parse(manifestEntry.data.toString('utf8'));
  } catch (error) {
    throw new Error(`Outer bundle manifest.json is not valid JSON: ${error.message}`);
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Error('Outer bundle manifest.json must be a JSON object');
  }
  if (Array.isArray(manifest.plugins) && manifest.plugins.length > limits.maxPlugins) {
    throw new Error(
      `Outer bundle manifest declares ${manifest.plugins.length} plugins, exceeding ${limits.maxPlugins}`,
    );
  }

  return { manifest, packages };
}

function normalizeExpectedMap(expectedPlugins) {
  if (!expectedPlugins) return null;
  if (expectedPlugins instanceof Map) return expectedPlugins;
  if (Array.isArray(expectedPlugins)) return new Map(expectedPlugins.map((p) => [p.id, p]));
  if (typeof expectedPlugins === 'object') return new Map(Object.entries(expectedPlugins));
  return null;
}

/**
 * Verify an outer bundle ZIP end-to-end (outer structure, manifest schema, inner ZIP hashes/sizes,
 * inner file limits, and optional expected plugin file pin parity).
 */
export function verifyAssetBundle(zipBuffer, { expectedPlugins = null, limits = DEFAULT_LIMITS } = {}) {
  const errors = [];
  let manifest = null;
  let packages = new Map();

  try {
    const parsed = readAssetBundle(zipBuffer, limits);
    manifest = parsed.manifest;
    packages = parsed.packages;
  } catch (error) {
    return { ok: false, manifest: null, packages: new Map(), errors: [error.message] };
  }

  if (manifest.format !== BUNDLE_FORMAT) {
    errors.push(`Invalid bundle format "${manifest.format}" (expected "${BUNDLE_FORMAT}")`);
  }
  if (manifest.schemaVersion !== BUNDLE_SCHEMA_VERSION) {
    errors.push(`Invalid bundle schemaVersion "${manifest.schemaVersion}" (expected ${BUNDLE_SCHEMA_VERSION})`);
  }
  if (typeof manifest.compatibleGameVersions !== 'string' || !manifest.compatibleGameVersions.trim()) {
    errors.push('Bundle manifest missing compatibleGameVersions');
  }
  if (manifest.minGameVersion !== undefined && !isValidSemver(manifest.minGameVersion)) {
    errors.push(`Bundle manifest invalid minGameVersion: ${manifest.minGameVersion}`);
  }
  if (!Array.isArray(manifest.plugins)) {
    errors.push('Bundle manifest plugins must be an array');
    return { ok: false, manifest, packages, errors };
  }
  if (manifest.pluginCount !== manifest.plugins.length) {
    errors.push(
      `Bundle manifest pluginCount (${manifest.pluginCount}) does not match plugins.length (${manifest.plugins.length})`,
    );
  }
  if (manifest.plugins.length > limits.maxPlugins) {
    errors.push(`Bundle manifest plugin count (${manifest.plugins.length}) exceeds maxPlugins (${limits.maxPlugins})`);
  }

  const seenIds = new Set();
  const seenPackages = new Set();
  let prevId = '';
  let totalFormalBytes = 0;

  for (const entry of manifest.plugins) {
    if (!entry || typeof entry !== 'object') {
      errors.push('Bundle manifest contains malformed plugin entry');
      continue;
    }
    if (!PLUGIN_ID_RE.test(entry.id)) {
      errors.push(`Invalid plugin id in bundle manifest: "${entry.id}"`);
      continue;
    }
    if (seenIds.has(entry.id)) {
      errors.push(`Duplicate plugin id in bundle manifest: "${entry.id}"`);
      continue;
    }
    seenIds.add(entry.id);
    if (prevId && entry.id < prevId) {
      errors.push(`Bundle manifest plugins[] is not sorted by id ("${entry.id}" after "${prevId}")`);
    }
    prevId = entry.id;

    if (!isValidSemver(entry.version)) {
      errors.push(`${entry.id}: invalid semver "${entry.version}"`);
    }
    if (typeof entry.name !== 'string' || !entry.name.trim()) {
      errors.push(`${entry.id}: missing non-empty name`);
    }
    const expectedPkg = `${entry.id}-${entry.version}-assets.zip`;
    if (entry.package !== expectedPkg) {
      errors.push(`${entry.id}: package "${entry.package}" does not match "${expectedPkg}"`);
    }
    if (!Number.isSafeInteger(entry.bytes) || entry.bytes <= 0) {
      errors.push(`${entry.id}: invalid bytes (${entry.bytes})`);
    }
    if (!SHA256_RE.test(entry.sha256)) {
      errors.push(`${entry.id}: invalid sha256 (${entry.sha256})`);
    }
    if (seenPackages.has(entry.package)) {
      errors.push(`Duplicate package reference in bundle manifest: "${entry.package}"`);
    }
    seenPackages.add(entry.package);

    const pkgBuf = packages.get(entry.package);
    if (!pkgBuf) {
      errors.push(`${entry.id}: missing inner package "${entry.package}" in outer bundle`);
      continue;
    }
    if (pkgBuf.length !== entry.bytes) {
      errors.push(`${entry.id}: inner package size ${pkgBuf.length} does not match manifest bytes ${entry.bytes}`);
    }
    if (pkgBuf.length > limits.innerZipMaxBytes) {
      errors.push(`${entry.id}: inner package size ${pkgBuf.length} exceeds limit ${limits.innerZipMaxBytes}`);
    }
    const actualSha = sha256Hex(pkgBuf);
    if (actualSha !== entry.sha256) {
      errors.push(`${entry.id}: inner package sha256 mismatch (${actualSha} !== ${entry.sha256})`);
    }

    try {
      const innerEntries = readZip(pkgBuf, {
        maxFiles: limits.maxPluginEntries,
        maxBytes: limits.installedTotalMaxBytes,
      });
      let pluginFormalBytes = 0;
      for (const file of innerEntries) {
        if (!isPackPath(file.name) || !MEDIA_PATH_RE.test(file.name)) {
          errors.push(`${entry.id}: unexpected inner file path "${file.name}"`);
        }
        if (file.data.length > limits.formalFileMaxBytes) {
          errors.push(
            `${entry.id}/${file.name}: file size ${file.data.length} exceeds formalFileMaxBytes ${limits.formalFileMaxBytes}`,
          );
        }
        pluginFormalBytes += file.data.length;
      }
      totalFormalBytes += pluginFormalBytes;
    } catch (error) {
      errors.push(`${entry.id}: unreadable inner ZIP (${error.message})`);
    }
  }

  for (const pkgName of packages.keys()) {
    if (!seenPackages.has(pkgName)) {
      errors.push(`Unreferenced orphan inner ZIP in outer bundle: "${pkgName}"`);
    }
  }

  if (totalFormalBytes > limits.installedTotalMaxBytes) {
    errors.push(`Total installed formal bytes ${totalFormalBytes} exceeds limit ${limits.installedTotalMaxBytes}`);
  }

  const expectedMap = normalizeExpectedMap(expectedPlugins);
  if (expectedMap) {
    for (const [id, exp] of expectedMap.entries()) {
      const entry = manifest.plugins.find((p) => p.id === id);
      if (!entry) {
        errors.push(`Expected plugin "${id}" is missing from bundle manifest`);
        continue;
      }
      if (exp.version && entry.version !== exp.version) {
        errors.push(`${id}: bundle version "${entry.version}" !== expected "${exp.version}"`);
      }
      const pkgBuf = packages.get(entry.package);
      if (!pkgBuf) continue;
      try {
        const innerEntries = readZip(pkgBuf, {
          maxFiles: limits.maxPluginEntries,
          maxBytes: limits.installedTotalMaxBytes,
        });
        const expectedFiles = exp.formal?.files || exp.files || {};
        const byName = new Map(innerEntries.map((e) => [e.name, e.data]));
        const expNames = Object.keys(expectedFiles);
        for (const rel of expNames) {
          const data = byName.get(rel);
          if (!data) {
            errors.push(`${id}: inner ZIP missing expected file "${rel}"`);
            continue;
          }
          const pin = expectedFiles[rel];
          if (data.length !== pin.bytes || sha256Hex(data) !== pin.sha256) {
            errors.push(`${id}: inner ZIP file "${rel}" hash/size mismatch`);
          }
        }
        for (const rel of byName.keys()) {
          if (!Object.prototype.hasOwnProperty.call(expectedFiles, rel)) {
            errors.push(`${id}: inner ZIP contains unexpected file "${rel}"`);
          }
        }
      } catch {
        // Already reported above.
      }
    }
    for (const entry of manifest.plugins) {
      if (!expectedMap.has(entry.id)) {
        errors.push(`Bundle contains unexpected plugin "${entry.id}"`);
      }
    }
  }

  return { ok: errors.length === 0, manifest, packages, errors };
}

/**
 * Inspect an existing bundle archive on disk and return reusable inner ZIP buffers
 * for plugins whose metadata, SHA-256, and inner file pins match `desiredPlugins`.
 */
export function getReusablePackages(existingBundlePath, desiredPlugins, manifestById = null, limits = DEFAULT_LIMITS) {
  const reusable = new Map();
  if (!existingBundlePath || !fs.existsSync(existingBundlePath)) return reusable;

  let parsed;
  try {
    parsed = readAssetBundle(fs.readFileSync(existingBundlePath), limits);
  } catch {
    return reusable;
  }

  if (parsed.manifest?.format !== BUNDLE_FORMAT || parsed.manifest?.schemaVersion !== BUNDLE_SCHEMA_VERSION) {
    return reusable;
  }
  if (!Array.isArray(parsed.manifest.plugins)) return reusable;

  const existingById = new Map(parsed.manifest.plugins.map((p) => [p.id, p]));
  const desiredMap = manifestById instanceof Map ? manifestById : new Map(desiredPlugins.map((p) => [p.id, p]));

  for (const desired of desiredPlugins) {
    const pluginDoc = desiredMap.get(desired.id) || desired;
    const prev = existingById.get(pluginDoc.id);
    if (!prev) continue;
    const expectedPkg = `${pluginDoc.id}-${pluginDoc.version}-assets.zip`;
    if (
      prev.version !== pluginDoc.version ||
      prev.name !== pluginDoc.name ||
      prev.package !== expectedPkg ||
      prev.formalFiles !== pluginDoc.formal.count ||
      prev.formalBytes !== pluginDoc.formal.bytes
    ) {
      continue;
    }
    const zipBuf = parsed.packages.get(expectedPkg);
    if (!zipBuf || zipBuf.length !== prev.bytes || zipBuf.length > limits.innerZipMaxBytes) continue;
    if (sha256Hex(zipBuf) !== prev.sha256) continue;

    try {
      const inner = readZip(zipBuf, {
        maxFiles: limits.maxPluginEntries,
        maxBytes: limits.installedTotalMaxBytes,
      });
      const expectedFiles = pluginDoc.formal.files;
      const expectedCount = Object.keys(expectedFiles).length;
      if (inner.length !== expectedCount) continue;
      let match = true;
      for (const item of inner) {
        const pin = expectedFiles[item.name];
        if (!pin || item.data.length !== pin.bytes || sha256Hex(item.data) !== pin.sha256) {
          match = false;
          break;
        }
      }
      if (!match) continue;
      reusable.set(pluginDoc.id, {
        zipBuffer: zipBuf,
        bytes: zipBuf.length,
        sha256: prev.sha256,
        entry: prev,
      });
    } catch {
      continue;
    }
  }

  return reusable;
}
