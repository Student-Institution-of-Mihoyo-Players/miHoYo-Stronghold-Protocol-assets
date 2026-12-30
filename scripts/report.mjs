import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { BUNDLE_FILENAME, readAssetBundle } from './lib/bundle.mjs';
import { formatBytes, loadLimits } from './lib/limits.mjs';
import { listPluginManifests, loadGameConfig, loadMasterManifest, sha256Hex } from './lib/manifest.mjs';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));

export function buildReportData(repoRoot = REPO_ROOT) {
  const resolvedRoot = path.resolve(repoRoot);
  const game = loadGameConfig(resolvedRoot);
  const limits = loadLimits(resolvedRoot);
  const master = loadMasterManifest(resolvedRoot);
  const manifests = listPluginManifests(resolvedRoot);

  const distPath = path.join(resolvedRoot, 'dist', BUNDLE_FILENAME);
  let distStatus = null;
  let innerById = new Map();
  if (fs.existsSync(distPath)) {
    const buf = fs.readFileSync(distPath);
    distStatus = {
      exists: true,
      path: distPath,
      bytes: buf.length,
      sha256: sha256Hex(buf),
    };
    try {
      const parsed = readAssetBundle(buf, limits);
      for (const p of parsed.manifest?.plugins || []) {
        innerById.set(p.id, p);
      }
    } catch {
      // Report readable totals even if bundle is invalid.
    }
  }

  const rows = manifests.map((pm) => {
    const pkg = innerById.get(pm.id);
    return {
      id: pm.id,
      version: pm.version,
      name: pm.name,
      class: pm.class,
      formalFiles: pm.formal.count,
      formalBytes: pm.formal.bytes,
      archiveFiles: pm.archive.count,
      archiveBytes: pm.archive.bytes,
      innerZipBytes: pkg ? pkg.bytes : null,
    };
  });

  return {
    game,
    totals: master?.totals || {
      plugins: rows.length,
      formalFiles: rows.reduce((s, r) => s + r.formalFiles, 0),
      formalBytes: rows.reduce((s, r) => s + r.formalBytes, 0),
      archiveFiles: rows.reduce((s, r) => s + r.archiveFiles, 0),
      archiveBytes: rows.reduce((s, r) => s + r.archiveBytes, 0),
    },
    dist: distStatus,
    plugins: rows,
  };
}

export function formatReport(report) {
  const lines = [
    'MiHoYo Stronghold Protocol Assets Report',
    `Compatible Game Versions: ${report.game.compatibleGameVersions} (min ${report.game.minGameVersion}, API ${report.game.pluginApi})`,
    `Plugins: ${report.totals.plugins}`,
    `Formal Media: ${report.totals.formalFiles} files, ${formatBytes(report.totals.formalBytes)}`,
    `Archive Media: ${report.totals.archiveFiles} files, ${formatBytes(report.totals.archiveBytes)}`,
    report.dist
      ? `Dist Bundle: ${path.basename(report.dist.path)} (${formatBytes(report.dist.bytes)}, sha256=${report.dist.sha256})`
      : 'Dist Bundle: not built',
    '',
    'Plugin ID                   Version  Formal   Formal Bytes   Archive  Archive Bytes',
    '--------------------------  -------  ------  -------------  -------  -------------',
  ];
  for (const r of report.plugins) {
    lines.push(
      `${r.id.padEnd(26)}  ${r.version.padEnd(7)}  ${String(r.formalFiles).padStart(6)}  ${String(r.formalBytes).padStart(13)}  ${String(r.archiveFiles).padStart(7)}  ${String(r.archiveBytes).padStart(13)}`,
    );
  }
  return lines.join('\n');
}

if (process.argv[1] && pathToFileURL(fs.realpathSync(process.argv[1])).href === import.meta.url) {
  try {
    const jsonOut = process.argv.includes('--json');
    const report = buildReportData(REPO_ROOT);
    if (jsonOut) console.log(JSON.stringify(report, null, 2));
    else console.log(formatReport(report));
  } catch (error) {
    console.error(`Report failed: ${error.message}`);
    process.exitCode = 1;
  }
}
