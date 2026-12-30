import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runBuild } from './build.mjs';
import { runCheck } from './check.mjs';
import { BUNDLE_FILENAME, readAssetBundle } from './lib/bundle.mjs';
import { buildReleaseNotes, defaultGh, defaultGit, defaultRunCmd } from './lib/github.mjs';
import { formatBytes } from './lib/limits.mjs';
import { loadGameConfig, loadMasterManifest, sha256Hex } from './lib/manifest.mjs';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));
export const RELEASE_TAG_RE = /^v\d+\.\d+\.\d+(?:-[\w.-]+)?$/;

function parseReleaseArgs(argv) {
  let tag = '';
  let dryRun = false;
  let jsonOut = false;
  for (const arg of argv) {
    if (arg === '--dry-run') dryRun = true;
    else if (arg === '--json') jsonOut = true;
    else if (arg.startsWith('-')) throw new Error(`Unknown option: ${arg}`);
    else if (!tag) tag = arg;
    else throw new Error(`Unexpected argument: ${arg}`);
  }
  return { tag, dryRun, jsonOut };
}

export function validateReleaseTag(tag) {
  if (typeof tag !== 'string' || !tag.trim()) {
    throw new Error('Release tag is required (e.g. v0.4.0-assets.1)');
  }
  const trimmed = tag.trim();
  if (trimmed === 'latest') {
    throw new Error('Floating tag "latest" is rejected; use an explicit SemVer tag like v0.4.0-assets.1');
  }
  if (!RELEASE_TAG_RE.test(trimmed)) {
    throw new Error(`Invalid release tag "${trimmed}" (must match ^v\\d+\\.\\d+\\.\\d+(?:-[\\w.-]+)?$)`);
  }
  return trimmed;
}

function findPreviousReleaseTag(git, repoRoot, currentTag) {
  let out = '';
  try {
    out = git(repoRoot, ['tag', '--list', 'v*', '--sort=-creatordate']);
  } catch {
    return null;
  }
  const tags = out
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((t) => t && t !== currentTag && RELEASE_TAG_RE.test(t));
  return tags[0] || null;
}

/**
 * Automated GitHub Release workflow with full dependency injection and `--dry-run`.
 */
export function runRelease({
  repoRoot = REPO_ROOT,
  tag,
  dryRun = false,
  git = defaultGit,
  gh = defaultGh,
  runCmd = defaultRunCmd,
  fsOps = fs,
  skipTests = false,
} = {}) {
  const resolvedRoot = path.resolve(repoRoot);
  const validTag = validateReleaseTag(tag);

  // 1. Verify git state & tag uniqueness.
  const dirty = git(resolvedRoot, ['status', '--porcelain']);
  if (dirty) {
    throw new Error(`Working tree is not clean:\n${dirty}`);
  }
  const headSha = git(resolvedRoot, ['rev-parse', 'HEAD']);
  const localTags = git(resolvedRoot, ['tag', '--list', validTag]);
  if (localTags.split(/\r?\n/).some((t) => t.trim() === validTag)) {
    throw new Error(`Tag "${validTag}" already exists locally`);
  }
  const remoteTagOut = git(resolvedRoot, ['ls-remote', '--tags', 'origin', `refs/tags/${validTag}`]);
  if (remoteTagOut.trim()) {
    throw new Error(`Tag "${validTag}" already exists on origin`);
  }

  // 2. Run test suite and pre-build integrity checks.
  if (!skipTests) {
    runCmd(resolvedRoot, 'npm', ['test']);
  }
  const preCheck = runCheck({ repoRoot: resolvedRoot, requireDist: false });
  if (!preCheck.ok) {
    throw new Error(`Pre-release check failed:\n  - ${preCheck.errors.join('\n  - ')}`);
  }

  // 3. Build bundle and verify with --require-dist.
  const buildResult = runBuild({ repoRoot: resolvedRoot, bump: 'none', dryRun: false });
  const distCheck = runCheck({ repoRoot: resolvedRoot, requireDist: true });
  if (!distCheck.ok) {
    throw new Error(`Post-build --require-dist check failed:\n  - ${distCheck.errors.join('\n  - ')}`);
  }

  // 4. Read bundle metadata & compute previous tag diff.
  const bundlePath = path.join(resolvedRoot, 'dist', BUNDLE_FILENAME);
  const bundleBuf = fsOps.readFileSync(bundlePath);
  const bundleSha256 = sha256Hex(bundleBuf);
  const bundleBytes = bundleBuf.length;
  const parsed = readAssetBundle(bundleBuf);
  const masterManifest = loadMasterManifest(resolvedRoot);
  const gameConfig = loadGameConfig(resolvedRoot);

  const prevTag = findPreviousReleaseTag(git, resolvedRoot, validTag);
  let prevManifest = null;
  if (prevTag) {
    try {
      const rawPrev = git(resolvedRoot, ['show', `${prevTag}:manifests/manifest.json`]);
      prevManifest = JSON.parse(rawPrev);
    } catch {
      prevManifest = null;
    }
  }

  const releaseNotes = buildReleaseNotes({
    tag: validTag,
    prevTag,
    gameConfig,
    manifest: parsed.manifest,
    masterManifest,
    prevManifest,
    bundleSha256,
    bundleBytes,
  });

  if (dryRun) {
    return {
      dryRun: true,
      published: false,
      tag: validTag,
      headSha,
      prevTag,
      bundlePath,
      bundleBytes,
      bundleSha256,
      buildResult,
      releaseNotes,
    };
  }

  // 5. Draft -> upload single ZIP -> verify -> publish.
  const notesFile = path.join(os.tmpdir(), `sp-assets-release-notes-${validTag}-${process.pid}.md`);
  fsOps.writeFileSync(notesFile, releaseNotes, 'utf8');
  try {
    gh(resolvedRoot, [
      'release',
      'create',
      validTag,
      '--draft',
      '--target',
      headSha,
      '--title',
      `Assets ${validTag}`,
      '--notes-file',
      notesFile,
    ]);

    gh(resolvedRoot, ['release', 'upload', validTag, bundlePath, '--clobber']);

    const viewRaw = gh(resolvedRoot, ['release', 'view', validTag, '--json', 'assets,isDraft,tagName']);
    const view = JSON.parse(viewRaw || '{}');
    const assets = Array.isArray(view.assets) ? view.assets : [];
    const uploaded = assets.find((a) => a.name === BUNDLE_FILENAME);
    if (!uploaded || assets.length !== 1) {
      throw new Error(`Uploaded release asset verification failed (expected single ${BUNDLE_FILENAME})`);
    }
    if (typeof uploaded.size === 'number' && uploaded.size !== bundleBytes) {
      throw new Error(`Uploaded asset size mismatch: ${uploaded.size} !== ${bundleBytes}`);
    }
    if (typeof uploaded.digest === 'string' && uploaded.digest.startsWith('sha256:')) {
      const remoteSha = uploaded.digest.slice('sha256:'.length);
      if (remoteSha !== bundleSha256) {
        throw new Error(`Uploaded asset SHA-256 mismatch: ${remoteSha} !== ${bundleSha256}`);
      }
    }

    gh(resolvedRoot, ['release', 'edit', validTag, '--draft=false']);
  } finally {
    fsOps.rmSync(notesFile, { force: true });
  }

  return {
    dryRun: false,
    published: true,
    tag: validTag,
    headSha,
    prevTag,
    bundlePath,
    bundleBytes,
    bundleSha256,
    buildResult,
    releaseNotes,
  };
}

if (process.argv[1] && pathToFileURL(fs.realpathSync(process.argv[1])).href === import.meta.url) {
  try {
    const opts = parseReleaseArgs(process.argv.slice(2));
    const result = runRelease({
      repoRoot: REPO_ROOT,
      tag: opts.tag,
      dryRun: opts.dryRun,
    });
    if (opts.jsonOut) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(`Release ${result.tag} ${result.dryRun ? '(dry-run)' : 'published'}:`);
      console.log(`  Target SHA:     ${result.headSha}`);
      console.log(`  Bundle Size:    ${formatBytes(result.bundleBytes)}`);
      console.log(`  Bundle SHA-256: ${result.bundleSha256}`);
      if (result.dryRun) {
        console.log('\n--- Release Notes Preview ---\n');
        console.log(result.releaseNotes);
      }
    }
  } catch (error) {
    console.error(`Release failed: ${error.message}`);
    process.exitCode = 1;
  }
}
