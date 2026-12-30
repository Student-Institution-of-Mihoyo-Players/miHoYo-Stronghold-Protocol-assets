import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

/**
 * Atomically write `data` to `filePath` using a sibling temp file (never `.cache/`).
 */
export function writeAtomic(filePath, data, fsImpl = fs) {
  const dir = path.dirname(filePath);
  fsImpl.mkdirSync(dir, { recursive: true });
  const temp = path.join(dir, `.${path.basename(filePath)}.${randomUUID()}.tmp`);
  try {
    fsImpl.writeFileSync(temp, data, { flag: 'wx' });
    fsImpl.renameSync(temp, filePath);
  } finally {
    fsImpl.rmSync(temp, { force: true });
  }
}

/**
 * Execute a batch of file writes/deletes transactionally with full rollback on error.
 * @param {{ type?: 'write' | 'delete', path: string, data?: Buffer | string }[]} ops
 * @param {{ fsImpl?: typeof fs, onBeforeCommit?: () => void, onAfterEachApply?: (op: any, index: number) => void }} [opts]
 */
export function runTransaction(ops, opts = {}) {
  const fsImpl = opts.fsImpl || fs;
  const snapshots = new Map();
  const stagedTemps = [];
  const createdDirs = [];

  const recordSnapshot = (targetPath) => {
    const resolved = path.resolve(targetPath);
    if (snapshots.has(resolved)) return;
    if (fsImpl.existsSync(resolved)) {
      const st = fsImpl.lstatSync(resolved);
      if (!st.isFile()) throw new Error(`Transaction target is not a regular file: ${resolved}`);
      snapshots.set(resolved, { existed: true, data: fsImpl.readFileSync(resolved) });
    } else {
      snapshots.set(resolved, { existed: false, data: null });
    }
  };

  const ensureDirTracked = (dir) => {
    if (fsImpl.existsSync(dir)) return;
    const missing = [];
    let cur = dir;
    while (cur && cur !== path.dirname(cur) && !fsImpl.existsSync(cur)) {
      missing.unshift(cur);
      cur = path.dirname(cur);
    }
    fsImpl.mkdirSync(dir, { recursive: true });
    createdDirs.push(...missing);
  };

  try {
    const prepared = [];
    for (const op of ops) {
      const type = op.type || 'write';
      const target = path.resolve(op.path);
      recordSnapshot(target);
      if (type === 'write') {
        ensureDirTracked(path.dirname(target));
        const temp = path.join(path.dirname(target), `.${path.basename(target)}.${randomUUID()}.tmp`);
        fsImpl.writeFileSync(temp, op.data, { flag: 'wx' });
        stagedTemps.push(temp);
        prepared.push({ type: 'write', target, temp });
      } else if (type === 'delete') {
        prepared.push({ type: 'delete', target });
      } else {
        throw new Error(`Unsupported transaction op type: ${type}`);
      }
    }

    if (typeof opts.onBeforeCommit === 'function') opts.onBeforeCommit();

    for (let i = 0; i < prepared.length; i++) {
      const item = prepared[i];
      if (item.type === 'write') {
        fsImpl.renameSync(item.temp, item.target);
      } else {
        fsImpl.rmSync(item.target, { force: true });
      }
      if (typeof opts.onAfterEachApply === 'function') opts.onAfterEachApply(item, i);
    }
  } catch (error) {
    for (const temp of stagedTemps) {
      try {
        fsImpl.rmSync(temp, { force: true });
      } catch {
        // Best-effort cleanup of temp files during rollback.
      }
    }
    for (const [target, snap] of snapshots.entries()) {
      try {
        if (snap.existed) {
          fsImpl.mkdirSync(path.dirname(target), { recursive: true });
          const rbTemp = path.join(path.dirname(target), `.${path.basename(target)}.rb-${randomUUID()}.tmp`);
          fsImpl.writeFileSync(rbTemp, snap.data);
          fsImpl.renameSync(rbTemp, target);
        } else {
          fsImpl.rmSync(target, { force: true });
        }
      } catch {
        // Continue restoring remaining files.
      }
    }
    for (let i = createdDirs.length - 1; i >= 0; i--) {
      try {
        const dir = createdDirs[i];
        if (fsImpl.existsSync(dir) && fsImpl.readdirSync(dir).length === 0) {
          fsImpl.rmdirSync(dir);
        }
      } catch {
        // Ignore non-empty dirs.
      }
    }
    throw error;
  }
}
