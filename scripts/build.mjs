import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { BUNDLE_FILENAME, createAssetBundle, getReusablePackages, verifyAssetBundle } from './lib/bundle.mjs';
import { checkBundleSizeLimits, checkPluginSizeLimits, formatBytes, loadLimits } from './lib/limits.mjs';
import {
  PLUGIN_ID_RE,
  buildMasterManifest,
  buildPluginManifestDoc,
  computeMediaDigest,
  listPluginIdsFromRepo,
  loadGameConfig,
  loadMasterManifest,
  loadPluginManifest,
  scanPluginTreeOnDisk,
  serializeJson,
  sha256Hex,
} from './lib/manifest.mjs';
import { runTransaction } from './lib/transaction.mjs';
import { BUMP_MODES, bumpSemver } from './lib/version.mjs';
import { zipFiles } from './lib/zip.mjs';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));

function parseBuildArgs(argv) {
  let targetId = '';
  let all = false;
  let bump = 'patch';
  let dryRun = false;
  let jsonOut = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--all') {
      all = true;
    } else if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--json') {
      jsonOut = true;
    } else if (arg === '--bump' && argv[i + 1]) {
      bump = argv[++i];
    } else if (arg.startsWith('--bump=')) {
      bump = arg.slice('--bump='.length);
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`);
    } else if (!targetId) {
      targetId = arg;
    } else {
      throw new Error(`Unexpected positional argument: ${arg}`);
    }
  }

  if (!BUMP_MODES.has(bump)) {
    throw new Error(`Invalid --bump mode "${bump}" (expected patch|minor|major|none)`);
  }
  if (all && targetId) {
    throw new Error('Cannot combine --all with a positional plugin id');
  }
  return { targetId, all, bump, dryRun, jsonOut };
}

function readFormalEntriesForZip(repoRoot, pluginDoc) {
  const baseDir = path.join(repoRoot, 'assets', pluginDoc.id);
  return Object.keys(pluginDoc.formal.files)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .map((rel) => ({
      name: rel,
      data: fs.readFileSync(path.join(baseDir, rel)),
    }));
}

function sameArchive(a, b) {
  return JSON.stringify(a || {}) === JSON.stringify(b || {});
}

function sameGameBlock(a, b) {
  return (
    Boolean(a) &&
    a.compatibleGameVersions === b.compatibleGameVersions &&
    a.minGameVersion === b.minGameVersion &&
    a.pluginApi === b.pluginApi
  );
}

/**
 * Execute an incremental V5 asset bundle build.
 */
export function runBuild({
  repoRoot = REPO_ROOT,
  targetId = '',
  bump = 'patch',
  dryRun = false,
  onBeforeCommit = null,
} = {}) {
  const resolvedRoot = path.resolve(repoRoot);
  if (!BUMP_MODES.has(bump)) {
    throw new Error(`Invalid --bump mode "${bump}" (expected patch|minor|major|none)`);
  }

  const gameConfig = loadGameConfig(resolvedRoot);
  const limits = loadLimits(resolvedRoot);
  const prevMaster = loadMasterManifest(resolvedRoot);
  const knownIds = listPluginIdsFromRepo(resolvedRoot);

  if (knownIds.length === 0) {
    throw new Error('No plugins found under manifests/plugins/ or assets/');
  }
  if (targetId) {
    if (!PLUGIN_ID_RE.test(targetId) || !knownIds.includes(targetId)) {
      throw new Error(`Unknown plugin id: "${targetId}"`);
    }
  }

  const scanIds = targetId ? [targetId] : knownIds;
  const nextManifests = [];
  const changedPlugins = [];
  const changedManifestFiles = new Map();
  let anyFormalChanged = false;
  let anyArchiveChanged = false;

  for (const id of knownIds) {
    const prevDoc = loadPluginManifest(resolvedRoot, id);
    if (!scanIds.includes(id)) {
      if (!prevDoc) throw new Error(`Missing plugin manifest for ${id}`);
      nextManifests.push(prevDoc);
      continue;
    }

    const formal = scanPluginTreeOnDisk(path.join(resolvedRoot, 'assets', id));
    const archive = scanPluginTreeOnDisk(path.join(resolvedRoot, 'archive', id));
    if (formal.count === 0) {
      throw new Error(`${id}: assets/${id}/ has no formal runtime files`);
    }

    const newDigest = computeMediaDigest(formal.files);
    const prevVersion = prevDoc?.version || '1.0.0';
    const formalChanged = !prevDoc || prevDoc.mediaDigest !== newDigest;
    const archiveChanged = !prevDoc || !sameArchive(prevDoc.archive, archive);
    const nextVersion = formalChanged && prevDoc ? bumpSemver(prevVersion, bump) : prevVersion;

    const nextDoc = buildPluginManifestDoc({
      id,
      version: nextVersion,
      name: prevDoc?.name || id,
      pluginClass: prevDoc?.class || 'content',
      formal,
      archive,
    });
    nextManifests.push(nextDoc);

    if (formalChanged || archiveChanged) {
      if (formalChanged) anyFormalChanged = true;
      if (archiveChanged) anyArchiveChanged = true;
      changedManifestFiles.set(id, nextDoc);
      changedPlugins.push({
        id,
        prevVersion,
        nextVersion,
        formalChanged,
        archiveChanged,
      });
    }
  }

  const nextById = new Map(nextManifests.map((p) => [p.id, p]));
  const distDir = path.join(resolvedRoot, 'dist');
  const distPath = path.join(distDir, BUNDLE_FILENAME);
  const strayDistFiles = fs.existsSync(distDir)
    ? fs
        .readdirSync(distDir, { withFileTypes: true })
        .filter((e) => e.name !== BUNDLE_FILENAME)
        .map((e) => path.join(distDir, e.name))
    : [];

  let existingVerification = { ok: false, manifest: null, packages: new Map(), errors: [] };
  let existingBundleBuf = null;
  if (fs.existsSync(distPath)) {
    try {
      existingBundleBuf = fs.readFileSync(distPath);
      existingVerification = verifyAssetBundle(existingBundleBuf, {
        expectedPlugins: nextManifests,
        limits,
      });
    } catch {
      existingVerification = { ok: false, manifest: null, packages: new Map(), errors: ['unreadable dist bundle'] };
    }
  }

  const gameChanged = !prevMaster || !sameGameBlock(prevMaster.game, gameConfig);
  const masterOutOfSync =
    !prevMaster ||
    !existingBundleBuf ||
    prevMaster.bundleBytes !== existingBundleBuf.length ||
    prevMaster.bundleSha256 !== sha256Hex(existingBundleBuf) ||
    prevMaster.totals?.plugins !== nextManifests.length;

  const needBundleRebuild = anyFormalChanged || gameChanged || !existingVerification.ok;

  if (!needBundleRebuild && !anyArchiveChanged && !masterOutOfSync && strayDistFiles.length === 0) {
    return {
      skipped: true,
      wrote: false,
      dryRun,
      bundlePath: distPath,
      bundleBytes: existingBundleBuf.length,
      bundleSha256: sha256Hex(existingBundleBuf),
      reusedPlugins: nextManifests.length,
      rebuiltPlugins: 0,
      changedPlugins: [],
      warnings: [],
      totals: prevMaster.totals,
    };
  }

  let totalFormalBytes = 0;
  let totalArchiveBytes = 0;
  for (const pm of nextManifests) {
    totalFormalBytes += pm.formal.bytes;
    totalArchiveBytes += pm.archive.bytes;
  }

  // Case: archive-only edit (existing dist formal bundle is already valid and unchanged).
  if (!needBundleRebuild) {
    const pluginResults = nextManifests.map((pm) => {
      const pkgName = `${pm.id}-${pm.version}-assets.zip`;
      const innerBuf = existingVerification.packages.get(pkgName);
      return checkPluginSizeLimits(pm, innerBuf ? innerBuf.length : null, limits);
    });
    const sizeCheck = checkBundleSizeLimits(
      {
        bundleBytes: existingBundleBuf.length,
        totalFormalBytes,
        totalArchiveBytes,
        pluginResults,
      },
      limits,
    );
    if (sizeCheck.errors.length) {
      throw new Error(`Size limit check failed:\n  - ${sizeCheck.errors.join('\n  - ')}`);
    }

    const bundleSha = sha256Hex(existingBundleBuf);
    const nextMaster = buildMasterManifest({
      game: gameConfig,
      pluginManifests: nextManifests,
      bundleSha256: bundleSha,
      bundleBytes: existingBundleBuf.length,
    });

    if (!dryRun) {
      const ops = [];
      for (const [id, doc] of changedManifestFiles.entries()) {
        ops.push({
          type: 'write',
          path: path.join(resolvedRoot, 'manifests', 'plugins', `${id}.json`),
          data: serializeJson(doc),
        });
      }
      if (anyArchiveChanged || masterOutOfSync) {
        ops.push({
          type: 'write',
          path: path.join(resolvedRoot, 'manifests', 'manifest.json'),
          data: serializeJson(nextMaster),
        });
      }
      for (const stray of strayDistFiles) {
        const st = fs.lstatSync(stray);
        if (st.isDirectory()) {
          fs.rmSync(stray, { recursive: true, force: true });
        } else {
          ops.push({ type: 'delete', path: stray });
        }
      }
      if (ops.length) runTransaction(ops, { onBeforeCommit: onBeforeCommit || undefined });
    }

    return {
      skipped: false,
      wrote: !dryRun,
      bundleRewritten: false,
      dryRun,
      bundlePath: distPath,
      bundleBytes: existingBundleBuf.length,
      bundleSha256: bundleSha,
      reusedPlugins: nextManifests.length,
      rebuiltPlugins: 0,
      changedPlugins,
      warnings: sizeCheck.warnings,
      totals: nextMaster.totals,
    };
  }

  // Case: bundle build/rebuild needed (incremental inner ZIP reuse).
  const reusable = getReusablePackages(distPath, nextManifests, nextById, limits);
  const bundlePluginInputs = [];
  const pluginResults = [];
  let reusedCount = 0;
  let rebuiltCount = 0;

  for (const pm of nextManifests) {
    const cached = reusable.get(pm.id);
    let zipBuffer;
    if (cached) {
      zipBuffer = cached.zipBuffer;
      reusedCount += 1;
    } else {
      const entries = readFormalEntriesForZip(resolvedRoot, pm);
      zipBuffer = zipFiles(entries);
      rebuiltCount += 1;
    }
    pluginResults.push(checkPluginSizeLimits(pm, zipBuffer.length, limits));
    bundlePluginInputs.push({
      id: pm.id,
      version: pm.version,
      name: pm.name,
      package: `${pm.id}-${pm.version}-assets.zip`,
      zipBuffer,
      formalFiles: pm.formal.count,
      formalBytes: pm.formal.bytes,
    });
  }

  const bundle = createAssetBundle({ plugins: bundlePluginInputs, game: gameConfig });
  const sizeCheck = checkBundleSizeLimits(
    {
      bundleBytes: bundle.zipBuffer.length,
      totalFormalBytes,
      totalArchiveBytes,
      pluginResults,
    },
    limits,
  );
  if (sizeCheck.errors.length) {
    throw new Error(`Size limit check failed:\n  - ${sizeCheck.errors.join('\n  - ')}`);
  }

  const verified = verifyAssetBundle(bundle.zipBuffer, {
    expectedPlugins: nextManifests,
    limits,
  });
  if (!verified.ok) {
    throw new Error(`Built bundle failed self-verification:\n  - ${verified.errors.join('\n  - ')}`);
  }

  const bundleSha = sha256Hex(bundle.zipBuffer);
  const nextMaster = buildMasterManifest({
    game: gameConfig,
    pluginManifests: nextManifests,
    bundleSha256: bundleSha,
    bundleBytes: bundle.zipBuffer.length,
  });

  if (!dryRun) {
    const ops = [];
    for (const [id, doc] of changedManifestFiles.entries()) {
      ops.push({
        type: 'write',
        path: path.join(resolvedRoot, 'manifests', 'plugins', `${id}.json`),
        data: serializeJson(doc),
      });
    }
    ops.push({
      type: 'write',
      path: path.join(resolvedRoot, 'manifests', 'manifest.json'),
      data: serializeJson(nextMaster),
    });
    ops.push({
      type: 'write',
      path: distPath,
      data: bundle.zipBuffer,
    });
    for (const stray of strayDistFiles) {
      const st = fs.lstatSync(stray);
      if (st.isDirectory()) {
        fs.rmSync(stray, { recursive: true, force: true });
      } else {
        ops.push({ type: 'delete', path: stray });
      }
    }
    runTransaction(ops, { onBeforeCommit: onBeforeCommit || undefined });
  }

  return {
    skipped: false,
    wrote: !dryRun,
    bundleRewritten: !dryRun,
    dryRun,
    bundlePath: distPath,
    bundleBytes: bundle.zipBuffer.length,
    bundleSha256: bundleSha,
    reusedPlugins: reusedCount,
    rebuiltPlugins: rebuiltCount,
    changedPlugins,
    warnings: sizeCheck.warnings,
    totals: nextMaster.totals,
  };
}

if (process.argv[1] && pathToFileURL(fs.realpathSync(process.argv[1])).href === import.meta.url) {
  try {
    const opts = parseBuildArgs(process.argv.slice(2));
    const result = runBuild({
      repoRoot: REPO_ROOT,
      targetId: opts.targetId,
      bump: opts.bump,
      dryRun: opts.dryRun,
    });
    if (opts.jsonOut) {
      console.log(JSON.stringify(result, null, 2));
    } else if (result.skipped) {
      console.log('No changes detected; skipped build (0 writes).');
    } else {
      for (const warn of result.warnings) {
        console.warn(`Warning: ${warn}`);
      }
      console.log(`Build ${result.dryRun ? '(dry-run) ' : ''}complete:`);
      console.log(`  Bundle:         ${path.relative(REPO_ROOT, result.bundlePath)}`);
      console.log(`  Bundle Size:    ${formatBytes(result.bundleBytes)}`);
      console.log(`  Bundle SHA-256: ${result.bundleSha256}`);
      console.log(
        `  Plugins:        ${result.totals.plugins} (${result.reusedPlugins} reused, ${result.rebuiltPlugins} packed)`,
      );
      if (result.changedPlugins.length) {
        for (const ch of result.changedPlugins) {
          console.log(`  Updated:        ${ch.id} (${ch.prevVersion} -> ${ch.nextVersion})`);
        }
      }
    }
  } catch (error) {
    console.error(`Build failed: ${error.message}`);
    process.exitCode = 1;
  }
}
