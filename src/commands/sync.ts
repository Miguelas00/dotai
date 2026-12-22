import fs from 'node:fs/promises';
import path from 'node:path';
import {
  GLOBAL_MULTI_RULE_DIRS,
  GLOBAL_SKILL_TARGET_DIRS,
  LEGACY_PROJECT_DIRS,
  MULTI_RULE_DIRS,
  SKILL_TARGET_DIRS,
  generateFilesForTargets,
} from '../adapters/index.js';
import {
  GENERATED_IGNORE_BANNER,
  GENERATED_MD_BANNER,
  GENERATED_TOML_BANNER,
  hasGeneratedBanner,
  stripMarkdownBanner,
} from '../adapters/shared.js';
import { DOTAI_DIR_NAME, isBinaryBuffer, loadSourceBundle } from '../core/loader.js';
import { stripBom } from '../core/frontmatter.js';
import {
  readLockfile,
  verifyLockfile,
  writeLockfile,
  type LockDriftItem,
} from '../core/lockfile.js';
import type { ConflictDecision, SyncConflictInfo } from '../core/prompt.js';
import { scanMcpSecrets, type SecretFinding } from '../core/secrets.js';
import { revealJsonEscapes, scanHiddenUnicode } from '../core/unicode.js';
import { assertNoSymlinkInPath, guardWrite, leavesRepository } from '../core/safe-path.js';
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
  /** Existing user file that made sync skip this one (see GeneratedFile.conflictsWith) */
  blockedBy?: string;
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
  /** dotai-generated files left in legacy directories (only filled when not cleaning) */
  legacyOrphans: string[];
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

const PROJECT_TARGET_MCP_SPECS: Partial<
  Record<TargetName, { relativePath: string; mergeJsonKey?: string }>
> = {
  cursor: { relativePath: '.cursor/mcp.json' },
  claude: { relativePath: '.mcp.json' },
  gemini: { relativePath: '.gemini/settings.json', mergeJsonKey: 'mcpServers' },
  copilot: { relativePath: '.vscode/mcp.json' },
  codex: { relativePath: '.codex/config.toml' },
  antigravity: { relativePath: '.agent/mcp.json' },
  windsurf: { relativePath: '.windsurf/mcp.json' },
  cline: { relativePath: '.cline/mcp.json' },
  zed: { relativePath: '.zed/settings.json', mergeJsonKey: 'context_servers' },
  opencode: { relativePath: 'opencode.json', mergeJsonKey: 'mcp' },
};

const GLOBAL_TARGET_MCP_SPECS: Partial<
  Record<TargetName, { relativePath: string; mergeJsonKey?: string }>
> = {
  cursor: { relativePath: '.cursor/mcp.json', mergeJsonKey: 'mcpServers' },
  claude: { relativePath: '.claude.json', mergeJsonKey: 'mcpServers' },
  gemini: { relativePath: '.gemini/settings.json', mergeJsonKey: 'mcpServers' },
  codex: { relativePath: '.codex/config.toml' },
  antigravity: {
    relativePath: '.gemini/antigravity/mcp_config.json',
    mergeJsonKey: 'mcpServers',
  },
  opencode: { relativePath: '.config/opencode/opencode.json', mergeJsonKey: 'mcp' },
};

const PROJECT_SINGLE_RULE_FILES: Partial<Record<TargetName, string>> = {
  claude: 'CLAUDE.md',
  gemini: 'GEMINI.md',
  copilot: '.github/copilot-instructions.md',
  codex: 'AGENTS.md',
  zed: '.rules',
  opencode: 'AGENTS.md',
};

const GLOBAL_SINGLE_RULE_FILES: Partial<Record<TargetName, string>> = {
  claude: '.claude/CLAUDE.md',
  gemini: '.gemini/GEMINI.md',
  codex: '.codex/AGENTS.md',
  antigravity: '.gemini/GEMINI.md',
  opencode: '.config/opencode/AGENTS.md',
};

const PROJECT_IGNORE_FILES: Partial<Record<TargetName, string>> = {
  cursor: '.cursorignore',
  cline: '.clineignore',
  windsurf: '.codeiumignore',
};

export const SYNC_STATE_FILE_NAME = '.sync-state.json';

async function readPreviouslyManagedServers(
  dotaiDir: string,
  lockfileServers: string[],
): Promise<Set<string>> {
  const managed = new Set<string>(lockfileServers);
  try {
    const raw = stripBom(
      await fs.readFile(path.join(dotaiDir, SYNC_STATE_FILE_NAME), 'utf8'),
    );
    const parsed = JSON.parse(raw) as unknown;
    if (
      isPlainObject(parsed) &&
      Array.isArray(parsed.managedServers)
    ) {
      for (const item of parsed.managedServers) {
        if (typeof item === 'string' && item.length > 0) {
          managed.add(item);
        }
      }
    }
  } catch {
    // ignore missing or unreadable sync state
  }
  return managed;
}

async function writeManagedServersState(
  rootDir: string,
  dotaiDir: string,
  serverNames: Set<string>,
  scope: SyncScope,
): Promise<void> {
  const sorted = Array.from(serverNames).sort((a, b) => a.localeCompare(b, 'en'));
  const statePath = path.join(dotaiDir, SYNC_STATE_FILE_NAME);
  const nextRaw = `${JSON.stringify({ managedServers: sorted }, null, 2)}\n`;
  try {
    const existingRaw = await fs.readFile(statePath, 'utf8');
    if (existingRaw === nextRaw) return;
  } catch {
    // file does not exist yet
  }
  await guardWrite(rootDir, statePath, scope);
  await fs.writeFile(statePath, nextRaw, 'utf8');
}

async function findExistingPath(
  rootDir: string,
  relativePaths: string[],
): Promise<string | null> {
  for (const rel of relativePaths) {
    try {
      await fs.access(path.join(rootDir, ...rel.split('/')));
      return rel;
    } catch {
      // not present
    }
  }
  return null;
}

function tryMergeJsonKey(
  existingRaw: string,
  generatedRaw: string,
  key: string,
  previouslyManagedServers: Set<string>,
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

  const existingSection: Record<string, unknown> = Object.create(null);
  if (isPlainObject(existingParsed[key])) {
    for (const [k, v] of Object.entries(
      existingParsed[key] as Record<string, unknown>,
    )) {
      existingSection[k] = v;
    }
  }
  const generatedSection = isPlainObject(generatedParsed[key])
    ? generatedParsed[key]
    : {};

  // Drop servers that were previously synced by dotai but deleted/disabled in .dotai/mcp.json
  for (const prevName of previouslyManagedServers) {
    if (!Object.prototype.hasOwnProperty.call(generatedSection, prevName)) {
      delete existingSection[prevName];
    }
  }

  const mergedSection = Object.fromEntries(
    Object.entries({ ...existingSection, ...generatedSection }).sort(([a], [b]) =>
      a.localeCompare(b, 'en'),
    ),
  );

  const merged: Record<string, unknown> = {
    ...existingParsed,
    [key]: mergedSection,
  };

  return `${JSON.stringify(merged, null, 2)}\n`;
}

function isManagedByDotai(
  file: GeneratedFile,
  existingContent: string,
  knownServerNames: Set<string>,
  previouslyManagedServers: Set<string>,
): boolean {
  if (file.kind === 'ignore') {
    return hasGeneratedBanner(existingContent, GENERATED_IGNORE_BANNER);
  }
  if (file.kind === 'mcp') {
    if (file.relativePath.endsWith('.toml')) {
      return hasGeneratedBanner(existingContent, GENERATED_TOML_BANNER);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(stripBom(existingContent));
    } catch {
      return false;
    }
    if (!isPlainObject(parsed)) {
      return false;
    }
    if (file.mergeJsonKey) {
      return true;
    }

    const keys = Object.keys(parsed);
    if (keys.some((k) => k !== 'mcpServers' && k !== 'servers')) {
      return false;
    }
    const container = isPlainObject(parsed.mcpServers)
      ? parsed.mcpServers
      : isPlainObject(parsed.servers)
        ? parsed.servers
        : null;
    if (!container) {
      return keys.length === 0;
    }
    return Object.keys(container).every(
      (srvName) =>
        knownServerNames.has(srvName) || previouslyManagedServers.has(srvName),
    );
  }
  return hasGeneratedBanner(existingContent, GENERATED_MD_BANNER);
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

/** Shown instead of a file that a link takes outside the project: it may be private. */
const OUTSIDE_LINK_NOTE = '(symbolic link that leaves the project or points to private files: content not read)\n';

export async function runSync(options: SyncOptions): Promise<SyncResult> {
  const scope: SyncScope = options.scope ?? 'project';
  const bundle = await loadSourceBundle(options.rootDir, scope);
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
      // Real binary assets have no text; text files with stray bytes still carry it.
      if (skillFile.binaryContent && !skillFile.content) continue;
      const hits = scanHiddenUnicode(skillFile.content);
      if (hits.length > 0) {
        unicodeFindings.push({
          file: `${DOTAI_DIR_NAME}/${bundle.config.skillsDir}/${skill.slug}/${skillFile.relativePath}`,
          count: hits.reduce((s, h) => s + h.count, 0),
          categories: Array.from(new Set(hits.map((h) => h.category))),
        });
      }
    }
  }
  for (const relTarget of [bundle.config.mcpFile, bundle.config.ignoreFile]) {
    try {
      const rawFile = stripBom(
        await fs.readFile(path.join(bundle.dotaiDir, relTarget), 'utf8'),
      );
      const hits = scanHiddenUnicode(
        relTarget === bundle.config.mcpFile ? revealJsonEscapes(rawFile) : rawFile,
      );
      if (hits.length > 0) {
        unicodeFindings.push({
          file: `${DOTAI_DIR_NAME}/${relTarget.replace(/\\/g, '/')}`,
          count: hits.reduce((s, h) => s + h.count, 0),
          categories: Array.from(new Set(hits.map((h) => h.category))),
        });
      }
    } catch {
      // file does not exist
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
      legacyOrphans: [],
    };
  }

  const previouslyManagedServers = await readPreviouslyManagedServers(
    bundle.dotaiDir,
    lockfile ? Object.keys(lockfile.mcpServers) : [],
  );
  const generated = generateFilesForTargets(bundle, selectedTargets, scope);
  const knownServerNames = new Set(Object.keys(bundle.mcp.servers));
  const activeServerNames = new Set(
    Object.entries(bundle.mcp.servers)
      .filter(([, srv]) => !srv.disabled)
      .map(([name]) => name),
  );
  let conflictPolicy: ConflictPolicy = options.onConflict ?? 'overwrite';

  const files: SyncFileResult[] = [];
  const expectedPaths = new Set<string>();
  const pendingWrites: Array<() => Promise<void>> = [];
  const skillDirManagedCache = new Map<string, boolean>();
  const isSkillDirManaged = async (file: GeneratedFile): Promise<boolean> => {
    if (file.kind !== 'skill') return false;
    const skillRoot = (
      scope === 'global' ? GLOBAL_SKILL_TARGET_DIRS : SKILL_TARGET_DIRS
    )[file.target];
    if (!skillRoot || !file.relativePath.startsWith(`${skillRoot}/`)) {
      return false;
    }
    const slug = file.relativePath.slice(skillRoot.length + 1).split('/')[0];
    if (!slug) return false;
    const cacheKey = `${file.target}:${slug}`;
    const cached = skillDirManagedCache.get(cacheKey);
    if (cached !== undefined) return cached;

    const skillMdPath = path.join(
      bundle.rootDir,
      ...skillRoot.split('/'),
      slug,
      'SKILL.md',
    );
    const rawSkillMd = await readNormalized(skillMdPath);
    const managed =
      rawSkillMd !== null && hasGeneratedBanner(rawSkillMd, GENERATED_MD_BANNER);
    skillDirManagedCache.set(cacheKey, managed);
    return managed;
  };
  let outOfSync = false;
  let hasConflicts = false;

  for (const rawFile of generated) {
    const file: GeneratedFile = { ...rawFile };
    expectedPaths.add(file.relativePath);
    const fullPath = path.join(bundle.rootDir, ...file.relativePath.split('/'));

    if (file.binaryContent) {
      let existingBuf: Buffer | null = null;
      try {
        existingBuf = await fs.readFile(fullPath);
      } catch {
        existingBuf = null;
      }
      let status: FileSyncStatus;
      if (existingBuf === null) {
        status = 'created';
        outOfSync = true;
      } else if (existingBuf.equals(file.binaryContent)) {
        status = 'unchanged';
      } else if (
        conflictPolicy === 'overwrite' ||
        (await isSkillDirManaged(file))
      ) {
        status = 'updated';
        outOfSync = true;
      } else {
        outOfSync = true;
        status = 'conflict';
        hasConflicts = true;
      }

      if (shouldWrite && (status === 'created' || status === 'updated')) {
        const bufToWrite = file.binaryContent;
        pendingWrites.push(async () => {
          await fs.mkdir(path.dirname(fullPath), { recursive: true });
          await fs.writeFile(fullPath, bufToWrite);
        });
      }

      files.push({ file, status, previousContent: null });
      continue;
    }

    const existing = (await leavesRepository(bundle.rootDir, fullPath, scope))
      ? OUTSIDE_LINK_NOTE
      : await readNormalized(fullPath);
    let nextContent = file.content.replace(/\r\n/g, '\n');

    const blockedBy = file.conflictsWith
      ? await findExistingPath(bundle.rootDir, file.conflictsWith)
      : null;
    if (blockedBy !== null) {
      outOfSync = true;
      hasConflicts = true;
      files.push({ file, status: 'conflict', previousContent: existing, blockedBy });
      continue;
    }

    if (file.mergeJsonKey && existing !== null) {
      const merged = tryMergeJsonKey(
        existing,
        nextContent,
        file.mergeJsonKey,
        previouslyManagedServers,
      );
      if (merged !== null) {
        nextContent = merged;
        file.content = merged;
      } else if (existing.trim() !== '' && existing !== OUTSIDE_LINK_NOTE) {
        // Settings with comments (JSONC) or a syntax error cannot be merged, and
        // replacing them would delete every other setting, whatever the policy.
        outOfSync = true;
        hasConflicts = true;
        files.push({
          file,
          status: 'conflict',
          previousContent: existing,
          blockedBy: file.relativePath,
        });
        continue;
      }
    }

    let status: FileSyncStatus;
    if (existing === null) {
      status = 'created';
      outOfSync = true;
    } else if (existing === nextContent) {
      status = 'unchanged';
    } else if (
      !isManagedByDotai(
        file,
        existing,
        knownServerNames,
        previouslyManagedServers,
      ) &&
      !(await isSkillDirManaged(file)) &&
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
          const cleanContent = /\.(md|mdc)$/i.test(file.relativePath)
            ? stripMarkdownBanner(existing)
            : existing;
          pendingWrites.push(async () => {
            await fs.mkdir(path.dirname(sourceDest), { recursive: true });
            await fs.writeFile(sourceDest, cleanContent, 'utf8');
          });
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
      const contentToWrite = nextContent;
      pendingWrites.push(async () => {
        await fs.mkdir(path.dirname(fullPath), { recursive: true });
        await fs.writeFile(fullPath, contentToWrite, 'utf8');
      });
    }

    files.push({ file, status, previousContent: existing });
  }

  // Clean up standalone/merged target MCP files when active server count drops to 0
  if (previouslyManagedServers.size > 0) {
    const mcpSpecs =
      scope === 'global' ? GLOBAL_TARGET_MCP_SPECS : PROJECT_TARGET_MCP_SPECS;
    for (const target of selectedTargets) {
      const spec = mcpSpecs[target];
      if (!spec || expectedPaths.has(spec.relativePath)) continue;
      expectedPaths.add(spec.relativePath);

      const fullPath = path.join(bundle.rootDir, ...spec.relativePath.split('/'));
      if (await leavesRepository(bundle.rootDir, fullPath, scope)) continue;
      const existing = await readNormalized(fullPath);
      if (existing === null) continue;

      if (spec.mergeJsonKey) {
        const merged = tryMergeJsonKey(
          existing,
          JSON.stringify({ [spec.mergeJsonKey]: {} }),
          spec.mergeJsonKey,
          previouslyManagedServers,
        );
        if (merged !== null && merged !== existing) {
          outOfSync = true;
          if (shouldWrite) {
            const contentToWrite = merged;
            pendingWrites.push(async () => {
              await fs.mkdir(path.dirname(fullPath), { recursive: true });
              await fs.writeFile(fullPath, contentToWrite, 'utf8');
            });
          }
          files.push({
            file: {
              relativePath: spec.relativePath,
              content: merged,
              target,
              kind: 'mcp',
              mergeJsonKey: spec.mergeJsonKey,
            },
            status: 'updated',
            previousContent: existing,
          });
        }
        continue;
      }

      const candidateFile: GeneratedFile = {
        relativePath: spec.relativePath,
        content: '',
        target,
        kind: 'mcp',
      };
      if (
        isManagedByDotai(
          candidateFile,
          existing,
          knownServerNames,
          previouslyManagedServers,
        )
      ) {
        outOfSync = true;
        if (shouldWrite) {
          pendingWrites.push(async () => {
            await fs.unlink(fullPath);
          });
        }
        files.push({
          file: candidateFile,
          status: 'deleted',
          previousContent: existing,
        });
      }
    }
  }

  // Optional orphan cleanup for multi-file rule directories, single-file rules, ignore files, and skill directories
  if (options.clean) {
    const ruleDirs = scope === 'global' ? GLOBAL_MULTI_RULE_DIRS : MULTI_RULE_DIRS;
    const skillDirs =
      scope === 'global' ? GLOBAL_SKILL_TARGET_DIRS : SKILL_TARGET_DIRS;
    const singleRuleFiles =
      scope === 'global' ? GLOBAL_SINGLE_RULE_FILES : PROJECT_SINGLE_RULE_FILES;

    // Files such as AGENTS.md are shared (codex + opencode): never clean one that
    // an enabled target outside this --target selection still generates.
    const otherTargets = bundle.config.targets.filter((t) => !selectedTargets.includes(t));
    const neededByOtherTargets = new Set(
      otherTargets.length > 0
        ? generateFilesForTargets(bundle, otherTargets, scope).map((f) => f.relativePath)
        : [],
    );

    for (const target of selectedTargets) {
      const singleRuleRel = singleRuleFiles[target];
      if (singleRuleRel && !expectedPaths.has(singleRuleRel) && !neededByOtherTargets.has(singleRuleRel)) {
        expectedPaths.add(singleRuleRel);
        const fullPath = path.join(bundle.rootDir, ...singleRuleRel.split('/'));
        const existing = await readNormalized(fullPath);
        if (existing && hasGeneratedBanner(existing, GENERATED_MD_BANNER)) {
          outOfSync = true;
          if (shouldWrite) {
            pendingWrites.push(async () => {
              await fs.unlink(fullPath);
            });
          }
          files.push({
            file: {
              relativePath: singleRuleRel,
              content: '',
              target,
              kind: 'rule',
            },
            status: 'deleted',
            previousContent: existing,
          });
        }
      }

      if (scope === 'project') {
        const ignoreRel = PROJECT_IGNORE_FILES[target];
        if (ignoreRel && !expectedPaths.has(ignoreRel)) {
          expectedPaths.add(ignoreRel);
          const fullPath = path.join(bundle.rootDir, ...ignoreRel.split('/'));
          const existing = await readNormalized(fullPath);
          if (existing && hasGeneratedBanner(existing, GENERATED_IGNORE_BANNER)) {
            outOfSync = true;
            if (shouldWrite) {
              pendingWrites.push(async () => {
                await fs.unlink(fullPath);
              });
            }
            files.push({
              file: {
                relativePath: ignoreRel,
                content: '',
                target,
                kind: 'ignore',
              },
              status: 'deleted',
              previousContent: existing,
            });
          }
        }
      }

      const legacyDirs = scope === 'project' ? LEGACY_PROJECT_DIRS[target] : undefined;
      for (const ruleRelDir of [ruleDirs[target], legacyDirs?.rules]) {
        if (!ruleRelDir) continue;
        const isLegacyRuleDir = ruleRelDir === legacyDirs?.rules;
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
          if (!existing || !hasGeneratedBanner(existing, GENERATED_MD_BANNER)) continue;

          outOfSync = true;
          if (shouldWrite) {
            pendingWrites.push(async () => {
              await fs.unlink(fullPath);
            });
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

        if (isLegacyRuleDir && shouldWrite) {
          pendingWrites.push(async () => {
            try {
              if ((await fs.readdir(absDir)).length === 0) await fs.rmdir(absDir);
            } catch {
              // Directory missing or not removable: leave it alone
            }
          });
        }
      }

      for (const skillRelDir of [skillDirs[target], legacyDirs?.skills]) {
        if (!skillRelDir) continue;
        const isLegacySkillDir = skillRelDir === legacyDirs?.skills;
        const absSkillRoot = path.join(
          bundle.rootDir,
          ...skillRelDir.split('/'),
        );
        const relFiles = await listFilesRecursive(absSkillRoot, absSkillRoot);
        const managedSkillSlugs = new Set<string>();
        const cachedContents = new Map<string, string | null>();
        const cachedBuffers = new Map<string, Buffer | null>();

        for (const subRel of relFiles) {
          const fullPath = path.join(absSkillRoot, ...subRel.split('/'));
          let rawBuf: Buffer | null = null;
          try {
            rawBuf = await fs.readFile(fullPath);
          } catch {
            rawBuf = null;
          }
          if (rawBuf === null) {
            cachedBuffers.set(subRel, null);
            cachedContents.set(subRel, null);
            continue;
          }
          if (isBinaryBuffer(rawBuf)) {
            cachedBuffers.set(subRel, rawBuf);
            cachedContents.set(subRel, null);
            continue;
          }
          const existing = stripBom(rawBuf.toString('utf8')).replace(/\r\n/g, '\n');
          cachedBuffers.set(subRel, null);
          cachedContents.set(subRel, existing);
          const skillSlug = subRel.split('/')[0];
          if (skillSlug && hasGeneratedBanner(existing, GENERATED_MD_BANNER)) {
            managedSkillSlugs.add(skillSlug);
          }
        }

        const deletedDirs = new Set<string>();
        for (const subRel of relFiles) {
          const relPath = `${skillRelDir}/${subRel}`;
          if (expectedPaths.has(relPath)) continue;

          const skillSlug = subRel.split('/')[0] ?? '';
          const existing = cachedContents.get(subRel) ?? null;
          const existingBuf = cachedBuffers.get(subRel) ?? null;
          const isManagedFile =
            (existing !== null && hasGeneratedBanner(existing, GENERATED_MD_BANNER)) ||
            managedSkillSlugs.has(skillSlug);
          if (!isManagedFile || (existing === null && existingBuf === null)) continue;

          const fullPath = path.join(absSkillRoot, ...subRel.split('/'));
          outOfSync = true;
          if (shouldWrite) {
            pendingWrites.push(async () => {
              await fs.unlink(fullPath);
            });
            deletedDirs.add(path.dirname(fullPath));
          }

          files.push({
            file: {
              relativePath: relPath,
              content: '',
              ...(existingBuf ? { binaryContent: existingBuf } : {}),
              target,
              kind: 'skill',
            },
            status: 'deleted',
            previousContent: existing,
          });
        }

        if (shouldWrite) {
          const sortedDirs = Array.from(deletedDirs).sort(
            (a, b) => b.length - a.length,
          );
          if (sortedDirs.length > 0) {
            pendingWrites.push(async () => {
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
            });
          }
        }

        if (isLegacySkillDir && shouldWrite) {
          pendingWrites.push(async () => {
            try {
              if ((await fs.readdir(absSkillRoot)).length === 0) await fs.rmdir(absSkillRoot);
            } catch {
              // Directory missing or not removable: leave it alone
            }
          });
        }
      }
    }
  }

  const legacyOrphans =
    !options.clean && scope === 'project'
      ? await findLegacyOrphans(bundle.rootDir, selectedTargets)
      : [];

  const abortedByFail = conflictPolicy === 'fail' && hasConflicts;
  if (shouldWrite && !abortedByFail) {
    // A cloned repository could plant links (e.g. `.claude -> ~/.ssh`). In the
    // project scope, refuse before writing anything. Global mode is the user's own
    // home, where dotfile managers legitimately symlink these folders.
    if (scope === 'project') {
      for (const entry of files) {
        if (entry.status === 'unchanged' || entry.status === 'conflict') continue;
        const rel = entry.status === 'imported' && entry.file.sourceRelativePath
          ? `${DOTAI_DIR_NAME}/${entry.file.sourceRelativePath}`
          : entry.file.relativePath;
        await assertNoSymlinkInPath(bundle.rootDir, path.join(bundle.rootDir, ...rel.split('/')));
        if (entry.previousContent === OUTSIDE_LINK_NOTE) {
          throw new Error(`Refusing to import "${entry.file.relativePath}": it is a symbolic link that leaves the project or points to private files.`);
        }
      }
    }
    for (const writeTask of pendingWrites) {
      await writeTask();
    }
    await writeManagedServersState(bundle.rootDir, bundle.dotaiDir, activeServerNames, scope);
    if (options.updateLock) {
      await writeLockfile(bundle.dotaiDir, bundle, scope);
    }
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
    lockDrift: options.updateLock && shouldWrite && !abortedByFail ? [] : lockDrift,
    legacyOrphans,
  };
}

async function findLegacyOrphans(
  rootDir: string,
  targets: TargetName[],
): Promise<string[]> {
  const found: string[] = [];
  for (const target of targets) {
    const legacy = LEGACY_PROJECT_DIRS[target];
    if (!legacy) continue;

    if (legacy.rules) {
      const absDir = path.join(rootDir, ...legacy.rules.split('/'));
      let entries: Array<{ name: string; isFile(): boolean }> = [];
      try {
        entries = await fs.readdir(absDir, { withFileTypes: true });
      } catch {
        entries = [];
      }
      for (const entry of entries) {
        if (!entry.isFile() || !/\.(md|mdc)$/i.test(entry.name)) continue;
        const content = await readNormalized(path.join(absDir, entry.name));
        if (content != null && hasGeneratedBanner(content, GENERATED_MD_BANNER)) found.push(`${legacy.rules}/${entry.name}`);
      }
    }

    if (legacy.skills) {
      const absRoot = path.join(rootDir, ...legacy.skills.split('/'));
      let entries: Array<{ name: string; isDirectory(): boolean }> = [];
      try {
        entries = await fs.readdir(absRoot, { withFileTypes: true });
      } catch {
        entries = [];
      }
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const content = await readNormalized(path.join(absRoot, entry.name, 'SKILL.md'));
        if (content != null && hasGeneratedBanner(content, GENERATED_MD_BANNER)) {
          found.push(`${legacy.skills}/${entry.name}/SKILL.md`);
        }
      }
    }
  }
  return found.sort();
}
