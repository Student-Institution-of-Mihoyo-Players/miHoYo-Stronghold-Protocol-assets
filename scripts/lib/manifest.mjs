import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { isPackPath } from './zip.mjs';
import { isValidSemver } from './version.mjs';

export const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9-]{1,31}$/;
export const MEDIA_PATH_RE = /^(assets|fx|voice)\//;
export const SHA256_RE = /^[0-9a-f]{64}$/;
export const INDEX_FORMAT = 'stronghold-plugin-assets-index';
export const BUNDLE_FILENAME = 'miHoYo-Stronghold-Protocol-assets.zip';

export function sha256Hex(data) {
  return createHash('sha256').update(data).digest('hex');
}

export function sortRecordByKey(obj) {
  const out = {};
  const keys = Object.keys(obj).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  for (const k of keys) out[k] = obj[k];
  return out;
}

export function computeMediaDigest(formalFiles) {
  const entries = Object.entries(formalFiles || {})
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([rel, meta]) => [rel, meta.sha256, meta.bytes]);
  return sha256Hex(Buffer.from(JSON.stringify(entries), 'utf8'));
}

export function loadGameConfig(repoRoot) {
  const file = path.join(repoRoot, 'config', 'game.json');
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (raw.schemaVersion !== 1) throw new Error(`Invalid config/game.json schemaVersion: ${raw.schemaVersion}`);
  if (typeof raw.compatibleGameVersions !== 'string' || !raw.compatibleGameVersions.trim()) {
    throw new Error('config/game.json missing compatibleGameVersions');
  }
  if (!isValidSemver(raw.minGameVersion)) {
    throw new Error(`config/game.json invalid minGameVersion: ${raw.minGameVersion}`);
  }
  if (!Number.isSafeInteger(raw.pluginApi) || raw.pluginApi < 1) {
    throw new Error(`config/game.json invalid pluginApi: ${raw.pluginApi}`);
  }
  return raw;
}

export function loadMasterManifest(repoRoot) {
  const file = path.join(repoRoot, 'manifests', 'manifest.json');
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export function loadPluginManifest(repoRoot, id) {
  const file = path.join(repoRoot, 'manifests', 'plugins', `${id}.json`);
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export function listPluginIdsFromRepo(repoRoot) {
  const ids = new Set();
  const manifestsDir = path.join(repoRoot, 'manifests', 'plugins');
  if (fs.existsSync(manifestsDir)) {
    for (const entry of fs.readdirSync(manifestsDir, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith('.json')) {
        ids.add(entry.name.slice(0, -5));
      }
    }
  }
  const assetsDir = path.join(repoRoot, 'assets');
  if (fs.existsSync(assetsDir)) {
    for (const entry of fs.readdirSync(assetsDir, { withFileTypes: true })) {
      if (entry.isDirectory() && !entry.name.startsWith('.')) ids.add(entry.name);
    }
  }
  return [...ids].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

export function listPluginManifests(repoRoot) {
  const manifestsDir = path.join(repoRoot, 'manifests', 'plugins');
  if (!fs.existsSync(manifestsDir)) return [];
  const list = [];
  for (const entry of fs.readdirSync(manifestsDir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    const doc = JSON.parse(fs.readFileSync(path.join(manifestsDir, entry.name), 'utf8'));
    list.push(doc);
  }
  return list.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/**
 * Recursively scan a plugin's media tree (`assets/<id>` or `archive/<id>`) and return sorted `{ count, bytes, files }`.
 */
export function scanPluginTreeOnDisk(dir) {
  const files = {};
  let count = 0;
  let bytes = 0;
  if (!fs.existsSync(dir)) return { count: 0, bytes: 0, files: {} };
  const rootSt = fs.lstatSync(dir);
  if (rootSt.isSymbolicLink() || !rootSt.isDirectory()) {
    throw new Error(`Media directory is not a regular directory: ${dir}`);
  }

  const walk = (cur, prefix) => {
    const entries = fs
      .readdirSync(cur, { withFileTypes: true })
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (entry.name.startsWith('.')) {
        throw new Error(`Hidden file/directory is not allowed inside media tree: ${path.join(cur, entry.name)}`);
      }
      const full = path.join(cur, entry.name);
      const st = fs.lstatSync(full);
      if (st.isSymbolicLink()) {
        throw new Error(`Symbolic link is not allowed inside media tree: ${full}`);
      }
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (st.isDirectory()) {
        walk(full, rel);
      } else if (st.isFile()) {
        if (!isPackPath(rel) || !MEDIA_PATH_RE.test(rel)) {
          throw new Error(`Invalid media file path "${rel}" in ${dir} (must be under assets/, fx/, or voice/)`);
        }
        const buf = fs.readFileSync(full);
        files[rel] = {
          sha256: sha256Hex(buf),
          bytes: buf.length,
        };
        count += 1;
        bytes += buf.length;
      } else {
        throw new Error(`Non-regular file inside media tree: ${full}`);
      }
    }
  };

  walk(dir, '');
  return { count, bytes, files: sortRecordByKey(files) };
}

export function buildPluginManifestDoc({ id, version, name, pluginClass = 'content', formal, archive }) {
  const formalFiles = sortRecordByKey(formal?.files || {});
  const archiveFiles = sortRecordByKey(archive?.files || {});
  const formalValues = Object.values(formalFiles);
  const archiveValues = Object.values(archiveFiles);
  return {
    schemaVersion: 1,
    id,
    version,
    name: typeof name === 'string' && name.trim() ? name.trim() : id,
    class: pluginClass,
    mediaDigest: computeMediaDigest(formalFiles),
    formal: {
      count: formalValues.length,
      bytes: formalValues.reduce((s, v) => s + v.bytes, 0),
      files: formalFiles,
    },
    archive: {
      count: archiveValues.length,
      bytes: archiveValues.reduce((s, v) => s + v.bytes, 0),
      files: archiveFiles,
    },
  };
}

export function buildMasterManifest({ game, pluginManifests, bundleSha256 = null, bundleBytes = null }) {
  const sorted = [...pluginManifests].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  let formalFiles = 0;
  let formalBytes = 0;
  let archiveFiles = 0;
  let archiveBytes = 0;
  const plugins = sorted.map((p) => {
    formalFiles += p.formal.count;
    formalBytes += p.formal.bytes;
    archiveFiles += p.archive.count;
    archiveBytes += p.archive.bytes;
    return {
      id: p.id,
      version: p.version,
      name: p.name,
      manifest: `manifests/plugins/${p.id}.json`,
      package: `${p.id}-${p.version}-assets.zip`,
      formalFiles: p.formal.count,
      formalBytes: p.formal.bytes,
      archiveFiles: p.archive.count,
      archiveBytes: p.archive.bytes,
      mediaDigest: p.mediaDigest,
    };
  });

  return {
    schemaVersion: 1,
    format: INDEX_FORMAT,
    bundleFilename: BUNDLE_FILENAME,
    bundleSha256,
    bundleBytes,
    game: {
      compatibleGameVersions: game.compatibleGameVersions,
      minGameVersion: game.minGameVersion,
      pluginApi: game.pluginApi,
    },
    totals: {
      plugins: plugins.length,
      formalFiles,
      formalBytes,
      archiveFiles,
      archiveBytes,
    },
    plugins,
  };
}

export function validatePluginManifest(doc, expectedId = null) {
  const errors = [];
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    return ['Plugin manifest is not an object'];
  }
  if (doc.schemaVersion !== 1) errors.push(`Invalid schemaVersion: ${doc.schemaVersion}`);
  if (!PLUGIN_ID_RE.test(doc.id)) errors.push(`Invalid plugin id: ${doc.id}`);
  if (expectedId && doc.id !== expectedId)
    errors.push(`Manifest id ${doc.id} does not match filename id ${expectedId}`);
  if (!isValidSemver(doc.version)) errors.push(`${doc.id}: invalid semver version "${doc.version}"`);
  if (typeof doc.name !== 'string' || !doc.name.trim()) errors.push(`${doc.id}: missing non-empty name`);
  if (typeof doc.class !== 'string' || !doc.class.trim()) errors.push(`${doc.id}: missing class`);

  for (const section of ['formal', 'archive']) {
    const sec = doc[section];
    if (!sec || typeof sec !== 'object') {
      errors.push(`${doc.id}: missing ${section} section`);
      continue;
    }
    const files = sec.files;
    if (!files || typeof files !== 'object' || Array.isArray(files)) {
      errors.push(`${doc.id}: ${section}.files must be an object`);
      continue;
    }
    const keys = Object.keys(files);
    const sortedKeys = [...keys].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    if (keys.some((k, idx) => k !== sortedKeys[idx])) {
      errors.push(`${doc.id}: ${section}.files keys are not sorted lexicographically`);
    }
    let totalBytes = 0;
    for (const [rel, pin] of Object.entries(files)) {
      if (!isPackPath(rel) || !MEDIA_PATH_RE.test(rel)) {
        errors.push(`${doc.id}: invalid ${section} file path "${rel}"`);
      }
      if (!pin || !Number.isSafeInteger(pin.bytes) || pin.bytes < 0 || !SHA256_RE.test(pin.sha256)) {
        errors.push(`${doc.id}: invalid pin for ${section} file "${rel}"`);
      } else {
        totalBytes += pin.bytes;
      }
    }
    if (sec.count !== keys.length)
      errors.push(`${doc.id}: ${section}.count mismatch (${sec.count} !== ${keys.length})`);
    if (sec.bytes !== totalBytes) errors.push(`${doc.id}: ${section}.bytes mismatch (${sec.bytes} !== ${totalBytes})`);
  }

  if (doc.formal && doc.formal.count === 0) {
    errors.push(`${doc.id}: formal.count must be > 0`);
  }
  const expectedDigest = computeMediaDigest(doc.formal?.files || {});
  if (doc.mediaDigest !== expectedDigest) {
    errors.push(`${doc.id}: mediaDigest mismatch (expected ${expectedDigest}, got ${doc.mediaDigest})`);
  }

  return errors;
}

export function validateMasterManifest(doc, pluginManifests, gameConfig) {
  const errors = [];
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    return ['Master manifest is not an object'];
  }
  if (doc.schemaVersion !== 1) errors.push(`Invalid master manifest schemaVersion: ${doc.schemaVersion}`);
  if (doc.format !== INDEX_FORMAT) errors.push(`Invalid master manifest format: ${doc.format}`);
  if (doc.bundleFilename !== BUNDLE_FILENAME) errors.push(`Invalid bundleFilename: ${doc.bundleFilename}`);
  if (doc.bundleSha256 !== null && !SHA256_RE.test(doc.bundleSha256)) {
    errors.push(`Invalid bundleSha256: ${doc.bundleSha256}`);
  }
  if (doc.bundleBytes !== null && (!Number.isSafeInteger(doc.bundleBytes) || doc.bundleBytes <= 0)) {
    errors.push(`Invalid bundleBytes: ${doc.bundleBytes}`);
  }
  if (!doc.game || doc.game.compatibleGameVersions !== gameConfig.compatibleGameVersions) {
    errors.push('Master manifest game.compatibleGameVersions mismatch with config/game.json');
  }
  if (!Array.isArray(doc.plugins)) {
    errors.push('Master manifest plugins must be an array');
    return errors;
  }
  const ids = doc.plugins.map((p) => p.id);
  const sortedIds = [...ids].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  if (ids.some((id, idx) => id !== sortedIds[idx])) {
    errors.push('Master manifest plugins[] is not sorted by id');
  }
  if (new Set(ids).size !== ids.length) {
    errors.push('Master manifest plugins[] contains duplicate ids');
  }
  const byId = new Map(pluginManifests.map((p) => [p.id, p]));
  if (byId.size !== doc.plugins.length) {
    errors.push(`Master manifest plugin count (${doc.plugins.length}) differs from manifests/plugins/ (${byId.size})`);
  }
  let formalFiles = 0;
  let formalBytes = 0;
  let archiveFiles = 0;
  let archiveBytes = 0;
  for (const entry of doc.plugins) {
    const pm = byId.get(entry.id);
    if (!pm) {
      errors.push(`Master manifest references missing plugin manifest: ${entry.id}`);
      continue;
    }
    if (entry.version !== pm.version) errors.push(`${entry.id}: version mismatch in master manifest`);
    if (entry.name !== pm.name) errors.push(`${entry.id}: name mismatch in master manifest`);
    if (entry.package !== `${pm.id}-${pm.version}-assets.zip`) {
      errors.push(`${entry.id}: package filename mismatch in master manifest`);
    }
    if (entry.formalFiles !== pm.formal.count || entry.formalBytes !== pm.formal.bytes) {
      errors.push(`${entry.id}: formal totals mismatch in master manifest`);
    }
    if (entry.archiveFiles !== pm.archive.count || entry.archiveBytes !== pm.archive.bytes) {
      errors.push(`${entry.id}: archive totals mismatch in master manifest`);
    }
    if (entry.mediaDigest !== pm.mediaDigest) {
      errors.push(`${entry.id}: mediaDigest mismatch in master manifest`);
    }
    formalFiles += pm.formal.count;
    formalBytes += pm.formal.bytes;
    archiveFiles += pm.archive.count;
    archiveBytes += pm.archive.bytes;
  }
  if (
    !doc.totals ||
    doc.totals.plugins !== doc.plugins.length ||
    doc.totals.formalFiles !== formalFiles ||
    doc.totals.formalBytes !== formalBytes ||
    doc.totals.archiveFiles !== archiveFiles ||
    doc.totals.archiveBytes !== archiveBytes
  ) {
    errors.push('Master manifest totals mismatch');
  }
  return errors;
}

export function serializeJson(doc) {
  return `${JSON.stringify(doc, null, 2)}\n`;
}
