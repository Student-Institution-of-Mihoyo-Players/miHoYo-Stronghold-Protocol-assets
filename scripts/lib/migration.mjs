import fs from 'node:fs';
import path from 'node:path';
import {
  MEDIA_PATH_RE,
  PLUGIN_ID_RE,
  SHA256_RE,
  buildMasterManifest,
  buildPluginManifestDoc,
  loadGameConfig,
  serializeJson,
  sha256Hex,
} from './manifest.mjs';
import { runTransaction } from './transaction.mjs';
import { isValidSemver } from './version.mjs';
import { isPackPath } from './zip.mjs';

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function resolveDisplayName(pluginJson, id) {
  if (typeof pluginJson.name === 'string' && pluginJson.name.trim()) return pluginJson.name.trim();
  if (typeof pluginJson.englishName === 'string' && pluginJson.englishName.trim()) return pluginJson.englishName.trim();
  if (pluginJson.name && typeof pluginJson.name === 'object') {
    const en = typeof pluginJson.name.en === 'string' ? pluginJson.name.en.trim() : '';
    const zh = typeof pluginJson.name.zh === 'string' ? pluginJson.name.zh.trim() : '';
    if (en) return en;
    if (zh) return zh;
  }
  return id;
}

function findReleaseLockFile(gameRepoRoot, id) {
  const candidates = [`tools/assets/${id}-release.json`];
  if (id === 'hsr-march-test') candidates.push('tools/assets/march7-release.json');
  for (const rel of candidates) {
    const full = path.join(gameRepoRoot, rel);
    if (fs.existsSync(full)) return { rel, full };
  }
  return null;
}

function collectMediaFilesOnDisk(pluginDir) {
  const result = new Map();
  for (const top of ['assets', 'fx', 'voice']) {
    const topDir = path.join(pluginDir, top);
    if (!fs.existsSync(topDir)) continue;
    const topSt = fs.lstatSync(topDir);
    if (topSt.isSymbolicLink() || !topSt.isDirectory()) {
      throw new Error(`Invalid media directory in ${pluginDir}: ${top}`);
    }
    const walk = (cur, prefix) => {
      const entries = fs
        .readdirSync(cur, { withFileTypes: true })
        .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      for (const entry of entries) {
        if (entry.name.startsWith('.')) {
          throw new Error(`Hidden entry inside plugin media directory: ${path.join(cur, entry.name)}`);
        }
        const full = path.join(cur, entry.name);
        const st = fs.lstatSync(full);
        if (st.isSymbolicLink()) {
          throw new Error(`Symbolic link inside plugin media directory: ${full}`);
        }
        const rel = `${prefix}/${entry.name}`;
        if (st.isDirectory()) {
          walk(full, rel);
        } else if (st.isFile()) {
          if (!isPackPath(rel) || !MEDIA_PATH_RE.test(rel)) {
            throw new Error(`Invalid media path "${rel}" in ${pluginDir}`);
          }
          result.set(rel, full);
        } else {
          throw new Error(`Non-regular file inside plugin media directory: ${full}`);
        }
      }
    };
    walk(topDir, top);
  }
  return result;
}

function collectExistingFilesUnder(rootDir) {
  const out = [];
  if (!fs.existsSync(rootDir)) return out;
  const walk = (cur) => {
    for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
      const full = path.join(cur, entry.name);
      const st = fs.lstatSync(full);
      if (st.isDirectory()) walk(full);
      else if (st.isFile()) out.push(full);
    }
  };
  walk(rootDir);
  return out;
}

/**
 * Migrate all first-party locked-media plugins from a `miHoYo-Stronghold-Protocol` checkout
 * into `assets/<id>/`, `archive/<id>/`, and `manifests/`.
 */
export function migrateFromGameRepo({
  gameRepoRoot,
  assetsRepoRoot,
  dryRun = false,
  onAfterStageFailureTest = null,
} = {}) {
  const resolvedGame = path.resolve(gameRepoRoot);
  const resolvedAssets = path.resolve(assetsRepoRoot);
  const pluginsDir = path.join(resolvedGame, 'plugins');
  if (!fs.existsSync(pluginsDir)) {
    throw new Error(`Game repo plugins directory not found: ${pluginsDir}`);
  }

  const gameConfig = loadGameConfig(resolvedAssets);
  const entries = fs
    .readdirSync(pluginsDir, { withFileTypes: true })
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  const pluginManifests = [];
  const ops = [];
  const targetFormalPaths = new Set();
  const targetArchivePaths = new Set();
  const targetManifestPaths = new Set();
  const summary = [];

  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    if (entry.name.startsWith('_') || entry.name.startsWith('.')) continue;
    if (!PLUGIN_ID_RE.test(entry.name)) continue;

    const id = entry.name;
    const pluginDir = path.join(pluginsDir, id);
    const pluginJsonPath = path.join(pluginDir, 'plugin.json');
    const localLockPath = path.join(pluginDir, 'plugin.lock.json');
    if (!fs.existsSync(pluginJsonPath) || !fs.existsSync(localLockPath)) continue;

    const pluginJson = readJson(pluginJsonPath);
    if (!isValidSemver(pluginJson.version)) {
      throw new Error(`${id}: invalid plugin.json version "${pluginJson.version}"`);
    }

    const releaseLock = findReleaseLockFile(resolvedGame, id);
    let lockedEntries;
    if (releaseLock) {
      const relDoc = readJson(releaseLock.full);
      if (relDoc.id !== id || relDoc.version !== pluginJson.version) {
        throw new Error(`${id}: release lock ${releaseLock.rel} mismatch with plugin.json`);
      }
      lockedEntries = Object.entries(relDoc.files || {}).filter(([rel]) => MEDIA_PATH_RE.test(rel));
    } else {
      const lockDoc = readJson(localLockPath);
      if (lockDoc.id !== id || lockDoc.version !== pluginJson.version) {
        throw new Error(`${id}: plugin.lock.json mismatch with plugin.json`);
      }
      lockedEntries = Object.entries(lockDoc.files || {}).filter(([rel]) => MEDIA_PATH_RE.test(rel));
    }

    if (lockedEntries.length === 0) continue;

    const lockedMap = new Map();
    for (const [rel, pin] of lockedEntries) {
      if (!isPackPath(rel) || !pin || !Number.isSafeInteger(pin.bytes) || !SHA256_RE.test(pin.sha256)) {
        throw new Error(`${id}: invalid lock entry "${rel}"`);
      }
      lockedMap.set(rel, pin);
    }

    const diskMedia = collectMediaFilesOnDisk(pluginDir);
    const formalFiles = {};
    const archiveFiles = {};

    for (const [rel, pin] of lockedMap.entries()) {
      const srcPath = diskMedia.get(rel);
      if (!srcPath) {
        throw new Error(`${id}: locked media file missing on disk: ${rel}`);
      }
      const data = fs.readFileSync(srcPath);
      const actualSha = sha256Hex(data);
      if (data.length !== pin.bytes || actualSha !== pin.sha256) {
        throw new Error(
          `${id}: locked media file "${rel}" SHA-256/size mismatch (expected ${pin.sha256}/${pin.bytes}, got ${actualSha}/${data.length})`,
        );
      }
      formalFiles[rel] = { sha256: actualSha, bytes: data.length };
      const destPath = path.join(resolvedAssets, 'assets', id, rel);
      targetFormalPaths.add(path.resolve(destPath));
      ops.push({ type: 'write', path: destPath, data });
    }

    for (const [rel, srcPath] of diskMedia.entries()) {
      if (lockedMap.has(rel)) continue;
      const data = fs.readFileSync(srcPath);
      const actualSha = sha256Hex(data);
      archiveFiles[rel] = { sha256: actualSha, bytes: data.length };
      const destPath = path.join(resolvedAssets, 'archive', id, rel);
      targetArchivePaths.add(path.resolve(destPath));
      ops.push({ type: 'write', path: destPath, data });
    }

    const manifestDoc = buildPluginManifestDoc({
      id,
      version: pluginJson.version,
      name: resolveDisplayName(pluginJson, id),
      pluginClass:
        typeof pluginJson.class === 'string' && pluginJson.class.trim() ? pluginJson.class.trim() : 'content',
      formal: { files: formalFiles },
      archive: { files: archiveFiles },
    });
    pluginManifests.push(manifestDoc);

    const manifestPath = path.join(resolvedAssets, 'manifests', 'plugins', `${id}.json`);
    targetManifestPaths.add(path.resolve(manifestPath));
    ops.push({ type: 'write', path: manifestPath, data: serializeJson(manifestDoc) });

    summary.push({
      id,
      version: manifestDoc.version,
      name: manifestDoc.name,
      class: manifestDoc.class,
      formalFiles: manifestDoc.formal.count,
      formalBytes: manifestDoc.formal.bytes,
      archiveFiles: manifestDoc.archive.count,
      archiveBytes: manifestDoc.archive.bytes,
      lockSource: releaseLock ? releaseLock.rel : `plugins/${id}/plugin.lock.json`,
    });
  }

  for (const existing of collectExistingFilesUnder(path.join(resolvedAssets, 'assets'))) {
    if (!targetFormalPaths.has(path.resolve(existing))) {
      ops.push({ type: 'delete', path: existing });
    }
  }
  for (const existing of collectExistingFilesUnder(path.join(resolvedAssets, 'archive'))) {
    if (!targetArchivePaths.has(path.resolve(existing))) {
      ops.push({ type: 'delete', path: existing });
    }
  }
  for (const existing of collectExistingFilesUnder(path.join(resolvedAssets, 'manifests', 'plugins'))) {
    if (!targetManifestPaths.has(path.resolve(existing))) {
      ops.push({ type: 'delete', path: existing });
    }
  }

  const masterManifest = buildMasterManifest({
    game: gameConfig,
    pluginManifests,
    bundleSha256: null,
    bundleBytes: null,
  });
  ops.push({
    type: 'write',
    path: path.join(resolvedAssets, 'manifests', 'manifest.json'),
    data: serializeJson(masterManifest),
  });

  if (!dryRun) {
    runTransaction(ops, {
      onBeforeCommit: onAfterStageFailureTest || undefined,
    });
  }

  return {
    dryRun,
    gameRepoRoot: resolvedGame,
    assetsRepoRoot: resolvedAssets,
    totals: masterManifest.totals,
    plugins: summary,
    masterManifest,
  };
}
