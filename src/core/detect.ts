import fs from 'node:fs/promises';
import path from 'node:path';
import { ADAPTERS } from '../adapters/index.js';
import { runAudit, type AuditResult } from '../commands/audit.js';
import { runImport, type ImportResult } from '../commands/import.js';
import {
  runSync,
  type ConflictPolicy,
  type FileSyncStatus,
  type SyncResult,
  type UnicodeBlockedFile,
} from '../commands/sync.js';
import { DOTAI_DIR_NAME, loadSourceBundle } from './loader.js';
import { readLockfile, verifyLockfile, type LockDriftItem } from './lockfile.js';
import { redactMcpConfig, redactSecretsInText, type SecretFinding } from './secrets.js';
import {
  GLOBAL_SUPPORTED_TARGETS,
  SUPPORTED_TARGETS,
  type McpConfig,
  type SyncScope,
  type TargetName,
} from '../types.js';

export interface DetectedTool {
  target: TargetName;
  label: string;
  supportedInScope: boolean;
  detected: boolean;
  pathsFound: string[];
  ruleCount: number;
  skillCount: number;
  mcpCount: number;
}

export interface DashboardRuleSummary {
  slug: string;
  description: string;
  globs: string[];
  alwaysApply: boolean;
  lines: number;
  tokens: number;
  preview: string;
  content: string;
}

export interface DashboardSkillSummary {
  slug: string;
  files: number;
  lines: number;
  tokens: number;
}

export interface DashboardSyncFileSummary {
  relativePath: string;
  target: TargetName;
  sharedTargets?: TargetName[];
  kind: 'rule' | 'mcp' | 'skill' | 'ignore';
  status: FileSyncStatus;
}

export interface DotaiDashboardState {
  scope: SyncScope;
  rootDir: string;
  dotaiDir: string;
  initialized: boolean;
  tools: DetectedTool[];
  configTargets: TargetName[];
  rules: DashboardRuleSummary[];
  skills: DashboardSkillSummary[];
  mcp: McpConfig;
  ignorePatterns: string[];
  lockfile: {
    exists: boolean;
    updatedAt: string | null;
    trackedServers: number;
    trackedSkills: number;
    drift: LockDriftItem[];
  };
  audit: AuditResult;
  sync: {
    files: DashboardSyncFileSummary[];
    outOfSync: boolean;
    hasConflicts: boolean;
    blockedBySecrets: boolean;
    secretFindings: SecretFinding[];
    blockedByUnicode: boolean;
    unicodeFindings: UnicodeBlockedFile[];
    blockedByLockDrift: boolean;
    lockDrift: LockDriftItem[];
  };
}

export interface MigrationOptions {
  rootDir: string;
  scope?: SyncScope;
  from: TargetName;
  to: TargetName[];
  onConflict?: ConflictPolicy;
  allowSecrets?: boolean;
  allowUnsafe?: boolean;
  updateLock?: boolean;
  dryRun?: boolean;
}

export interface MigrationResult {
  dryRun: boolean;
  from: TargetName;
  to: TargetName[];
  imported: ImportResult;
  sync: SyncResult;
}

interface ToolPathsSpec {
  ruleDirs: string[];
  ruleFiles: string[];
  skillDirs: string[];
  mcpFiles: Array<{ rel: string; kind: 'json' | 'toml' | 'opencode' }>;
}

const PROJECT_TOOL_PATHS: Record<TargetName, ToolPathsSpec> = {
  cursor: {
    ruleDirs: ['.cursor/rules'],
    ruleFiles: ['.cursorrules'],
    skillDirs: ['.cursor/skills'],
    mcpFiles: [{ rel: '.cursor/mcp.json', kind: 'json' }],
  },
  claude: {
    ruleDirs: [],
    ruleFiles: ['CLAUDE.md'],
    skillDirs: ['.claude/skills'],
    mcpFiles: [{ rel: '.mcp.json', kind: 'json' }],
  },
  gemini: {
    ruleDirs: [],
    ruleFiles: ['GEMINI.md'],
    skillDirs: ['.gemini/skills'],
    mcpFiles: [{ rel: '.gemini/settings.json', kind: 'json' }],
  },
  copilot: {
    ruleDirs: [],
    ruleFiles: ['.github/copilot-instructions.md'],
    skillDirs: ['.github/skills'],
    mcpFiles: [{ rel: '.vscode/mcp.json', kind: 'json' }],
  },
  codex: {
    ruleDirs: [],
    ruleFiles: ['AGENTS.md'],
    skillDirs: ['.codex/skills'],
    mcpFiles: [{ rel: '.codex/config.toml', kind: 'toml' }],
  },
  antigravity: {
    ruleDirs: ['.agents/rules', '.agent/rules'],
    ruleFiles: [],
    skillDirs: ['.agents/skills', '.agent/skills'],
    mcpFiles: [{ rel: '.agent/mcp.json', kind: 'json' }],
  },
  windsurf: {
    ruleDirs: ['.windsurf/rules'],
    ruleFiles: [],
    skillDirs: [],
    mcpFiles: [{ rel: '.windsurf/mcp.json', kind: 'json' }],
  },
  cline: {
    ruleDirs: ['.clinerules'],
    ruleFiles: [],
    skillDirs: [],
    mcpFiles: [{ rel: '.cline/mcp.json', kind: 'json' }],
  },
  zed: {
    ruleDirs: [],
    ruleFiles: ['.rules'],
    skillDirs: [],
    mcpFiles: [{ rel: '.zed/settings.json', kind: 'json' }],
  },
  opencode: {
    ruleDirs: [],
    ruleFiles: ['AGENTS.md'],
    skillDirs: ['.opencode/skills'],
    mcpFiles: [{ rel: 'opencode.json', kind: 'opencode' }],
  },
};

const GLOBAL_TOOL_PATHS: Partial<Record<TargetName, ToolPathsSpec>> = {
  opencode: {
    ruleDirs: [],
    ruleFiles: ['.config/opencode/AGENTS.md'],
    skillDirs: ['.config/opencode/skills'],
    mcpFiles: [{ rel: '.config/opencode/opencode.json', kind: 'opencode' }],
  },
  antigravity: {
    ruleDirs: [],
    ruleFiles: ['.gemini/GEMINI.md'],
    skillDirs: ['.gemini/config/skills'],
    mcpFiles: [{ rel: '.gemini/antigravity/mcp_config.json', kind: 'json' }],
  },
  claude: {
    ruleDirs: [],
    ruleFiles: ['.claude/CLAUDE.md'],
    skillDirs: ['.claude/skills'],
    mcpFiles: [{ rel: '.claude.json', kind: 'json' }],
  },
  gemini: {
    ruleDirs: [],
    ruleFiles: ['.gemini/GEMINI.md'],
    skillDirs: ['.gemini/skills'],
    mcpFiles: [{ rel: '.gemini/settings.json', kind: 'json' }],
  },
  codex: {
    ruleDirs: [],
    ruleFiles: ['.codex/AGENTS.md'],
    skillDirs: ['.codex/skills'],
    mcpFiles: [{ rel: '.codex/config.toml', kind: 'toml' }],
  },
  cursor: {
    ruleDirs: ['.cursor/rules'],
    ruleFiles: [],
    skillDirs: ['.cursor/skills'],
    mcpFiles: [{ rel: '.cursor/mcp.json', kind: 'json' }],
  },
};

async function readTextIfExists(filePath: string): Promise<string | null> {
  try {
    return await fs.readFile(filePath, 'utf8');
  } catch {
    return null;
  }
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

function countJsonMcpServers(raw: string): number {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return 0;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return 0;
  const obj = parsed as Record<string, unknown>;
  const section =
    (obj.mcpServers as Record<string, unknown> | undefined) ??
    (obj.servers as Record<string, unknown> | undefined) ??
    (obj.context_servers as Record<string, unknown> | undefined);
  if (!section || typeof section !== 'object' || Array.isArray(section)) {
    return 0;
  }
  return Object.keys(section).length;
}

function countOpenCodeMcpServers(raw: string): number {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return 0;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return 0;
  const section = (parsed as Record<string, unknown>).mcp;
  if (!section || typeof section !== 'object' || Array.isArray(section)) return 0;
  return Object.keys(section).length;
}

function countTomlMcpServers(raw: string): number {
  const matches = raw.match(/^\s*\[mcp_servers\.(?:"[^"]+"|'[^']+'|[^.\]]+)\]/gm);
  return matches ? matches.length : 0;
}

function countLines(text: string): number {
  const trimmed = text.replace(/\r\n/g, '\n').trimEnd();
  return trimmed.length === 0 ? 0 : trimmed.split('\n').length;
}

export async function detectInstalledTools(
  rootDir: string,
  scope: SyncScope = 'project',
): Promise<DetectedTool[]> {
  const resolvedRoot = path.resolve(rootDir);
  const globalSet = new Set<TargetName>(GLOBAL_SUPPORTED_TARGETS);
  const results: DetectedTool[] = [];

  for (const target of SUPPORTED_TARGETS) {
    const supportedInScope = scope === 'project' ? true : globalSet.has(target);
    const spec =
      scope === 'global' ? GLOBAL_TOOL_PATHS[target] : PROJECT_TOOL_PATHS[target];
    const pathsFound: string[] = [];
    let ruleCount = 0;
    let skillCount = 0;
    let mcpCount = 0;

    if (spec && supportedInScope) {
      for (const relDir of spec.ruleDirs) {
        const absDir = path.join(resolvedRoot, ...relDir.split('/'));
        try {
          const entries = await fs.readdir(absDir, { withFileTypes: true });
          const mdCount = entries.filter(
            (e) => e.isFile() && /\.(md|mdc)$/i.test(e.name),
          ).length;
          if (mdCount > 0) {
            pathsFound.push(relDir);
            ruleCount += mdCount;
          }
        } catch {
          // ignore missing dir
        }
      }

      for (const relFile of spec.ruleFiles) {
        const absFile = path.join(resolvedRoot, ...relFile.split('/'));
        const content = await readTextIfExists(absFile);
        if (content !== null && content.trim().length > 0) {
          pathsFound.push(relFile);
          ruleCount += 1;
        }
      }

      for (const relSkillDir of spec.skillDirs) {
        const absDir = path.join(resolvedRoot, ...relSkillDir.split('/'));
        try {
          const entries = await fs.readdir(absDir, { withFileTypes: true });
          const subDirs = entries.filter((e) => e.isDirectory());
          if (subDirs.length > 0) {
            pathsFound.push(relSkillDir);
            skillCount += subDirs.length;
          }
        } catch {
          // ignore missing dir
        }
      }

      for (const mcpSpec of spec.mcpFiles) {
        const absFile = path.join(resolvedRoot, ...mcpSpec.rel.split('/'));
        const raw = await readTextIfExists(absFile);
        if (raw !== null) {
          const count =
            mcpSpec.kind === 'toml'
              ? countTomlMcpServers(raw)
              : mcpSpec.kind === 'opencode'
                ? countOpenCodeMcpServers(raw)
                : countJsonMcpServers(raw);
          if (count > 0 || (mcpSpec.kind === 'json' && mcpSpec.rel !== '.claude.json' && mcpSpec.rel !== '.gemini/settings.json' && mcpSpec.rel !== '.zed/settings.json')) {
            pathsFound.push(mcpSpec.rel);
            mcpCount += count;
          }
        }
      }
    }

    results.push({
      target,
      label: ADAPTERS[target].label,
      supportedInScope,
      detected: pathsFound.length > 0,
      pathsFound,
      ruleCount,
      skillCount,
      mcpCount,
    });
  }

  return results;
}

export async function inspectDotaiState(
  rootDir: string,
  scope: SyncScope = 'project',
): Promise<DotaiDashboardState> {
  const resolvedRoot = path.resolve(rootDir);
  const dotaiDir = path.join(resolvedRoot, DOTAI_DIR_NAME);
  const tools = await detectInstalledTools(resolvedRoot, scope);
  const initialized = await pathExists(dotaiDir);

  if (!initialized) {
    return {
      scope,
      rootDir: resolvedRoot,
      dotaiDir,
      initialized: false,
      tools,
      configTargets:
        scope === 'global'
          ? [...GLOBAL_SUPPORTED_TARGETS]
          : [...SUPPORTED_TARGETS],
      rules: [],
      skills: [],
      mcp: { servers: {} },
      ignorePatterns: [],
      lockfile: {
        exists: false,
        updatedAt: null,
        trackedServers: 0,
        trackedSkills: 0,
        drift: [],
      },
      audit: {
        score: 100,
        budgets: [],
        findings: [],
        fixesApplied: [],
        summary: { errors: 0, warnings: 0, infos: 0 },
      },
      sync: {
        files: [],
        outOfSync: false,
        hasConflicts: false,
        blockedBySecrets: false,
        secretFindings: [],
        blockedByUnicode: false,
        unicodeFindings: [],
        blockedByLockDrift: false,
        lockDrift: [],
      },
    };
  }

  const bundle = await loadSourceBundle(resolvedRoot, scope);
  let existingLock = null;
  let lockfileError: string | undefined;
  try {
    existingLock = await readLockfile(bundle.dotaiDir);
  } catch (err) {
    lockfileError = err instanceof Error ? err.message : String(err);
  }
  const lockDrift = existingLock ? verifyLockfile(bundle, existingLock) : [];
  let audit: AuditResult;
  let auditError: string | undefined;
  try {
    audit = await runAudit({ rootDir: resolvedRoot, scope });
  } catch (err) {
    auditError = err instanceof Error ? err.message : String(err);
    audit = {
      score: 0,
      budgets: [],
      findings: lockfileError
        ? [
            {
              code: 'lockfile-drift',
              severity: 'error',
              file: `${DOTAI_DIR_NAME}/lock.json`,
              message: lockfileError,
            },
          ]
        : [],
      fixesApplied: [],
      summary: { errors: lockfileError ? 1 : 0, warnings: 0, infos: 0 },
    };
  }
  let syncResult: SyncResult;
  let syncError: string | undefined;
  try {
    syncResult = await runSync({
      rootDir: resolvedRoot,
      scope,
      dryRun: true,
      onConflict: 'skip',
    });
  } catch (err) {
    syncError = err instanceof Error ? err.message : String(err);
    syncResult = {
      files: [],
      // Unknown is not "in sync": make the dashboard show that something is wrong.
      outOfSync: true,
      hasConflicts: false,
      blockedBySecrets: false,
      secretFindings: [],
      blockedByUnicode: false,
      unicodeFindings: [],
      blockedByLockDrift: Boolean(lockfileError),
      lockDrift: [],
      legacyOrphans: [],
    };
  }

  for (const [what, message] of [['dotai audit', auditError], ['dotai sync', syncError]] as const) {
    if (!message) continue;
    audit.findings.unshift({
      code: 'inspect-error',
      severity: 'error',
      file: DOTAI_DIR_NAME,
      message: `${what} could not run: ${redactSecretsInText(message)}`,
    });
    audit.summary.errors += 1;
    // Same weight as any other error in the audit score.
    audit.score = Math.max(0, audit.score - 25);
  }

  const rules: DashboardRuleSummary[] = bundle.rules.map((rule) => {
    const normalized = rule.content.replace(/\r\n/g, '\n');
    return {
      slug: rule.slug,
      description: rule.description,
      globs: rule.globs,
      alwaysApply: rule.alwaysApply,
      lines: countLines(normalized),
      tokens: Math.ceil(Buffer.byteLength(normalized, 'utf8') / 4),
      preview: normalized.slice(0, 240),
      content: normalized,
    };
  });

  const skills: DashboardSkillSummary[] = bundle.skills.map((skill) => {
    const totalLines = skill.files.reduce(
      (sum, f) => sum + countLines(f.content),
      0,
    );
    const totalBytes = skill.files.reduce(
      (sum, f) => sum + Buffer.byteLength(f.content, 'utf8'),
      0,
    );
    return {
      slug: skill.slug,
      files: skill.files.length,
      lines: totalLines,
      tokens: Math.ceil(totalBytes / 4),
    };
  });

  return {
    scope,
    rootDir: resolvedRoot,
    dotaiDir,
    initialized: true,
    tools,
    configTargets: bundle.config.targets,
    rules,
    skills,
    mcp: redactMcpConfig(bundle.mcp),
    ignorePatterns: bundle.ignorePatterns,
    lockfile: {
      exists: existingLock !== null,
      updatedAt: existingLock?.updatedAt ?? null,
      trackedServers: existingLock ? Object.keys(existingLock.mcpServers).length : 0,
      trackedSkills: existingLock ? Object.keys(existingLock.skills).length : 0,
      drift: lockDrift,
    },
    audit,
    sync: {
      files: syncResult.files.map((item) => ({
        relativePath: item.file.relativePath,
        target: item.file.target,
        ...(item.file.sharedTargets ? { sharedTargets: item.file.sharedTargets } : {}),
        kind: item.file.kind,
        status: item.status,
      })),
      outOfSync: syncResult.outOfSync,
      hasConflicts: syncResult.hasConflicts,
      blockedBySecrets: syncResult.blockedBySecrets,
      secretFindings: syncResult.secretFindings,
      blockedByUnicode: syncResult.blockedByUnicode,
      unicodeFindings: syncResult.unicodeFindings,
      blockedByLockDrift: syncResult.blockedByLockDrift,
      lockDrift: syncResult.lockDrift,
    },
  };
}

export async function runMigration(
  options: MigrationOptions,
): Promise<MigrationResult> {
  const scope: SyncScope = options.scope ?? 'project';
  const rootDir = path.resolve(options.rootDir);
  const targets = Array.from(new Set(options.to));

  if (options.dryRun) {
    const dotaiExists = await pathExists(path.join(rootDir, DOTAI_DIR_NAME));
    const syncPreview: SyncResult = dotaiExists
      ? await runSync({
          rootDir,
          scope,
          targets,
          dryRun: true,
          onConflict: options.onConflict ?? 'skip',
          allowSecrets: options.allowSecrets,
          allowUnsafe: options.allowUnsafe,
        })
      : {
          files: [],
          outOfSync: false,
          hasConflicts: false,
          blockedBySecrets: false,
          secretFindings: [],
          blockedByUnicode: false,
          unicodeFindings: [],
          blockedByLockDrift: false,
          lockDrift: [],
          legacyOrphans: [],
        };

    return {
      dryRun: true,
      from: options.from,
      to: targets,
      imported: {
        importedRules: [],
        importedSkills: [],
        importedServers: [],
        importedIgnorePatterns: 0,
        skillConflicts: [],
        createdConfig: false,
      },
      sync: syncPreview,
    };
  }

  const dotaiExistsBefore = await pathExists(path.join(rootDir, DOTAI_DIR_NAME));
  if (dotaiExistsBefore) {
    const preCheck = await runSync({
      rootDir,
      scope,
      targets,
      dryRun: true,
      onConflict: options.onConflict ?? 'skip',
      allowSecrets: options.allowSecrets,
      allowUnsafe: options.allowUnsafe,
      updateLock: options.updateLock,
    });
    if (
      preCheck.blockedBySecrets ||
      preCheck.blockedByUnicode ||
      preCheck.blockedByLockDrift
    ) {
      return {
        dryRun: false,
        from: options.from,
        to: targets,
        imported: {
          importedRules: [],
          importedSkills: [],
          importedServers: [],
          importedIgnorePatterns: 0,
          skillConflicts: [],
          createdConfig: false,
        },
        sync: preCheck,
      };
    }
  }

  const imported = await runImport({
    rootDir,
    scope,
    sources: [options.from],
  });

  const sync = await runSync({
    rootDir,
    scope,
    targets,
    onConflict: options.onConflict ?? 'skip',
    allowSecrets: options.allowSecrets,
    allowUnsafe: options.allowUnsafe,
    updateLock: options.updateLock,
  });

  return {
    dryRun: false,
    from: options.from,
    to: targets,
    imported,
    sync,
  };
}
