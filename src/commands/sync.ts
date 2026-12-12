import fs from 'node:fs/promises';
import path from 'node:path';
import {
  MULTI_RULE_DIRS,
  SKILL_TARGET_DIRS,
  generateFilesForTargets,
} from '../adapters/index.js';
import {
  GENERATED_MD_BANNER,
  GENERATED_TOML_BANNER,
  stripMarkdownBanner,
} from '../adapters/shared.js';
import { loadSourceBundle } from '../core/loader.js';
import type { ConflictDecision, SyncConflictInfo } from '../core/prompt.js';
import type { GeneratedFile, TargetName } from '../types.js';

export type FileSyncStatus =
  | 'created'
  | 'updated'
  | 'unchanged'
  | 'deleted'
  | 'conflict'
  | 'imported';

export type ConflictPolicy = 'prompt' | 'overwrite' | 'skip' | 'fail';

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
  onConflict?: ConflictPolicy;
  resolveConflict?: (info: SyncConflictInfo) => Promise<ConflictDecision>;
}

export interface SyncResult {
  files: SyncFileResult[];
  outOfSync: boolean;
  hasConflicts: boolean;
}

async function readNormalized(filePath: string): Promise<string | null> {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    return raw.replace(/\r\n/g, '\n');
  } catch {
    return null;
  }
}

function isManagedByDotai(file: GeneratedFile, existingContent: string): boolean {
  if (file.kind === 'mcp') {
    // JSON MCP files cannot carry comments; TOML carries a banner
    if (file.relativePath.endsWith('.toml')) {
      return existingContent.includes(GENERATED_TOML_BANNER);
    }
    return true;
  }
  return existingContent.includes(GENERATED_MD_BANNER);
}

async function listFilesRecursive(
  baseDir: string,
  currentDir: string,
): Promise<string[]> {
  let entries: Array<{ name: string; isFile(): boolean; isDirectory(): boolean }>;
  try {
    entries = await fs.readdir(currentDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const results: string[] = [];
  for (const entry of entries) {
    const fullPath = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await listFilesRecursive(baseDir, fullPath)));
    } else if (entry.isFile()) {
      results.push(path.relative(baseDir, fullPath).split(path.sep).join('/'));
    }
  }
  return results;
}

export async function runSync(options: SyncOptions): Promise<SyncResult> {
  const bundle = await loadSourceBundle(options.rootDir);
  const selectedTargets =
    options.targets && options.targets.length > 0
      ? options.targets
      : bundle.config.targets;
  const generated = generateFilesForTargets(bundle, selectedTargets);
  const shouldWrite = !options.dryRun && !options.check;
  let conflictPolicy: ConflictPolicy = options.onConflict ?? 'overwrite';

  const files: SyncFileResult[] = [];
  const expectedPaths = new Set<string>();
  let outOfSync = false;
  let hasConflicts = false;

  for (const file of generated) {
    expectedPaths.add(file.relativePath);
    const fullPath = path.join(bundle.rootDir, ...file.relativePath.split('/'));
    const existing = await readNormalized(fullPath);
    const nextContent = file.content.replace(/\r\n/g, '\n');

    let status: FileSyncStatus;
    if (existing === null) {
      status = 'created';
      outOfSync = true;
    } else if (existing === nextContent) {
      status = 'unchanged';
    } else if (
      (file.kind === 'skill' || file.kind === 'rule') &&
      !isManagedByDotai(file, existing) &&
      conflictPolicy !== 'overwrite'
    ) {
      // Unmanaged file exists at target with different content
      outOfSync = true;

      if (!shouldWrite) {
        status = 'conflict';
        hasConflicts = true;
      } else if (conflictPolicy === 'skip' || conflictPolicy === 'fail') {
        status = 'conflict';
        hasConflicts = true;
      } else if (conflictPolicy === 'prompt' && options.resolveConflict) {
        const decision = await options.resolveConflict({
          file,
          existingContent: existing,
        });

        if (decision === 'overwrite-all') {
          conflictPolicy = 'overwrite';
          status = 'updated';
        } else if (decision === 'skip-all') {
          conflictPolicy = 'skip';
          status = 'conflict';
          hasConflicts = true;
        } else if (decision === 'overwrite') {
          status = 'updated';
        } else if (decision === 'import' && file.sourceRelativePath) {
          const sourceDest = path.join(
            bundle.dotaiDir,
            ...file.sourceRelativePath.split('/'),
          );
          await fs.mkdir(path.dirname(sourceDest), { recursive: true });
          const cleanContent = /\.(md|mdc)$/i.test(file.relativePath)
            ? stripMarkdownBanner(existing)
            : existing;
          await fs.writeFile(sourceDest, cleanContent, 'utf8');
          status = 'imported';
        } else {
          status = 'conflict';
          hasConflicts = true;
        }
      } else {
        status = 'conflict';
        hasConflicts = true;
      }
    } else {
      status = 'updated';
      outOfSync = true;
    }

    if (shouldWrite && (status === 'created' || status === 'updated')) {
      await fs.mkdir(path.dirname(fullPath), { recursive: true });
      await fs.writeFile(fullPath, nextContent, 'utf8');
    }

    files.push({ file, status, previousContent: existing });
  }

  // Optional orphan cleanup for multi-file rule directories and skill directories
  if (options.clean) {
    for (const target of selectedTargets) {
      const ruleRelDir = MULTI_RULE_DIRS[target];
      if (ruleRelDir) {
        const absDir = path.join(bundle.rootDir, ...ruleRelDir.split('/'));
        let entries: Array<{ name: string; isFile(): boolean }>;
        try {
          entries = await fs.readdir(absDir, { withFileTypes: true });
        } catch {
          entries = [];
        }

        for (const entry of entries) {
          if (!entry.isFile() || !/\.(md|mdc)$/i.test(entry.name)) continue;
          const relPath = `${ruleRelDir}/${entry.name}`;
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

      const skillRelDir = SKILL_TARGET_DIRS[target];
      if (skillRelDir) {
        const absSkillRoot = path.join(
          bundle.rootDir,
          ...skillRelDir.split('/'),
        );
        const relFiles = await listFilesRecursive(absSkillRoot, absSkillRoot);

        for (const subRel of relFiles) {
          const relPath = `${skillRelDir}/${subRel}`;
          if (expectedPaths.has(relPath)) continue;

          const fullPath = path.join(absSkillRoot, ...subRel.split('/'));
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
              kind: 'skill',
            },
            status: 'deleted',
            previousContent: existing,
          });
        }
      }
    }
  }

  return { files, outOfSync, hasConflicts };
}
