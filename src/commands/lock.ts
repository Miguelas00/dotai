import path from 'node:path';
import { DOTAI_DIR_NAME, loadSourceBundle } from '../core/loader.js';
import {
  LOCKFILE_NAME,
  readLockfile,
  verifyLockfile,
  writeLockfile,
  type LockDriftItem,
} from '../core/lockfile.js';

export interface LockOptions {
  rootDir: string;
  check?: boolean;
}

export interface LockResult {
  lockPath: string;
  existed: boolean;
  updated: boolean;
  drift: LockDriftItem[];
  trackedServers: number;
  trackedSkills: number;
}

export async function runLock(options: LockOptions): Promise<LockResult> {
  const rootDir = path.resolve(options.rootDir);
  const bundle = await loadSourceBundle(rootDir);
  const lockPath = `${DOTAI_DIR_NAME}/${LOCKFILE_NAME}`;
  const existing = await readLockfile(bundle.dotaiDir);

  if (options.check) {
    if (!existing) {
      return {
        lockPath,
        existed: false,
        updated: false,
        drift: [],
        trackedServers: Object.keys(bundle.mcp.servers).length,
        trackedSkills: bundle.skills.reduce((s, sk) => s + sk.files.length, 0),
      };
    }

    const drift = verifyLockfile(bundle, existing);
    return {
      lockPath,
      existed: true,
      updated: false,
      drift,
      trackedServers: Object.keys(existing.mcpServers).length,
      trackedSkills: Object.keys(existing.skills).length,
    };
  }

  const written = await writeLockfile(bundle.dotaiDir, bundle);
  return {
    lockPath,
    existed: existing !== null,
    updated: true,
    drift: [],
    trackedServers: Object.keys(written.mcpServers).length,
    trackedSkills: Object.keys(written.skills).length,
  };
}
