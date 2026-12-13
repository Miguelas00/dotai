import fs from 'node:fs/promises';
import path from 'node:path';
import {
  GLOBAL_MULTI_RULE_DIRS,
  GLOBAL_SKILL_TARGET_DIRS,
  MULTI_RULE_DIRS,
  SKILL_TARGET_DIRS,
  generateFilesForTargets,
} from '../adapters/index.js';
import {
  GENERATED_IGNORE_BANNER,
  GENERATED_MD_BANNER,
  GENERATED_TOML_BANNER,
  stripMarkdownBanner,
} from '../adapters/shared.js';
import { DOTAI_DIR_NAME, loadSourceBundle } from '../core/loader.js';
import { stripBom } from '../core/frontmatter.js';
import {
  readLockfile,
  verifyLockfile,
  writeLockfile,
  type LockDriftItem,
} from '../core/lockfile.js';
import type { ConflictDecision, SyncConflictInfo } from '../core/prompt.js';
import { scanMcpSecrets, type SecretFinding } from '../core/secrets.js';
import { scanHiddenUnicode } from '../core/unicode.js';
import type { GeneratedFile, SyncScope, TargetName } from '../types.js';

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

export interface UnicodeBlockedFile {
  file: string;
  count: number;
  categories: string[];
}

export interface SyncOptions {
  rootDir: string;
  targets?: TargetName[];
  scope?: SyncScope;
  dryRun?: boolean;
  check?: boolean;
  clean?: boolean;
  allowSecrets?: boolean;
  allowUnsafe?: boolean;
  updateLock?: boolean;
  onConflict?: ConflictPolicy;
  resolveConflict?: (info: SyncConflictInfo) => Promise<ConflictDecision>;
}

export interface SyncResult {
  files: SyncFileResult[];
  outOfSync: boolean;
  hasConflicts: boolean;
  blockedBySecrets: boolean;
  secretFindings: SecretFinding[];
  blockedByUnicode: boolean;
  unicodeFindings: UnicodeBlockedFile[];
  blockedByLockDrift: boolean;
  lockDrift: LockDriftItem[];
}

async function readNormalized(filePath: string): Promise<string | null> {
  try {
    const raw = stripBom(await fs.readFile(filePath, 'utf8'));
    return raw.replace(/\r\n/g, '\n');
  } catch {
    return null;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function tryMergeJsonKey(
  existingRaw: string,
  generatedRaw: string,
  key: string,
): string | null {
  let existingParsed: unknown;
  let generatedParsed: unknown;
  try {
    existingParsed = JSON.parse(existingRaw);
    generatedParsed = JSON.parse(generatedRaw);
  } catch {
    return null;
  }

  if (!isPlainObject(existingParsed) || !isPlainObject(generatedParsed)) {
    return null;
  }

  const existingSection = isPlainObject(existingParsed[key])
    ? existingParsed[key]
    : {};
  const generatedSection = isPlainObject(generatedParsed[key])
    ? generatedParsed[key]
    : {};

  const mergedSection = Object.fromEntries(
    Object.entries({ ...existingSection, ...generatedSection }).sort(([a], [b]) =>
      a.localeCompare(b),
    ),
  );

  const merged: Record<string, unknown> = {
    ...existingParsed,
    [key]: mergedSection,
  };

  return `${JSON.stringify(merged, null, 2)}\n`;
}

function isManagedByDotai(file: GeneratedFile, existingContent: string): boolean {
  if (file.kind === 'ignore') {
    return existingContent.includes(GENERATED_IGNORE_BANNER);
  }
  if (file.kind === 'mcp') {
    if (file.relativePath.endsWith('.toml')) {
      return existingContent.includes(GENERATED_TOML_BANNER);
    }
    if (file.mergeJsonKey) {
      try {
        return isPlainObject(JSON.parse(existingContent));
      } catch {
        return false;
      }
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
  const scope: SyncScope = options.scope ?? 'project';
  const bundle = await loadSourceBundle(options.rootDir);
  const selectedTargets =
    options.targets && options.targets.length > 0
      ? options.targets
      : bundle.config.targets;
  const shouldWrite = !options.dryRun && !options.check;
  const secretFindings = scanMcpSecrets(bundle.mcp, { includeDisabled: false });
  const blockedBySecrets = secretFindings.length > 0 && !options.allowSecrets;

  const unicodeFindings: UnicodeBlockedFile[] = [];
  for (const rule of bundle.rules) {
    const rawRule = await fs.readFile(rule.filePath, 'utf8');
    const hits = scanHiddenUnicode(rawRule);
    if (hits.length > 0) {
      unicodeFindings.push({
        file: `${DOTAI_DIR_NAME}/${bundle.config.rulesDir}/${path.basename(rule.filePath)}`,
        count: hits.reduce((s, h) => s + h.count, 0),
        categories: Array.from(new Set(hits.map((h) => h.category))),
      });
    }
  }
  for (const skill of bundle.skills) {
    for (const skillFile of skill.files) {
      if (!/^SKILL\.md$/i.test(skillFile.relativePath)) continue;
      const hits = scanHiddenUnicode(skillFile.content);
      if (hits.length > 0) {
        unicodeFindings.push({
          file: `${DOTAI_DIR_NAME}/${bundle.config.skillsDir}/${skill.slug}/SKILL.md`,
          count: hits.reduce((s, h) => s + h.count, 0),
          categories: Array.from(new Set(hits.map((h) => h.category))),
        });
      }
    }
  }
  const blockedByUnicode = unicodeFindings.length > 0 && !options.allowUnsafe;

  const lockfile = await readLockfile(bundle.dotaiDir);
  const lockDrift = lockfile ? verifyLockfile(bundle, lockfile) : [];
  const hasDangerousDrift = lockDrift.some(
    (d) => d.change === 'added' || d.change === 'modified',
  );
  const blockedByLockDrift =
    hasDangerousDrift && !options.updateLock && !options.allowUnsafe;

  if (shouldWrite && (blockedBySecrets || blockedByUnicode || blockedByLockDrift)) {
    return {
      files: [],
      outOfSync: true,
      hasConflicts: false,
      blockedBySecrets,
      secretFindings,
      blockedByUnicode,
      unicodeFindings,
      blockedByLockDrift,
      lockDrift,
    };
  }

  const generated = generateFilesForTargets(bundle, selectedTargets, scope);
  let conflictPolicy: ConflictPolicy = options.onConflict ?? 'overwrite';

  const files: SyncFileResult[] = [];
  const expectedPaths = new Set<string>();
  let outOfSync = false;
  let hasConflicts = false;

  for (const rawFile of generated) {
    const file: GeneratedFile = { ...rawFile };
    expectedPaths.add(file.relativePath);
    const fullPath = path.join(bundle.rootDir, ...file.relativePath.split('/'));
    const existing = await readNormalized(fullPath);
    let nextContent = file.content.replace(/\r\n/g, '\n');

    if (file.mergeJsonKey && existing !== null) {
      const merged = tryMergeJsonKey(existing, nextContent, file.mergeJsonKey);
      if (merged !== null) {
        nextContent = merged;
        file.content = merged;
      }
    }

    let status: FileSyncStatus;
    if (existing === null) {
      status = 'created';
      outOfSync = true;
    } else if (existing === nextContent) {
      status = 'unchanged';
    } else if (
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
    const ruleDirs = scope === 'global' ? GLOBAL_MULTI_RULE_DIRS : MULTI_RULE_DIRS;
    const skillDirs =
      scope === 'global' ? GLOBAL_SKILL_TARGET_DIRS : SKILL_TARGET_DIRS;

    for (const target of selectedTargets) {
      const ruleRelDir = ruleDirs[target];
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

      const skillRelDir = skillDirs[target];
      if (skillRelDir) {
        const absSkillRoot = path.join(
          bundle.rootDir,
          ...skillRelDir.split('/'),
        );
        const relFiles = await listFilesRecursive(absSkillRoot, absSkillRoot);
        const activeSkillSlugs = new Set(bundle.skills.map((s) => s.slug));
        const managedSkillSlugs = new Set<string>();
        const cachedContents = new Map<string, string | null>();

        for (const subRel of relFiles) {
          const fullPath = path.join(absSkillRoot, ...subRel.split('/'));
          const existing = await readNormalized(fullPath);
          cachedContents.set(subRel, existing);
          const skillSlug = subRel.split('/')[0];
          if (
            skillSlug &&
            ((existing !== null && existing.includes(GENERATED_MD_BANNER)) ||
              activeSkillSlugs.has(skillSlug))
          ) {
            managedSkillSlugs.add(skillSlug);
          }
        }

        const deletedDirs = new Set<string>();
        for (const subRel of relFiles) {
          const relPath = `${skillRelDir}/${subRel}`;
          if (expectedPaths.has(relPath)) continue;

          const skillSlug = subRel.split('/')[0] ?? '';
          const existing = cachedContents.get(subRel) ?? null;
          const isManagedFile =
            (existing !== null && existing.includes(GENERATED_MD_BANNER)) ||
            managedSkillSlugs.has(skillSlug);
          if (!isManagedFile || existing === null) continue;

          const fullPath = path.join(absSkillRoot, ...subRel.split('/'));
          outOfSync = true;
          if (shouldWrite) {
            await fs.unlink(fullPath);
            deletedDirs.add(path.dirname(fullPath));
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

        if (shouldWrite) {
          // Prune empty directories left inside managed skills
          const sortedDirs = Array.from(deletedDirs).sort(
            (a, b) => b.length - a.length,
          );
          for (const dir of sortedDirs) {
            let current = dir;
            while (current.startsWith(absSkillRoot) && current !== absSkillRoot) {
              try {
                const remaining = await fs.readdir(current);
                if (remaining.length > 0) break;
                await fs.rmdir(current);
                current = path.dirname(current);
              } catch {
                break;
              }
            }
          }
        }
      }
    }
  }

  if (shouldWrite && options.updateLock) {
    await writeLockfile(bundle.dotaiDir, bundle);
  }

  return {
    files,
    outOfSync,
    hasConflicts,
    blockedBySecrets,
    secretFindings,
    blockedByUnicode,
    unicodeFindings,
    blockedByLockDrift,
    lockDrift: options.updateLock && shouldWrite ? [] : lockDrift,
  };
}
