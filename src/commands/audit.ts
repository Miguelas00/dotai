import fs from 'node:fs/promises';
import path from 'node:path';
import { generateFilesForTargets } from '../adapters/index.js';
import { checkMarkdownDrift, loadPackageScripts } from '../core/drift.js';
import { parseRuleMarkdown, stripBom } from '../core/frontmatter.js';
import { DOTAI_DIR_NAME, loadSourceBundle } from '../core/loader.js';
import {
  LOCKFILE_NAME,
  readLockfile,
  verifyLockfile,
} from '../core/lockfile.js';
import {
  probeMcpServers,
  type McpTokenTaxReport,
} from '../core/mcp-probe.js';
import { scanMcpSecrets } from '../core/secrets.js';
import { scanMcpSupplyChain } from '../core/supply-chain.js';
import { scanHiddenUnicode, stripHiddenUnicode } from '../core/unicode.js';
import type { SyncScope, TargetName } from '../types.js';

export type AuditSeverity = 'error' | 'warn' | 'info';

export type AuditFindingCode =
  | 'target-line-limit'
  | 'codex-byte-limit'
  | 'skill-line-limit'
  | 'empty-rule'
  | 'unclosed-frontmatter'
  | 'skill-missing-frontmatter'
  | 'always-apply-tax'
  | 'over-emphasis'
  | 'mcp-hardcoded-secret'
  | 'broken-path'
  | 'broken-script'
  | 'hidden-unicode'
  | 'mcp-unpinned-package'
  | 'mcp-dangerous-shell'
  | 'ignore-missing-env'
  | 'lockfile-drift'
  | 'mcp-token-tax'
  | 'mcp-tool-count';

export interface AuditFinding {
  code: AuditFindingCode;
  severity: AuditSeverity;
  file: string;
  target?: TargetName;
  message: string;
}

export interface TargetBudget {
  target: TargetName;
  files: number;
  lines: number;
  bytes: number;
  estimatedTokens: number;
}

export interface AuditOptions {
  rootDir: string;
  targets?: TargetName[];
  scope?: SyncScope;
  fix?: boolean;
  mcpTokens?: boolean;
  probeTimeoutMs?: number;
}

export interface AuditResult {
  score: number;
  budgets: TargetBudget[];
  findings: AuditFinding[];
  fixesApplied: string[];
  mcpProbe?: McpTokenTaxReport;
  summary: {
    errors: number;
    warnings: number;
    infos: number;
  };
}

const CODEX_MAX_BYTES = 32768;
const TARGET_LINE_LIMIT = 200;
const SKILL_LINE_LIMIT = 500;

const COMBINED_RULE_FILES = new Set<string>([
  'CLAUDE.md',
  '.claude/CLAUDE.md',
  'GEMINI.md',
  '.gemini/GEMINI.md',
  'AGENTS.md',
  '.codex/AGENTS.md',
  '.github/copilot-instructions.md',
  '.rules',
]);

const OVER_EMPHASIS_REGEX =
  /\b(?:CRITICAL\s*:|IMPORTANT\s*:|YOU MUST\b|MUST ALWAYS\b|NEVER EVER\b)/g;

function normalizePosixDir(dir: string): string {
  return dir.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
}

function countLines(content: string): number {
  const normalized = content.replace(/\r\n/g, '\n');
  const trimmed = normalized.trimEnd();
  if (trimmed.length === 0) return 0;
  return trimmed.split('\n').length;
}

function parseSkillFrontmatter(raw: string): {
  valid: boolean;
  hasFrontmatter: boolean;
  hasName: boolean;
  hasDescription: boolean;
  body: string;
} {
  const normalized = stripBom(raw).replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n')) {
    return {
      valid: false,
      hasFrontmatter: false,
      hasName: false,
      hasDescription: false,
      body: normalized,
    };
  }

  const closingMatch = /\n---(?:\n|$)/.exec(normalized.slice(3));
  if (!closingMatch || closingMatch.index === undefined) {
    return {
      valid: false,
      hasFrontmatter: false,
      hasName: false,
      hasDescription: false,
      body: normalized,
    };
  }

  const endIndex = 3 + closingMatch.index;
  const fmBlock = normalized.slice(4, endIndex);
  const body = normalized.slice(endIndex + 4).replace(/^\n+/, '');

  const hasName = /^name\s*:(?:[ \t]*\S|[ \t]*\n[ \t]+\S)/m.test(fmBlock);
  const hasDescription = /^description\s*:(?:[ \t]*\S|[ \t]*\n[ \t]+\S)/m.test(
    fmBlock,
  );

  return {
    valid: hasName && hasDescription,
    hasFrontmatter: true,
    hasName,
    hasDescription,
    body,
  };
}

function stripMarkdownCode(markdown: string): string {
  const normalized = markdown.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  const outsideFence: string[] = [];

  let activeFenceChar: '`' | '~' | null = null;
  let activeFenceLen = 0;

  for (const line of lines) {
    if (activeFenceChar === null) {
      const openMatch = /^[ \t]*(`{3,}|~{3,})/.exec(line);
      if (openMatch && openMatch[1]) {
        const fence = openMatch[1];
        const fenceChar = fence[0] as '`' | '~';
        const rest = line.slice(openMatch[0].length);
        // CommonMark: backtick fence info strings cannot contain backticks
        if (fenceChar === '~' || !rest.includes('`')) {
          activeFenceChar = fenceChar;
          activeFenceLen = fence.length;
          continue;
        }
      }
      outsideFence.push(line);
    } else {
      const trimmed = line.trim();
      if (
        trimmed.length >= activeFenceLen &&
        [...trimmed].every((ch) => ch === activeFenceChar)
      ) {
        activeFenceChar = null;
        activeFenceLen = 0;
      }
    }
  }

  const withoutFences = outsideFence.join('\n');
  // Remove inline code spans (`...`, ``...``, etc.) within a paragraph
  return withoutFences.replace(/(`+)(?:(?!\n\n)[\s\S])*?\1/g, ' ');
}

function findOverEmphasisPhrases(markdown: string): string[] {
  const plain = stripMarkdownCode(markdown);
  const matches = plain.match(OVER_EMPHASIS_REGEX);
  if (!matches) return [];

  const seen = new Set<string>();
  const unique: string[] = [];
  for (const match of matches) {
    const cleaned = match.replace(/\s+/g, ' ').trim();
    if (!seen.has(cleaned)) {
      seen.add(cleaned);
      unique.push(cleaned);
    }
  }
  return unique;
}

function coversEnvPattern(patterns: string[]): boolean {
  return patterns.some((p) => /^(?:\.env(?:\.\*)?|\*\.env)$/i.test(p.trim()));
}

async function fileExists(targetPath: string): Promise<boolean> {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

export async function runAudit(options: AuditOptions): Promise<AuditResult> {
  const scope: SyncScope = options.scope ?? 'project';
  const bundle = await loadSourceBundle(options.rootDir);

  if (options.fix) {
    const fixesApplied: string[] = [];
    const rulesDir = normalizePosixDir(bundle.config.rulesDir);
    const skillsDir = normalizePosixDir(bundle.config.skillsDir);
    const ignoreRel = normalizePosixDir(bundle.config.ignoreFile);

    for (const rule of bundle.rules) {
      const raw = await fs.readFile(rule.filePath, 'utf8');
      const { cleaned, removedCount } = stripHiddenUnicode(raw);
      if (removedCount > 0) {
        await fs.writeFile(rule.filePath, cleaned, 'utf8');
        fixesApplied.push(
          `${DOTAI_DIR_NAME}/${rulesDir}/${path.basename(rule.filePath)} (stripped ${removedCount} hidden char(s))`,
        );
      }
    }

    for (const skill of bundle.skills) {
      for (const skillFile of skill.files) {
        if (!/^SKILL\.md$/i.test(skillFile.relativePath)) continue;
        const absSkill = path.join(skill.dirPath, skillFile.relativePath);
        const raw = await fs.readFile(absSkill, 'utf8');
        const { cleaned, removedCount } = stripHiddenUnicode(raw);
        if (removedCount > 0) {
          await fs.writeFile(absSkill, cleaned, 'utf8');
          fixesApplied.push(
            `${DOTAI_DIR_NAME}/${skillsDir}/${skill.slug}/SKILL.md (stripped ${removedCount} hidden char(s))`,
          );
        }
      }
    }

    if (scope === 'project') {
      const hasEnv = await fileExists(path.join(bundle.rootDir, '.env'));
      if (
        (hasEnv || bundle.ignorePatterns.length > 0) &&
        !coversEnvPattern(bundle.ignorePatterns)
      ) {
        const ignoreAbs = path.join(bundle.dotaiDir, bundle.config.ignoreFile);
        const existingRaw = (await fileExists(ignoreAbs))
          ? await fs.readFile(ignoreAbs, 'utf8')
          : '';
        const normalized = existingRaw.replace(/\r\n/g, '\n').trimEnd();
        const additions = ['.env', '.env.*'].filter(
          (pat) => !bundle.ignorePatterns.includes(pat),
        );
        if (additions.length > 0) {
          const nextContent = normalized
            ? `${normalized}\n${additions.join('\n')}\n`
            : `${additions.join('\n')}\n`;
          await fs.writeFile(ignoreAbs, nextContent, 'utf8');
          fixesApplied.push(
            `${DOTAI_DIR_NAME}/${ignoreRel} (added ${additions.join(', ')})`,
          );
        }
      }
    }

    const postFix = await runAudit({ ...options, fix: false });
    return {
      ...postFix,
      fixesApplied,
    };
  }
  const selectedTargets: TargetName[] = Array.from(
    new Set(
      options.targets && options.targets.length > 0
        ? options.targets
        : bundle.config.targets,
    ),
  );
  const generated = generateFilesForTargets(bundle, selectedTargets, scope);

  const budgetMap = new Map<
    TargetName,
    { files: number; lines: number; bytes: number }
  >();
  for (const target of selectedTargets) {
    budgetMap.set(target, { files: 0, lines: 0, bytes: 0 });
  }

  const findings: AuditFinding[] = [];

  for (const file of generated) {
    const normalizedContent = file.content.replace(/\r\n/g, '\n');
    const lines = countLines(normalizedContent);
    const bytes = Buffer.byteLength(normalizedContent, 'utf8');

    const entry = budgetMap.get(file.target);
    if (entry) {
      entry.files += 1;
      entry.lines += lines;
      entry.bytes += bytes;
    }

    if (
      file.target === 'codex' &&
      (file.relativePath === 'AGENTS.md' ||
        file.relativePath === '.codex/AGENTS.md') &&
      bytes > CODEX_MAX_BYTES
    ) {
      findings.push({
        code: 'codex-byte-limit',
        severity: 'error',
        file: file.relativePath,
        target: file.target,
        message: `${file.relativePath} is ${bytes} bytes, exceeding Codex's 32 KiB (${CODEX_MAX_BYTES}-byte) project_doc_max_bytes default limit.`,
      });
    }

    if (COMBINED_RULE_FILES.has(file.relativePath) && lines > TARGET_LINE_LIMIT) {
      findings.push({
        code: 'target-line-limit',
        severity: 'warn',
        file: file.relativePath,
        target: file.target,
        message: `${file.relativePath} has ${lines} lines (exceeds recommended ${TARGET_LINE_LIMIT}-line limit for combined instruction files).`,
      });
    }
  }

  const budgets: TargetBudget[] = selectedTargets.map((target) => {
    const stats = budgetMap.get(target) ?? { files: 0, lines: 0, bytes: 0 };
    return {
      target,
      files: stats.files,
      lines: stats.lines,
      bytes: stats.bytes,
      estimatedTokens: Math.ceil(stats.bytes / 4),
    };
  });

  const rulesDir = normalizePosixDir(bundle.config.rulesDir);
  const skillsDir = normalizePosixDir(bundle.config.skillsDir);
  const mcpRelFile = `${DOTAI_DIR_NAME}/${normalizePosixDir(bundle.config.mcpFile)}`;
  const ignoreRelFile = `${DOTAI_DIR_NAME}/${normalizePosixDir(bundle.config.ignoreFile)}`;

  for (const secretHit of scanMcpSecrets(bundle.mcp, { includeDisabled: true })) {
    const isDisabledServer = Boolean(bundle.mcp.servers[secretHit.server]?.disabled);
    const disabledSuffix = isDisabledServer
      ? ` (disabled server — still stored in ${mcpRelFile})`
      : '';
    findings.push({
      code: 'mcp-hardcoded-secret',
      severity: 'error',
      file: mcpRelFile,
      message: `Server "${secretHit.server}" (${secretHit.location}) contains a hardcoded secret (${secretHit.rule}: ${secretHit.preview})${disabledSuffix}. Replace it with an environment variable reference like \${ENV_VAR}.`,
    });
  }

  for (const scHit of scanMcpSupplyChain(bundle.mcp, { includeDisabled: false })) {
    findings.push({
      code: scHit.code,
      severity: scHit.severity,
      file: mcpRelFile,
      message: scHit.message,
    });
  }

  const lockfile = await readLockfile(bundle.dotaiDir);
  if (lockfile !== null) {
    const lockRelFile = `${DOTAI_DIR_NAME}/${LOCKFILE_NAME}`;
    const drift = verifyLockfile(bundle, lockfile);
    for (const item of drift) {
      const label = item.kind === 'mcp' ? 'MCP server' : 'Skill file';
      findings.push({
        code: 'lockfile-drift',
        severity: item.change === 'removed' ? 'warn' : 'error',
        file: lockRelFile,
        message: `${label} "${item.id}" was ${item.change} since ${lockRelFile} was last approved. Review changes and run \`dotai lock\` to approve.`,
      });
    }
  }

  let mcpProbe: McpTokenTaxReport | undefined;
  if (options.mcpTokens) {
    mcpProbe = await probeMcpServers(bundle.mcp, {
      timeoutMs: options.probeTimeoutMs,
    });
    for (const w of mcpProbe.warnings) {
      findings.push({
        code: w.code,
        severity: 'warn',
        file: mcpRelFile,
        message: w.message,
      });
    }
  }

  if (scope === 'project') {
    const hasEnv = await fileExists(path.join(bundle.rootDir, '.env'));
    if (
      (hasEnv || bundle.ignorePatterns.length > 0) &&
      !coversEnvPattern(bundle.ignorePatterns)
    ) {
      findings.push({
        code: 'ignore-missing-env',
        severity: 'warn',
        file: ignoreRelFile,
        message: `${ignoreRelFile} does not exclude ".env" / ".env.*" across Cursor/Cline/Windsurf. Run \`dotai audit --fix\` to add it (note: ignore files filter AI context and do not replace OS sandboxing).`,
      });
    }
  }

  const packageScripts =
    scope === 'project' ? await loadPackageScripts(bundle.rootDir) : null;

  for (const rule of bundle.rules) {
    const ruleFile = `${DOTAI_DIR_NAME}/${rulesDir}/${path.basename(rule.filePath)}`;
    const rawRule = stripBom(await fs.readFile(rule.filePath, 'utf8'));
    const parsedMeta = parseRuleMarkdown(rawRule, rule.slug);
    if (parsedMeta.hasUnclosedFrontmatter) {
      findings.push({
        code: 'unclosed-frontmatter',
        severity: 'warn',
        file: ruleFile,
        message: `Rule file ${ruleFile} starts with "---" but has no closing "---" frontmatter delimiter.`,
      });
    }
    const unicodeHits = scanHiddenUnicode(rawRule);
    for (const hit of unicodeHits) {
      findings.push({
        code: 'hidden-unicode',
        severity: 'error',
        file: ruleFile,
        message: `Detected ${hit.count} hidden ${hit.category} character(s) (${hit.codePoint}) starting at line ${hit.line}. Run \`dotai audit --fix\` to strip invisible prompt-injection characters.`,
      });
    }

    if (rule.content.trim().length === 0) {
      findings.push({
        code: 'empty-rule',
        severity: 'warn',
        file: ruleFile,
        message: `Rule file ${ruleFile} has an empty body.`,
      });
      continue;
    }

    const emphaticPhrases = findOverEmphasisPhrases(rule.content);
    if (emphaticPhrases.length > 0) {
      findings.push({
        code: 'over-emphasis',
        severity: 'info',
        file: ruleFile,
        message: `Contains emphatic phrasing (${emphaticPhrases.map((p) => `"${p}"`).join(', ')}). Consider concise, direct wording.`,
      });
    }

    if (scope === 'project') {
      const driftIssues = await checkMarkdownDrift(
        bundle.rootDir,
        rule.content,
        packageScripts,
      );
      for (const drift of driftIssues) {
        findings.push({
          code: drift.kind,
          severity: 'warn',
          file: ruleFile,
          message: drift.message,
        });
      }
    }
  }

  if (
    bundle.rules.length >= 3 &&
    bundle.rules.every((rule) => rule.alwaysApply && rule.globs.length === 0)
  ) {
    findings.push({
      code: 'always-apply-tax',
      severity: 'warn',
      file: `${DOTAI_DIR_NAME}/${rulesDir}/`,
      message: `All ${bundle.rules.length} rules set alwaysApply: true without globs, injecting every rule into every prompt. Scope file-specific rules with globs or set alwaysApply: false.`,
    });
  }

  for (const skill of bundle.skills) {
    for (const skillFile of skill.files) {
      if (!/^SKILL\.md$/i.test(skillFile.relativePath)) {
        continue;
      }

      const displayPath = `${DOTAI_DIR_NAME}/${skillsDir}/${skill.slug}/SKILL.md`;
      const lines = countLines(skillFile.content);

      const unicodeHits = scanHiddenUnicode(skillFile.content);
      for (const hit of unicodeHits) {
        findings.push({
          code: 'hidden-unicode',
          severity: 'error',
          file: displayPath,
          message: `Detected ${hit.count} hidden ${hit.category} character(s) (${hit.codePoint}) starting at line ${hit.line}. Run \`dotai audit --fix\` to strip invisible prompt-injection characters.`,
        });
      }

      if (lines > SKILL_LINE_LIMIT) {
        findings.push({
          code: 'skill-line-limit',
          severity: 'warn',
          file: displayPath,
          message: `${displayPath} has ${lines} lines (exceeds recommended ${SKILL_LINE_LIMIT}-line limit for SKILL.md files).`,
        });
      }

      const fm = parseSkillFrontmatter(skillFile.content);
      if (!fm.valid) {
        const reason = !fm.hasFrontmatter
          ? 'missing YAML frontmatter (--- ... ---)'
          : !fm.hasName && !fm.hasDescription
            ? 'frontmatter is missing required "name:" and "description:" keys'
            : !fm.hasName
              ? 'frontmatter is missing required "name:" key'
              : 'frontmatter is missing required "description:" key';
        findings.push({
          code: 'skill-missing-frontmatter',
          severity: 'warn',
          file: displayPath,
          message: `${displayPath} is ${reason}.`,
        });
      }

      const emphaticPhrases = findOverEmphasisPhrases(fm.body);
      if (emphaticPhrases.length > 0) {
        findings.push({
          code: 'over-emphasis',
          severity: 'info',
          file: displayPath,
          message: `Contains emphatic phrasing (${emphaticPhrases.map((p) => `"${p}"`).join(', ')}). Consider concise, direct wording.`,
        });
      }

      if (scope === 'project') {
        const driftIssues = await checkMarkdownDrift(
          bundle.rootDir,
          fm.body,
          packageScripts,
        );
        for (const drift of driftIssues) {
          findings.push({
            code: drift.kind,
            severity: 'warn',
            file: displayPath,
            message: drift.message,
          });
        }
      }
    }
  }

  const summary = {
    errors: findings.filter((f) => f.severity === 'error').length,
    warnings: findings.filter((f) => f.severity === 'warn').length,
    infos: findings.filter((f) => f.severity === 'info').length,
  };

  const score = Math.max(
    0,
    100 - summary.errors * 25 - summary.warnings * 10 - summary.infos * 2,
  );

  return {
    score,
    budgets,
    findings,
    fixesApplied: [],
    ...(mcpProbe ? { mcpProbe } : {}),
    summary,
  };
}
