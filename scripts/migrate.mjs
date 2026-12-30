import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { formatBytes } from './lib/limits.mjs';
import { migrateFromGameRepo } from './lib/migration.mjs';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));

function parseArgs(argv) {
  let from = path.resolve(REPO_ROOT, '..', 'miHoYo-Stronghold-Protocol');
  let dryRun = false;
  let jsonOut = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--from' && argv[i + 1]) {
      from = path.resolve(argv[++i]);
    } else if (arg.startsWith('--from=')) {
      from = path.resolve(arg.slice('--from='.length));
    } else if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--json') {
      jsonOut = true;
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return { from, dryRun, jsonOut };
}

export function runMigrate(opts = {}) {
  return migrateFromGameRepo({
    gameRepoRoot: opts.from,
    assetsRepoRoot: opts.repoRoot || REPO_ROOT,
    dryRun: Boolean(opts.dryRun),
    onAfterStageFailureTest: opts.onAfterStageFailureTest || null,
  });
}

if (process.argv[1] && pathToFileURL(fs.realpathSync(process.argv[1])).href === import.meta.url) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    const result = runMigrate({ ...opts, repoRoot: REPO_ROOT });
    if (opts.jsonOut) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(`Migration ${result.dryRun ? '(dry-run) ' : ''}complete from ${result.gameRepoRoot}:`);
      console.log(`  Plugins:       ${result.totals.plugins}`);
      console.log(`  Formal files:  ${result.totals.formalFiles} (${formatBytes(result.totals.formalBytes)})`);
      console.log(`  Archive files: ${result.totals.archiveFiles} (${formatBytes(result.totals.archiveBytes)})`);
      console.log(`  Total files:   ${result.totals.formalFiles + result.totals.archiveFiles}`);
    }
  } catch (error) {
    console.error(`Migration failed: ${error.message}`);
    process.exitCode = 1;
  }
}
