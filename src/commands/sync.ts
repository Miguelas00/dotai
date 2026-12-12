import fs from 'node:fs/promises';
import path from 'node:path';
import {
  MULTI_RULE_DIRS,
  generateFilesForTargets,
} from '../adapters/index.js';
import { GENERATED_MD_BANNER } from '../adapters/shared.js';
import { loadSourceBundle } from '../core/loader.js';
import type { GeneratedFile, TargetName } from '../types.js';

export type FileSyncStatus = 'created' | 'updated' | 'unchanged' | 'deleted';

export interface SyncFileResult {
  file: GeneratedFile;
  status: FileSyncStatus;
  previousContent: string | null;
}

export interface SyncOptions {
  rootDir: string;
  targets?: TargetName[];
  dryRun?: boolean;
  check?: boolean;
  clean?: boolean;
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
  const selectedTargets =
    options.targets && options.targets.length > 0
      ? options.targets
      : bundle.config.targets;
  const generated = generateFilesForTargets(bundle, selectedTargets);
  const shouldWrite = !options.dryRun && !options.check;

  const files: SyncFileResult[] = [];
  const expectedPaths = new Set<string>();
  let outOfSync = false;

  for (const file of generated) {
    expectedPaths.add(file.relativePath);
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

    files.push({ file, status, previousContent: existing });
  }

  // Optional orphan cleanup: only deletes files in multi-rule directories
  // that carry the dotai generated banner and are no longer in expectedPaths.
  if (options.clean) {
    for (const target of selectedTargets) {
      const relDir = MULTI_RULE_DIRS[target];
      if (!relDir) continue;
      const absDir = path.join(bundle.rootDir, ...relDir.split('/'));

      let entries: Array<{ name: string; isFile(): boolean }>;
      try {
        entries = await fs.readdir(absDir, { withFileTypes: true });
      } catch {
        continue;
      }

      for (const entry of entries) {
        if (!entry.isFile() || !/\.(md|mdc)$/i.test(entry.name)) continue;
        const relPath = `${relDir}/${entry.name}`;
        if (expectedPaths.has(relPath)) continue;

        const fullPath = path.join(absDir, entry.name);
        const existing = await readNormalized(fullPath);
        if (!existing || !existing.includes(GENERATED_MD_BANNER)) continue;

        outOfSync = true;
        if (shouldWrite) {
          await fs.unlink(fullPath);
        }

        files.push({
          file: {
            relativePath: relPath,
            content: '',
            target,
            kind: 'rule',
          },
          status: 'deleted',
          previousContent: existing,
        });
      }
    }
  }

  return { files, outOfSync };
}
