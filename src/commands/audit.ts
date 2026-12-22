import fs from 'node:fs/promises';
import path from 'node:path';
import { generateFilesForTargets } from '../adapters/index.js';
import { checkMarkdownDrift, loadPackageScripts } from '../core/drift.js';
import { parseRuleMarkdown, stripBom } from '../core/frontmatter.js';
import { DOTAI_DIR_NAME, isTextLikePath, loadSourceBundle } from '../core/loader.js';
import {
  LOCKFILE_NAME,
  readLockfile,
  unapprovedMcpServers,
  verifyLockfile,
} from '../core/lockfile.js';
import {
  probeMcpServers,
  type McpTokenTaxReport,
} from '../core/mcp-probe.js';
import { scanMcpSecrets } from '../core/secrets.js';
import { scanMcpSupplyChain } from '../core/supply-chain.js';
import { revealJsonEscapes, scanHiddenUnicode, stripHiddenUnicode } from '../core/unicode.js';
import type { SyncScope, TargetName } from '../types.js';
import { guardWrite } from '../core/safe-path.js';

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
  | 'mcp-tool-count'
  | 'inactive-target-filter'
  | 'skill-name-mismatch'
  | 'skill-text-not-utf8'
  | 'mcp-probe-blocked'
  | 'inspect-error';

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
  '.config/opencode/AGENTS.md',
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

export function parseSkillFrontmatter(raw: string): {
  valid: boolean;
  hasFrontmatter: boolean;
  hasName: boolean;
  hasDescription: boolean;
  /** Single-line `name:` value without quotes or trailing comment */
  name?: string;
  body: string;
} {
  const normalized = stripBom(raw).replace(/\r\n/g, '\n');
  const openMatch = /^---[ \t]*\n/.exec(normalized);
  if (!openMatch) {
    return {
      valid: false,
      hasFrontmatter: false,
      hasName: false,
      hasDescription: false,
      body: normalized,
    };
  }

  const openEnd = openMatch[0].length;
  const closingMatch = /(?:^|\n)---[ \t]*(?=\n|$)/.exec(normalized.slice(openEnd));
  if (!closingMatch || closingMatch.index === undefined) {
    return {
      valid: false,
      hasFrontmatter: false,
      hasName: false,
      hasDescription: false,
      body: normalized,
    };
  }

  const closingStart =
    openEnd + closingMatch.index + (closingMatch[0].startsWith('\n') ? 1 : 0);
  const closeLen = closingMatch[0].replace(/^\n/, '').length;
  const fmBlock = normalized.slice(openEnd, closingStart).replace(/\n$/, '');
  const body = normalized.slice(closingStart + closeLen).replace(/^\n+/, '');

  const hasNonEmptyScalar = (keyName: string): boolean => {
    const match = new RegExp(
      `^${keyName}\\s*:([ \\t]*[^\\n]*|[ \\t]*\\n[ \\t]+\\S[^\\n]*)`,
      'm',
    ).exec(fmBlock);
    if (!match || match[1] === undefined) return false;
    const val = match[1].trim();
    if (!val || val.startsWith('#')) return false;
    if (/^(?:""|'')\s*(?:#.*)?$/.test(val)) return false;
    return true;
  };

  const hasName = hasNonEmptyScalar('name');
  const hasDescription = hasNonEmptyScalar('description');
  const name = readSingleLineName(fmBlock);

  return {
    valid: hasName && hasDescription,
    hasFrontmatter: true,
    hasName,
    hasDescription,
    ...(name ? { name } : {}),
    body,
  };
}

function readSingleLineName(fmBlock: string): string | undefined {
  const match = /^name[ \t]*:[ \t]*(\S[^\n]*)$/m.exec(fmBlock);
  if (!match || match[1] === undefined) return undefined;
  let value = match[1].trim();
  const quoted = /^(["'])(.*)\1(?:\s+#.*)?$/.exec(value);
  if (quoted) return quoted[2]!.trim() || undefined;
  value = value.replace(/\s+#.*$/, '').trim();
  if (!value || value.startsWith('#') || value === '|' || value === '>') return undefined;
  return value;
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
  const bundle = await loadSourceBundle(options.rootDir, scope);

  if (options.fix) {
    const fixesApplied: string[] = [];
    const rulesDir = normalizePosixDir(bundle.config.rulesDir);
    const skillsDir = normalizePosixDir(bundle.config.skillsDir);
    const ignoreRel = normalizePosixDir(bundle.config.ignoreFile);

    for (const rule of bundle.rules) {
      const raw = await fs.readFile(rule.filePath, 'utf8');
      const { cleaned, removedCount } = stripHiddenUnicode(raw);
      if (removedCount > 0) {
        await guardWrite(bundle.rootDir, rule.filePath, scope);
        await fs.writeFile(rule.filePath, cleaned, 'utf8');
        fixesApplied.push(
          `${DOTAI_DIR_NAME}/${rulesDir}/${path.basename(rule.filePath)} (stripped ${removedCount} hidden char(s))`,
        );
      }
    }

    for (const skill of bundle.skills) {
      for (const skillFile of skill.files) {
        if (skillFile.binaryContent) continue;
        const absSkill = path.join(skill.dirPath, ...skillFile.relativePath.split('/'));
        const raw = await fs.readFile(absSkill, 'utf8');
        const { cleaned, removedCount } = stripHiddenUnicode(raw);
        if (removedCount > 0) {
          await guardWrite(bundle.rootDir, absSkill, scope);
          await fs.writeFile(absSkill, cleaned, 'utf8');
          fixesApplied.push(
            `${DOTAI_DIR_NAME}/${skillsDir}/${skill.slug}/${skillFile.relativePath} (stripped ${removedCount} hidden char(s))`,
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
          await guardWrite(bundle.rootDir, ignoreAbs, scope);
          await fs.writeFile(ignoreAbs, nextContent, 'utf8');
          fixesApplied.push(
            `${DOTAI_DIR_NAME}/${ignoreRel} (added ${additions.join(', ')})`,
          );
        }
      }
    }

    for (const relTarget of [
      normalizePosixDir(bundle.config.mcpFile),
      normalizePosixDir(bundle.config.ignoreFile),
    ]) {
      const absTarget = path.join(bundle.dotaiDir, ...relTarget.split('/'));
      try {
        const onDisk = await fs.readFile(absTarget, 'utf8');
        const raw = absTarget.endsWith('.json') ? revealJsonEscapes(onDisk) : onDisk;
        const { cleaned, removedCount } = stripHiddenUnicode(raw);
        if (removedCount > 0) {
          await guardWrite(bundle.rootDir, absTarget, scope);
          await fs.writeFile(absTarget, cleaned, 'utf8');
          fixesApplied.push(
            `${DOTAI_DIR_NAME}/${relTarget} (stripped ${removedCount} hidden char(s))`,
          );
        }
      } catch {
        // file does not exist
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

    const targetsForBudget = [file.target, ...(file.sharedTargets ?? [])];
    for (const budgetTarget of targetsForBudget) {
      const entry = budgetMap.get(budgetTarget);
      if (entry) {
        entry.files += 1;
        entry.lines += lines;
        entry.bytes += bytes;
      }
    }

    if (
      [file.target, ...(file.sharedTargets ?? [])].includes('codex') &&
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

  const mcpAbsPath = path.join(bundle.dotaiDir, bundle.config.mcpFile);
  if (await fileExists(mcpAbsPath)) {
    const rawMcp = revealJsonEscapes(stripBom(await fs.readFile(mcpAbsPath, 'utf8')));
    for (const hit of scanHiddenUnicode(rawMcp)) {
      findings.push({
        code: 'hidden-unicode',
        severity: 'error',
        file: mcpRelFile,
        message: `Detected ${hit.count} hidden ${hit.category} character(s) (${hit.codePoint}) starting at line ${hit.line}. Run \`dotai audit --fix\` to strip invisible prompt-injection characters.`,
      });
    }
  }

  const ignoreAbsPath = path.join(bundle.dotaiDir, bundle.config.ignoreFile);
  if (await fileExists(ignoreAbsPath)) {
    const rawIgnore = stripBom(await fs.readFile(ignoreAbsPath, 'utf8'));
    for (const hit of scanHiddenUnicode(rawIgnore)) {
      findings.push({
        code: 'hidden-unicode',
        severity: 'error',
        file: ignoreRelFile,
        message: `Detected ${hit.count} hidden ${hit.category} character(s) (${hit.codePoint}) starting at line ${hit.line}. Run \`dotai audit --fix\` to strip invisible prompt-injection characters.`,
      });
    }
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
  let unapprovedMcp: string[] = [];
  if (lockfile !== null) {
    const lockRelFile = `${DOTAI_DIR_NAME}/${LOCKFILE_NAME}`;
    const drift = verifyLockfile(bundle, lockfile);
    unapprovedMcp = unapprovedMcpServers(drift);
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
  if (options.mcpTokens && unapprovedMcp.length > 0) {
    findings.push({
      code: 'mcp-probe-blocked',
      severity: 'error',
      file: mcpRelFile,
      message: `MCP probe skipped: ${unapprovedMcp.map((s) => `"${s}"`).join(', ')} changed since ${DOTAI_DIR_NAME}/${LOCKFILE_NAME} was approved. dotai will not start servers you have not approved; review them and run \`dotai lock\`.`,
    });
  } else if (options.mcpTokens) {
    mcpProbe = await probeMcpServers(bundle.mcp, {
      timeoutMs: options.probeTimeoutMs,
      cwd: bundle.rootDir,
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
      if (skillFile.binaryContent && !skillFile.content) continue;
      const displayPath = `${DOTAI_DIR_NAME}/${skillsDir}/${skill.slug}/${skillFile.relativePath}`;
      if (skillFile.binaryContent && isTextLikePath(skillFile.relativePath)) {
        findings.push({
          code: 'skill-text-not-utf8',
          severity: 'warn',
          file: displayPath,
          message: `${displayPath} should be text but contains NUL or invalid UTF-8 bytes. It is still checked for hidden Unicode; re-save it as UTF-8.`,
        });
      }

      const unicodeHits = scanHiddenUnicode(skillFile.content);
      for (const hit of unicodeHits) {
        findings.push({
          code: 'hidden-unicode',
          severity: 'error',
          file: displayPath,
          message: `Detected ${hit.count} hidden ${hit.category} character(s) (${hit.codePoint}) starting at line ${hit.line}. Run \`dotai audit --fix\` to strip invisible prompt-injection characters.`,
        });
      }

      if (!/^SKILL\.md$/i.test(skillFile.relativePath)) {
        continue;
      }

      const lines = countLines(skillFile.content);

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

      if (fm.name && fm.name !== skill.slug) {
        findings.push({
          code: 'skill-name-mismatch',
          severity: 'warn',
          file: displayPath,
          message: `Skill name "${fm.name}" does not match its folder "${skill.slug}". Agent Skills tools such as Cursor require them to match; rename the folder or set \`name: ${skill.slug}\`.`,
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

  const activeTargets = new Set(bundle.config.targets);
  const filtered: Array<{ file: string; targets?: TargetName[]; exclude?: TargetName[] }> = [
    ...bundle.rules.map((rule) => ({
      file: `${DOTAI_DIR_NAME}/${rulesDir}/${path.basename(rule.filePath)}`,
      targets: rule.targets,
      exclude: rule.exclude,
    })),
    ...bundle.skills.map((skill) => ({
      file: `${DOTAI_DIR_NAME}/${skillsDir}/${path.basename(skill.dirPath)}/SKILL.md`,
      targets: skill.targets,
      exclude: skill.exclude,
    })),
  ];
  for (const { file, targets, exclude } of filtered) {
    const names = [...(targets ?? []), ...(exclude ?? [])];
    const inactive = names.filter((name) => !activeTargets.has(name));
    if (inactive.length === 0) continue;
    const generatesNowhere = targets !== undefined && inactive.length === targets.length;
    findings.push({
      code: 'inactive-target-filter',
      severity: 'info',
      file,
      message: generatesNowhere
        ? `"targets" only names target(s) not enabled in config.json (${inactive.join(', ')}), so this file is not generated for any enabled target.`
        : `targets/exclude names target(s) not enabled in config.json: ${inactive.join(', ')}. That part of the filter has no effect.`,
    });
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
