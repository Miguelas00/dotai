import fs from 'node:fs/promises';
import path from 'node:path';
import { generateFilesForTargets } from '../adapters/index.js';
import { loadSourceBundle } from '../core/loader.js';
import type { GeneratedFile, TargetName } from '../types.js';

export type FileSyncStatus = 'created' | 'updated' | 'unchanged';

export interface SyncFileResult {
  file: GeneratedFile;
  status: FileSyncStatus;
}

export interface SyncOptions {
  rootDir: string;
  targets?: TargetName[];
  dryRun?: boolean;
  check?: boolean;
}

export interface SyncResult {
  files: SyncFileResult[];
  outOfSync: boolean;
}

async function readNormalized(filePath: string): Promise<string | null> {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    return raw.replace(/\r\n/g, '\n');
  } catch {
    return null;
  }
}

export async function runSync(options: SyncOptions): Promise<SyncResult> {
  const bundle = await loadSourceBundle(options.rootDir);
  const generated = generateFilesForTargets(bundle, options.targets);
  const shouldWrite = !options.dryRun && !options.check;

  const files: SyncFileResult[] = [];
  let outOfSync = false;

  for (const file of generated) {
    const fullPath = path.join(bundle.rootDir, ...file.relativePath.split('/'));
    const existing = await readNormalized(fullPath);
    const nextContent = file.content.replace(/\r\n/g, '\n');

    let status: FileSyncStatus;
    if (existing === null) {
      status = 'created';
      outOfSync = true;
    } else if (existing !== nextContent) {
      status = 'updated';
      outOfSync = true;
    } else {
      status = 'unchanged';
    }

    if (shouldWrite && status !== 'unchanged') {
      await fs.mkdir(path.dirname(fullPath), { recursive: true });
      await fs.writeFile(fullPath, nextContent, 'utf8');
    }

    files.push({ file, status });
  }

  return { files, outOfSync };
}
