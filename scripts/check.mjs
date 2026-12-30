import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { BUNDLE_FILENAME, verifyAssetBundle } from './lib/bundle.mjs';
import { checkBundleSizeLimits, checkPluginSizeLimits, formatBytes, loadLimits } from './lib/limits.mjs';
import {
  listPluginIdsFromRepo,
  listPluginManifests,
  loadGameConfig,
  loadMasterManifest,
  scanPluginTreeOnDisk,
  sha256Hex,
  validateMasterManifest,
  validatePluginManifest,
} from './lib/manifest.mjs';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));

function parseCheckArgs(argv) {
  let requireDist = false;
  let jsonOut = false;
  for (const arg of argv) {
    if (arg === '--require-dist') requireDist = true;
    else if (arg === '--json') jsonOut = true;
    else throw new Error(`Unknown option: ${arg}`);
  }
  return { requireDist, jsonOut };
}

function diffTreeAgainstManifest(id, sectionName, diskTree, manifestSection) {
  const errors = [];
  const expectedFiles = manifestSection?.files || {};
  const actualFiles = diskTree?.files || {};

  for (const [rel, pin] of Object.entries(expectedFiles)) {
    const actual = actualFiles[rel];
    if (!actual) {
      errors.push(`${id} (${sectionName}): missing file on disk "${rel}"`);
    } else if (actual.bytes !== pin.bytes || actual.sha256 !== pin.sha256) {
      errors.push(`${id} (${sectionName}): file mismatch on disk "${rel}"`);
    }
  }
  for (const rel of Object.keys(actualFiles)) {
    if (!Object.prototype.hasOwnProperty.call(expectedFiles, rel)) {
      errors.push(`${id} (${sectionName}): extra unindexed file on disk "${rel}"`);
    }
  }
  return errors;
}

export function runCheck({ repoRoot = REPO_ROOT, requireDist = false } = {}) {
  const resolvedRoot = path.resolve(repoRoot);
  const errors = [];
  const warnings = [];

  if (fs.existsSync(path.join(resolvedRoot, '.cache'))) {
    errors.push('Prohibited .cache/ directory exists in assets repository');
  }

  let gameConfig = null;
  let limits = null;
  try {
    gameConfig = loadGameConfig(resolvedRoot);
  } catch (error) {
    errors.push(`config/game.json: ${error.message}`);
  }
  try {
    limits = loadLimits(resolvedRoot);
  } catch (error) {
    errors.push(`config/limits.json: ${error.message}`);
  }

  const pluginManifests = listPluginManifests(resolvedRoot);
  const manifestById = new Map(pluginManifests.map((p) => [p.id, p]));
  const repoIds = listPluginIdsFromRepo(resolvedRoot);
  const archiveDir = path.join(resolvedRoot, 'archive');
  const archiveIds = fs.existsSync(archiveDir)
    ? fs
        .readdirSync(archiveDir, { withFileTypes: true })
        .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
        .map((e) => e.name)
    : [];

  for (const id of new Set([...repoIds, ...archiveIds])) {
    if (!manifestById.has(id)) {
      errors.push(`Missing manifest file manifests/plugins/${id}.json for disk folder "${id}"`);
    }
  }

  for (const pm of pluginManifests) {
    errors.push(...validatePluginManifest(pm, pm.id));
    try {
      const formalDisk = scanPluginTreeOnDisk(path.join(resolvedRoot, 'assets', pm.id));
      errors.push(...diffTreeAgainstManifest(pm.id, 'formal', formalDisk, pm.formal));
    } catch (error) {
      errors.push(`${pm.id} (formal): ${error.message}`);
    }
    try {
      const archiveDisk = scanPluginTreeOnDisk(path.join(resolvedRoot, 'archive', pm.id));
      errors.push(...diffTreeAgainstManifest(pm.id, 'archive', archiveDisk, pm.archive));
    } catch (error) {
      errors.push(`${pm.id} (archive): ${error.message}`);
    }
  }

  const masterManifest = loadMasterManifest(resolvedRoot);
  if (!masterManifest) {
    errors.push('Missing manifests/manifest.json');
  } else if (gameConfig) {
    errors.push(...validateMasterManifest(masterManifest, pluginManifests, gameConfig));
  }

  let bundleInfo = null;
  const distDir = path.join(resolvedRoot, 'dist');
  const distPath = path.join(distDir, BUNDLE_FILENAME);
  let innerSizeMap = new Map();

  if (requireDist) {
    if (!fs.existsSync(distPath)) {
      errors.push(`Missing required dist bundle: dist/${BUNDLE_FILENAME}`);
    } else {
      const distEntries = fs.readdirSync(distDir, { withFileTypes: true }).map((e) => e.name);
      const stray = distEntries.filter((name) => name !== BUNDLE_FILENAME);
      if (stray.length) {
        errors.push(`dist/ contains unexpected stray entries: ${stray.join(', ')}`);
      }
      const bundleBuf = fs.readFileSync(distPath);
      const actualSha = sha256Hex(bundleBuf);
      bundleInfo = {
        path: distPath,
        bytes: bundleBuf.length,
        sha256: actualSha,
      };
      if (limits) {
        const verified = verifyAssetBundle(bundleBuf, {
          expectedPlugins: pluginManifests,
          limits,
        });
        if (!verified.ok) {
          errors.push(...verified.errors.map((e) => `dist bundle: ${e}`));
        } else {
          for (const p of verified.manifest.plugins) {
            innerSizeMap.set(p.id, p.bytes);
          }
        }
      }
      if (masterManifest) {
        if (masterManifest.bundleSha256 !== actualSha) {
          errors.push(
            `manifests/manifest.json bundleSha256 (${masterManifest.bundleSha256}) !== dist SHA-256 (${actualSha})`,
          );
        }
        if (masterManifest.bundleBytes !== bundleBuf.length) {
          errors.push(
            `manifests/manifest.json bundleBytes (${masterManifest.bundleBytes}) !== dist bytes (${bundleBuf.length})`,
          );
        }
      }
    }
  }

  if (limits) {
    const pluginResults = pluginManifests.map((pm) =>
      checkPluginSizeLimits(pm, innerSizeMap.get(pm.id) ?? null, limits),
    );
    const totalFormalBytes = pluginManifests.reduce((s, p) => s + (p.formal?.bytes || 0), 0);
    const totalArchiveBytes = pluginManifests.reduce((s, p) => s + (p.archive?.bytes || 0), 0);
    const sizeCheck = checkBundleSizeLimits(
      {
        bundleBytes: bundleInfo ? bundleInfo.bytes : null,
        totalFormalBytes,
        totalArchiveBytes,
        pluginResults,
      },
      limits,
    );
    warnings.push(...sizeCheck.warnings);
    errors.push(...sizeCheck.errors);
  }

  return {
    ok: errors.length === 0,
    requireDist,
    plugins: pluginManifests.length,
    totals: masterManifest?.totals || null,
    bundle: bundleInfo,
    warnings,
    errors,
  };
}

if (process.argv[1] && pathToFileURL(fs.realpathSync(process.argv[1])).href === import.meta.url) {
  try {
    const opts = parseCheckArgs(process.argv.slice(2));
    const result = runCheck({ repoRoot: REPO_ROOT, requireDist: opts.requireDist });
    if (opts.jsonOut) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      for (const warn of result.warnings) {
        console.warn(`Warning: ${warn}`);
      }
      if (result.ok) {
        console.log(
          `Check OK (${result.plugins} plugins, ${result.totals?.formalFiles ?? 0} formal files, ${result.totals?.archiveFiles ?? 0} archive files${
            result.bundle ? `, bundle ${formatBytes(result.bundle.bytes)}` : ''
          }).`,
        );
      } else {
        console.error(`Check FAILED (${result.errors.length} errors):`);
        for (const err of result.errors) {
          console.error(`  - ${err}`);
        }
      }
    }
    if (!result.ok) process.exitCode = 1;
  } catch (error) {
    console.error(`Check failed: ${error.message}`);
    process.exitCode = 1;
  }
}
