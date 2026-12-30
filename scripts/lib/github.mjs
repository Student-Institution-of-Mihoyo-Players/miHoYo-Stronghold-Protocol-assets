import { execFileSync, spawnSync } from 'node:child_process';
import { formatBytes } from './limits.mjs';

export function defaultGit(repoRoot, args) {
  return execFileSync('git', ['-C', repoRoot, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

export function defaultGh(repoRoot, args) {
  return execFileSync('gh', args, {
    cwd: repoRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

export function defaultRunCmd(repoRoot, cmd, args) {
  const res = spawnSync(cmd, args, {
    cwd: repoRoot,
    encoding: 'utf8',
    stdio: 'pipe',
  });
  if (res.status !== 0) {
    const out = [res.stdout, res.stderr].filter(Boolean).join('\n').trim();
    throw new Error(`${cmd} ${args.join(' ')} failed (exit ${res.status}): ${out}`);
  }
  return res.stdout || '';
}

export function buildReleaseNotes({
  tag,
  prevTag = null,
  gameConfig,
  manifest,
  masterManifest = null,
  prevManifest = null,
  bundleSha256,
  bundleBytes,
}) {
  const prevById = new Map((prevManifest?.plugins || []).map((p) => [p.id, p]));
  const masterById = new Map((masterManifest?.plugins || []).map((p) => [p.id, p]));
  const changes = [];
  for (const p of manifest.plugins) {
    const prev = prevById.get(p.id);
    const curMaster = masterById.get(p.id);
    const curMediaDigest = p.mediaDigest ?? curMaster?.mediaDigest;
    if (!prev) {
      changes.push(`- **Added** \`${p.id}\` @ \`${p.version}\` (${p.formalFiles} files)`);
    } else {
      const shaChanged = typeof prev.sha256 === 'string' && typeof p.sha256 === 'string' && prev.sha256 !== p.sha256;
      const digestChanged =
        typeof prev.mediaDigest === 'string' &&
        typeof curMediaDigest === 'string' &&
        prev.mediaDigest !== curMediaDigest;
      if (
        prev.version !== p.version ||
        prev.formalFiles !== p.formalFiles ||
        prev.formalBytes !== p.formalBytes ||
        shaChanged ||
        digestChanged
      ) {
        changes.push(`- **Updated** \`${p.id}\`: \`${prev.version}\` -> \`${p.version}\` (${p.formalFiles} files)`);
      }
    }
  }
  for (const prev of prevManifest?.plugins || []) {
    if (!manifest.plugins.some((p) => p.id === prev.id)) {
      changes.push(`- **Removed** \`${prev.id}\` (was \`${prev.version}\`)`);
    }
  }

  const lines = [
    `## MiHoYo Stronghold Protocol Assets \`${tag}\``,
    '',
    `- **Compatible Game Versions**: \`${gameConfig.compatibleGameVersions}\` (min \`${gameConfig.minGameVersion}\`, plugin API \`${gameConfig.pluginApi}\`)`,
    `- **Plugins Packaged**: ${manifest.pluginCount}`,
    `- **Bundle File**: \`miHoYo-Stronghold-Protocol-assets.zip\``,
    `- **Bundle Size**: ${formatBytes(bundleBytes)}`,
    `- **Bundle SHA-256**: \`${bundleSha256}\``,
    '',
    '### Install Command',
    '',
    '```bash',
    'npm run setup -- --no-assets --no-local --no-scenes --plugin-assets miHoYo-Stronghold-Protocol-assets.zip',
    '```',
    '',
    `### Changes${prevTag ? ` (since \`${prevTag}\`)` : ''}`,
    '',
    ...(changes.length ? changes : ['- Initial release / no plugin package changes since previous tag.']),
    '',
    '### Plugin Versions',
    '',
    '| Plugin ID | Version | Formal Files | Formal Bytes | Package SHA-256 (prefix) |',
    '| --- | --- | ---: | ---: | --- |',
    ...manifest.plugins.map(
      (p) => `| \`${p.id}\` | \`${p.version}\` | ${p.formalFiles} | ${p.formalBytes} | \`${p.sha256.slice(0, 12)}\` |`,
    ),
    '',
    '### Copyright & Non-Commercial Usage Notice',
    '',
    'Tooling is licensed under `GPL-3.0-or-later` (`LICENSE`). All third-party game artwork, models, audio, and character media remain the property of their respective rights holders (miHoYo / HoYoverse, Hypergryph, Yostar) and are strictly for personal, non-commercial use only. See `NOTICE.md`.',
    '',
  ];
  return lines.join('\n');
}
