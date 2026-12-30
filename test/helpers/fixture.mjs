import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { buildMasterManifest, buildPluginManifestDoc, serializeJson, sha256Hex } from '../../scripts/lib/manifest.mjs';
import { DEFAULT_LIMITS } from '../../scripts/lib/limits.mjs';

export function makeTempDir(prefix = 'sp-assets-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function writeFileRec(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
}

export function createSyntheticAssetsRepo({
  plugins = [
    {
      id: 'alpha-pack',
      version: '1.0.0',
      name: 'Alpha Pack',
      formal: { 'assets/art/a.png': Buffer.from('PNG_ALPHA_1'), 'assets/data/info.json': Buffer.from('{"ok":true}') },
      archive: { 'assets/raw/src.png': Buffer.from('RAW_ALPHA_ARCHIVE') },
    },
    {
      id: 'beta-pack',
      version: '0.2.0',
      name: 'Beta Pack',
      formal: { 'voice/v1.ogg': Buffer.from('OGG_BETA_1'), 'fx/hit.png': Buffer.from('FX_BETA_1') },
      archive: {},
    },
  ],
  limitsOverride = {},
  gameOverride = {},
} = {}) {
  const root = makeTempDir('sp-assets-repo-');
  const gameConfig = {
    schemaVersion: 1,
    gameRepo: 'Student-Institution-of-Mihoyo-Players/miHoYo-Stronghold-Protocol',
    compatibleGameVersions: '>=0.4.0 <0.5.0',
    minGameVersion: '0.4.0',
    pluginApi: 3,
    ...gameOverride,
  };
  const limits = { ...DEFAULT_LIMITS, ...limitsOverride };
  writeFileRec(path.join(root, 'config', 'game.json'), serializeJson(gameConfig));
  writeFileRec(path.join(root, 'config', 'limits.json'), serializeJson(limits));

  const pluginManifests = [];
  for (const p of plugins) {
    const formalFiles = {};
    for (const [rel, buf] of Object.entries(p.formal || {})) {
      const data = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
      writeFileRec(path.join(root, 'assets', p.id, rel), data);
      formalFiles[rel] = { sha256: sha256Hex(data), bytes: data.length };
    }
    const archiveFiles = {};
    for (const [rel, buf] of Object.entries(p.archive || {})) {
      const data = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
      writeFileRec(path.join(root, 'archive', p.id, rel), data);
      archiveFiles[rel] = { sha256: sha256Hex(data), bytes: data.length };
    }
    const doc = buildPluginManifestDoc({
      id: p.id,
      version: p.version,
      name: p.name || p.id,
      pluginClass: p.class || 'script',
      formal: { files: formalFiles },
      archive: { files: archiveFiles },
    });
    pluginManifests.push(doc);
    writeFileRec(path.join(root, 'manifests', 'plugins', `${p.id}.json`), serializeJson(doc));
  }

  const master = buildMasterManifest({ game: gameConfig, pluginManifests });
  writeFileRec(path.join(root, 'manifests', 'manifest.json'), serializeJson(master));
  return { root, gameConfig, limits, pluginManifests, master };
}

export function createSyntheticGameRepo(plugins) {
  const root = makeTempDir('sp-game-repo-');
  for (const p of plugins) {
    const dir = path.join(root, 'plugins', p.id);
    const lockFiles = {};
    for (const [rel, buf] of Object.entries(p.locked || {})) {
      const data = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
      writeFileRec(path.join(dir, rel), data);
      lockFiles[rel] = { sha256: createHash('sha256').update(data).digest('hex'), bytes: data.length };
    }
    for (const [rel, buf] of Object.entries(p.unlocked || {})) {
      const data = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
      writeFileRec(path.join(dir, rel), data);
    }
    writeFileRec(
      path.join(dir, 'plugin.json'),
      serializeJson({
        manifest: 2,
        id: p.omitId ? undefined : p.id,
        name: p.name || { en: p.id, zh: p.id },
        version: p.version,
        app: '>=0.4.0 <0.5.0',
        api: 3,
        class: p.class || 'script',
      }),
    );
    writeFileRec(
      path.join(dir, 'plugin.lock.json'),
      serializeJson({
        id: p.id,
        version: p.version,
        files: lockFiles,
      }),
    );
    if (p.releaseLockPath) {
      writeFileRec(
        path.join(root, p.releaseLockPath),
        serializeJson({
          id: p.id,
          version: p.version,
          files: lockFiles,
        }),
      );
    }
  }
  return root;
}
