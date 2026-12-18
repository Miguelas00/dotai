import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { generateFilesForTargets } from '../src/adapters/index.js';
import {
  runAudit,
  type AuditFinding,
  type AuditOptions,
  type AuditResult,
  type AuditSeverity,
  type TargetBudget,
} from '../src/commands/audit.js';
import { runInit } from '../src/commands/init.js';
import { loadSourceBundle } from '../src/core/loader.js';
import { runAudit as runAuditFromIndex } from '../src/index.js';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dotai-audit-test-'));
  tempDirs.push(dir);
  return dir;
}

async function writeRule(
  rootDir: string,
  fileName: string,
  content: string,
): Promise<void> {
  const filePath = path.join(rootDir, '.dotai', 'rules', fileName);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, content, 'utf8');
}

async function writeSkill(
  rootDir: string,
  slug: string,
  content: string,
): Promise<void> {
  const filePath = path.join(rootDir, '.dotai', 'skills', slug, 'SKILL.md');
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, content, 'utf8');
}

function countLines(content: string): number {
  const trimmed = content.trimEnd();
  return trimmed.length === 0 ? 0 : trimmed.split('\n').length;
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('dotai audit', () => {
  it('passes cleanly on a well-structured project and reports accurate target budgets', async () => {
    const dir = await makeTempDir();
    await runInit({ rootDir: dir });

    await writeSkill(
      dir,
      'code-review',
      `---\nname: code-review\ndescription: Review pull requests for correctness and test coverage\n---\n\n# Code Review\n\n- Check error handling and edge cases.\n`,
    );

    expect(runAuditFromIndex).toBe(runAudit);

    const options: AuditOptions = { rootDir: dir, targets: ['claude', 'codex'] };
    const result: AuditResult = await runAudit(options);

    expect(result.summary).toEqual({ errors: 0, warnings: 0, infos: 0 });
    expect(result.findings).toEqual([]);
    expect(result.budgets.map((b: TargetBudget) => b.target)).toEqual([
      'claude',
      'codex',
    ]);

    const bundle = await loadSourceBundle(dir);
    const generated = generateFilesForTargets(bundle, ['claude', 'codex']);

    for (const target of ['claude', 'codex'] as const) {
      const targetFiles = generated.filter((f) => f.target === target);
      const expectedLines = targetFiles.reduce(
        (sum, f) => sum + countLines(f.content),
        0,
      );
      const expectedBytes = targetFiles.reduce(
        (sum, f) => sum + Buffer.byteLength(f.content, 'utf8'),
        0,
      );
      const expectedTokens = Math.ceil(expectedBytes / 4);

      const budget = result.budgets.find((b) => b.target === target);
      expect(budget).toEqual({
        target,
        files: targetFiles.length,
        lines: expectedLines,
        bytes: expectedBytes,
        estimatedTokens: expectedTokens,
      });
    }
  });

  it('triggers codex-byte-limit (error) when AGENTS.md exceeds 32 KiB (32768 bytes)', async () => {
    const dir = await makeTempDir();
    await runInit({ rootDir: dir });

    // 100 lines * 360 chars (~36 KiB) exceeds 32768 bytes while staying under 200 lines
    const longBody = Array.from(
      { length: 100 },
      (_, i) => `- Guideline ${String(i + 1).padStart(3, '0')}: ${'x'.repeat(340)}`,
    ).join('\n');

    await writeRule(
      dir,
      'general.md',
      `---\ndescription: "Large coding guide"\nalwaysApply: true\n---\n\n${longBody}\n`,
    );

    const result = await runAudit({ rootDir: dir, targets: ['codex'] });

    const codexBudget = result.budgets.find((b) => b.target === 'codex');
    expect(codexBudget?.bytes).toBeGreaterThan(32768);

    const finding = result.findings.find(
      (f: AuditFinding) => f.code === 'codex-byte-limit',
    );
    expect(finding).toBeDefined();
    expect(finding?.severity).toBe('error' satisfies AuditSeverity);
    expect(finding?.target).toBe('codex');
    expect(finding?.file).toBe('AGENTS.md');
    expect(result.summary.errors).toBe(1);
  });

  it('triggers target-line-limit (warn) when combined rules exceed 200 lines in CLAUDE.md, GEMINI.md, and AGENTS.md', async () => {
    const dir = await makeTempDir();
    await runInit({ rootDir: dir });

    const lines = Array.from({ length: 210 }, (_, i) => `- Rule item ${i + 1}`).join(
      '\n',
    );
    await writeRule(
      dir,
      'general.md',
      `---\ndescription: "Verbose standards"\nalwaysApply: true\n---\n\n${lines}\n`,
    );

    const result = await runAudit({
      rootDir: dir,
      targets: ['claude', 'gemini', 'codex'],
    });

    const lineFindings = result.findings.filter(
      (f) => f.code === 'target-line-limit',
    );
    expect(lineFindings).toHaveLength(3);
    expect(lineFindings.every((f) => f.severity === 'warn')).toBe(true);
    expect(lineFindings.map((f) => `${f.target}:${f.file}`)).toEqual([
      'claude:CLAUDE.md',
      'gemini:GEMINI.md',
      'codex:AGENTS.md',
    ]);
    expect(result.findings.some((f) => f.code === 'codex-byte-limit')).toBe(false);
    expect(result.summary.errors).toBe(0);
    expect(result.summary.warnings).toBe(3);
  });

  it('triggers skill-line-limit (warn) when SKILL.md exceeds 500 lines', async () => {
    const dir = await makeTempDir();
    await runInit({ rootDir: dir });

    const skillLines = Array.from(
      { length: 505 },
      (_, i) => `- Step ${i + 1}: verify behavior`,
    ).join('\n');

    await writeSkill(
      dir,
      'release-checklist',
      `---\nname: release-checklist\ndescription: Detailed release verification steps\n---\n\n${skillLines}\n`,
    );

    const result = await runAudit({ rootDir: dir, targets: ['claude'] });

    const finding = result.findings.find((f) => f.code === 'skill-line-limit');
    expect(finding).toBeDefined();
    expect(finding?.severity).toBe('warn');
    expect(finding?.file).toBe('.dotai/skills/release-checklist/SKILL.md');
    expect(
      result.findings.some((f) => f.code === 'skill-missing-frontmatter'),
    ).toBe(false);
    expect(result.summary.warnings).toBe(1);
  });

  it('triggers empty-rule (warn) and skill-missing-frontmatter (warn)', async () => {
    const dir = await makeTempDir();
    await runInit({ rootDir: dir });

    await writeRule(
      dir,
      'empty.md',
      `---\ndescription: "Placeholder rule"\nalwaysApply: false\n---\n\n   \n`,
    );

    // Missing frontmatter completely
    await writeSkill(
      dir,
      'no-frontmatter',
      `# Deploy Skill\n\nRun deployment script.\n`,
    );

    // Frontmatter missing required description key
    await writeSkill(
      dir,
      'partial-frontmatter',
      `---\nname: partial-frontmatter\n---\n\n# Partial\n\nHas name but no description.\n`,
    );

    const result = await runAudit({ rootDir: dir, targets: ['claude'] });

    const emptyRule = result.findings.find((f) => f.code === 'empty-rule');
    expect(emptyRule).toBeDefined();
    expect(emptyRule?.severity).toBe('warn');
    expect(emptyRule?.file).toBe('.dotai/rules/empty.md');

    const fmFindings = result.findings.filter(
      (f) => f.code === 'skill-missing-frontmatter',
    );
    expect(fmFindings).toHaveLength(2);
    expect(fmFindings.every((f) => f.severity === 'warn')).toBe(true);
    expect(fmFindings.map((f) => f.file).sort()).toEqual([
      '.dotai/skills/no-frontmatter/SKILL.md',
      '.dotai/skills/partial-frontmatter/SKILL.md',
    ]);
    expect(result.summary.errors).toBe(0);
    expect(result.summary.warnings).toBe(3);
  });

  it('triggers always-apply-tax (warn) when >= 3 rules all have alwaysApply: true and no globs', async () => {
    const dir = await makeTempDir();
    await runInit({ rootDir: dir });

    // general.md is created by runInit with alwaysApply: true and no globs.
    // Adding 1 more (total 2) should NOT trigger yet.
    await writeRule(
      dir,
      'testing.md',
      `---\ndescription: "Testing rules"\nalwaysApply: true\n---\n\n- Write unit tests.\n`,
    );

    const twoRulesResult = await runAudit({ rootDir: dir, targets: ['claude'] });
    expect(
      twoRulesResult.findings.some((f) => f.code === 'always-apply-tax'),
    ).toBe(false);

    // Adding a 3rd alwaysApply rule with no globs triggers always-apply-tax.
    await writeRule(
      dir,
      'security.md',
      `---\ndescription: "Security rules"\nalwaysApply: true\n---\n\n- Sanitize user inputs.\n`,
    );

    const threeAlwaysResult = await runAudit({ rootDir: dir, targets: ['claude'] });
    const taxFindings = threeAlwaysResult.findings.filter(
      (f) => f.code === 'always-apply-tax',
    );
    expect(taxFindings).toHaveLength(1);
    expect(taxFindings[0]?.severity).toBe('warn');
    expect(taxFindings[0]?.file).toBe('.dotai/rules/');

    // Scoping one rule with globs clears always-apply-tax.
    await writeRule(
      dir,
      'security.md',
      `---\ndescription: "Security rules"\nglobs: "src/**/*.ts"\nalwaysApply: true\n---\n\n- Sanitize user inputs.\n`,
    );

    const withGlobsResult = await runAudit({ rootDir: dir, targets: ['claude'] });
    expect(
      withGlobsResult.findings.some((f) => f.code === 'always-apply-tax'),
    ).toBe(false);

    // Removing globs but setting alwaysApply: false on one rule also clears always-apply-tax.
    await writeRule(
      dir,
      'security.md',
      `---\ndescription: "Security rules"\nalwaysApply: false\n---\n\n- Sanitize user inputs.\n`,
    );

    const withAlwaysApplyFalse = await runAudit({
      rootDir: dir,
      targets: ['claude'],
    });
    expect(
      withAlwaysApplyFalse.findings.some((f) => f.code === 'always-apply-tax'),
    ).toBe(false);
  });

  it('triggers over-emphasis (info) on CRITICAL: and YOU MUST in prose', async () => {
    const dir = await makeTempDir();
    await runInit({ rootDir: dir });

    await writeRule(
      dir,
      'general.md',
      `---\ndescription: "Project rules"\nalwaysApply: true\n---\n\n# Guidelines\n\nCRITICAL: Validate all external inputs.\nYOU MUST run the test suite before opening a PR.\n`,
    );

    await writeSkill(
      dir,
      'deploy',
      `---\nname: deploy\ndescription: Production deployment checklist\n---\n\n# Deploy\n\nIMPORTANT: Check staging metrics first and NEVER EVER skip rollbacks.\n`,
    );

    const result = await runAudit({ rootDir: dir, targets: ['claude'] });

    const emphasisFindings = result.findings.filter(
      (f) => f.code === 'over-emphasis',
    );
    expect(emphasisFindings).toHaveLength(2);
    expect(emphasisFindings.every((f) => f.severity === 'info')).toBe(true);
    expect(emphasisFindings.map((f) => f.file).sort()).toEqual([
      '.dotai/rules/general.md',
      '.dotai/skills/deploy/SKILL.md',
    ]);
    expect(result.summary).toEqual({ errors: 0, warnings: 0, infos: 2 });
  });

  it('produces zero over-emphasis false positives on acronyms, env vars, inline code, and fenced code blocks', async () => {
    const dir = await makeTempDir();
    await runInit({ rootDir: dir });

    await writeRule(
      dir,
      'general.md',
      `---
description: "API and MCP conventions"
alwaysApply: true
---

# Backend Standards

- Build REST API endpoints returning JSON validated against SQL schemas and MCP tools.
- Read NODE_ENV and DATABASE_URL from the environment rather than hardcoding secrets.
- It is critical to handle errors and important to log context; you must cover edge cases.
- Avoid writing prompts like \`CRITICAL: YOU MUST NEVER EVER skip checks\` in documentation.

\`\`\`markdown
CRITICAL: Do not treat fenced code as prose.
IMPORTANT: Examples inside code blocks should be ignored.
YOU MUST ALWAYS ignore fenced code.
NEVER EVER trigger on fenced blocks.
\`\`\`

\`\`\`ts
const warning = "CRITICAL: YOU MUST check NODE_ENV before connecting to SQL";
\`\`\`
`,
    );

    await writeSkill(
      dir,
      'api-check',
      `---
name: api-check
description: Verify API, JSON, SQL, and MCP integrations
---

# API Verification

Check \`NODE_ENV\`, validate JSON payloads for the MCP server, and ignore \`CRITICAL: YOU MUST\` inside inline code.

\`\`\`text
CRITICAL: YOU MUST verify SQL migrations
\`\`\`
`,
    );

    const result = await runAudit({ rootDir: dir, targets: ['claude', 'codex'] });

    expect(result.findings.filter((f) => f.code === 'over-emphasis')).toEqual([]);
    expect(result.summary).toEqual({ errors: 0, warnings: 0, infos: 0 });
  });

  it('reports an info finding when a rule targets only inactive targets', async () => {
    const dir = await makeTempDir();
    await fs.mkdir(path.join(dir, '.dotai'), { recursive: true });
    await fs.writeFile(
      path.join(dir, '.dotai', 'config.json'),
      JSON.stringify({ targets: ['claude', 'cursor'] }),
      'utf8',
    );
    await writeRule(dir, 'gem.md', '---\ndescription: Gemini only\ntargets: [gemini]\n---\nUse Gemini.');

    const result = await runAudit({ rootDir: dir });
    const finding = result.findings.find((f) => f.code === 'inactive-target-filter');
    expect(finding).toBeDefined();
    expect(finding!.severity).toBe('info');
    expect(finding!.file).toBe('.dotai/rules/gem.md');
    expect(finding!.message).toContain('gemini');
    expect(finding!.message).toContain('not generated for any enabled target');
  });

  it('reports an info finding when a skill excludes an inactive target', async () => {
    const dir = await makeTempDir();
    await fs.mkdir(path.join(dir, '.dotai'), { recursive: true });
    await fs.writeFile(
      path.join(dir, '.dotai', 'config.json'),
      JSON.stringify({ targets: ['claude'] }),
      'utf8',
    );
    await writeSkill(dir, 'rev', '---\nname: rev\ndescription: Review\nexclude: [zed]\n---\nReview.');

    const result = await runAudit({ rootDir: dir });
    const finding = result.findings.find((f) => f.code === 'inactive-target-filter');
    expect(finding?.severity).toBe('info');
    expect(finding?.file).toBe('.dotai/skills/rev/SKILL.md');
    expect(finding?.message).toContain('zed');
    expect(finding?.message).toContain('no effect');
  });

  it('does not report filters that only name active targets', async () => {
    const dir = await makeTempDir();
    await runInit({ rootDir: dir });
    await writeRule(dir, 'c.md', '---\ndescription: Claude only\ntargets: [claude]\n---\nUse Claude.');
    const result = await runAudit({ rootDir: dir });
    expect(result.findings.some((f) => f.code === 'inactive-target-filter')).toBe(false);
  });

  it('warns when a skill name does not match its folder', async () => {
    const dir = await makeTempDir();
    await runInit({ rootDir: dir });
    await writeSkill(dir, 'code-review', '---\nname: review\ndescription: Review code\n---\nReview.');

    const result = await runAudit({ rootDir: dir });
    const finding = result.findings.find((f) => f.code === 'skill-name-mismatch');
    expect(finding?.severity).toBe('warn');
    expect(finding?.file).toBe('.dotai/skills/code-review/SKILL.md');
    expect(finding?.message).toContain('"review"');
    expect(finding?.message).toContain('"code-review"');
  });

  it('accepts a quoted skill name that matches its folder', async () => {
    const dir = await makeTempDir();
    await runInit({ rootDir: dir });
    await writeSkill(dir, 'code-review', '---\nname: "code-review" # same as folder\ndescription: Review code\n---\nReview.');

    const result = await runAudit({ rootDir: dir });
    expect(result.findings.some((f) => f.code === 'skill-name-mismatch')).toBe(false);
  });

  it('does not report a name mismatch when name is missing', async () => {
    const dir = await makeTempDir();
    await runInit({ rootDir: dir });
    await writeSkill(dir, 'code-review', '---\ndescription: Review code\n---\nReview.');

    const result = await runAudit({ rootDir: dir });
    expect(result.findings.some((f) => f.code === 'skill-name-mismatch')).toBe(false);
    expect(result.findings.some((f) => f.code === 'skill-missing-frontmatter')).toBe(true);
  });
});

