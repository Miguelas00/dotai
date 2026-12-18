import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { GENERATED_MD_BANNER } from '../src/adapters/shared.js';
import { runImport } from '../src/commands/import.js';
import { runInit } from '../src/commands/init.js';
import { runSync } from '../src/commands/sync.js';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dotai-skills-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('skills sync and conflict handling', () => {
  it('syncs .dotai/skills/ to Cursor, Claude Code, Gemini CLI, Codex, and Antigravity keeping frontmatter on line 1', async () => {
    const dir = await makeTempDir();
    await runInit({ rootDir: dir });

    const skillDir = path.join(dir, '.dotai', 'skills', 'code-review');
    await fs.mkdir(skillDir, { recursive: true });
    await fs.writeFile(
      path.join(skillDir, 'SKILL.md'),
      `---\nname: code-review\ndescription: Review PRs carefully\n---\n\n# Code Review\nCheck edge cases.\n`,
      'utf8',
    );

    const res = await runSync({
      rootDir: dir,
      targets: ['cursor', 'claude', 'gemini', 'codex', 'antigravity'],
    });

    const skillPaths = res.files
      .filter((f) => f.file.kind === 'skill')
      .map((f) => f.file.relativePath);

    expect(skillPaths).toEqual([
      '.cursor/skills/code-review/SKILL.md',
      '.claude/skills/code-review/SKILL.md',
      '.gemini/skills/code-review/SKILL.md',
      '.codex/skills/code-review/SKILL.md',
      '.agents/skills/code-review/SKILL.md',
    ]);

    const claudeSkill = await fs.readFile(
      path.join(dir, '.claude', 'skills', 'code-review', 'SKILL.md'),
      'utf8',
    );
    expect(claudeSkill.startsWith('---\nname: code-review')).toBe(true);
    expect(claudeSkill).toContain(GENERATED_MD_BANNER);

    const geminiSkill = await fs.readFile(
      path.join(dir, '.gemini', 'skills', 'code-review', 'SKILL.md'),
      'utf8',
    );
    expect(geminiSkill.startsWith('---\nname: code-review')).toBe(true);
    expect(geminiSkill).toContain(GENERATED_MD_BANNER);
  });

  it('detects unmanaged skill conflicts and resolves them via prompt callback (keep / import / overwrite)', async () => {
    const dir = await makeTempDir();
    await runInit({ rootDir: dir });

    // Canonical skill in .dotai/
    const sourceSkill = path.join(dir, '.dotai', 'skills', 'deploy', 'SKILL.md');
    await fs.mkdir(path.dirname(sourceSkill), { recursive: true });
    await fs.writeFile(sourceSkill, '# Deploy v1\nFrom dotai.\n', 'utf8');

    // Existing unmanaged skill in .claude/skills/
    const claudeSkill = path.join(dir, '.claude', 'skills', 'deploy', 'SKILL.md');
    await fs.mkdir(path.dirname(claudeSkill), { recursive: true });
    await fs.writeFile(claudeSkill, '# Deploy custom\nHand-edited in Claude.\n', 'utf8');

    // 1. With onConflict: 'skip', existing file is preserved and flagged as conflict
    const skipRes = await runSync({
      rootDir: dir,
      targets: ['claude'],
      onConflict: 'skip',
    });
    expect(skipRes.hasConflicts).toBe(true);
    const conflictEntry = skipRes.files.find(
      (f) => f.file.relativePath === '.claude/skills/deploy/SKILL.md',
    );
    expect(conflictEntry?.status).toBe('conflict');
    expect(await fs.readFile(claudeSkill, 'utf8')).toContain('Hand-edited in Claude.');

    // 2. With onConflict: 'prompt' choosing 'import', target content is imported back into .dotai/
    const importRes = await runSync({
      rootDir: dir,
      targets: ['claude'],
      onConflict: 'prompt',
      async resolveConflict() {
        return 'import';
      },
    });
    const importedEntry = importRes.files.find(
      (f) => f.file.relativePath === '.claude/skills/deploy/SKILL.md',
    );
    expect(importedEntry?.status).toBe('imported');
    expect(await fs.readFile(sourceSkill, 'utf8')).toContain('Hand-edited in Claude.');
  });

  it('detects conflicting skills across two tools during dotai import and respects user choice', async () => {
    const dir = await makeTempDir();

    const claudeSkill = path.join(dir, '.claude', 'skills', 'testing', 'SKILL.md');
    const cursorSkill = path.join(dir, '.cursor', 'skills', 'testing', 'SKILL.md');
    await fs.mkdir(path.dirname(claudeSkill), { recursive: true });
    await fs.mkdir(path.dirname(cursorSkill), { recursive: true });

    await fs.writeFile(claudeSkill, '# Testing (Claude version)\n', 'utf8');
    await fs.writeFile(cursorSkill, '# Testing (Cursor version)\n', 'utf8');

    const conflictsSeen: string[] = [];
    const importRes = await runImport({
      rootDir: dir,
      async resolveSkillConflict(info) {
        conflictsSeen.push(`${info.existingSource} vs ${info.incomingSource}`);
        return 'use-incoming';
      },
    });

    expect(importRes.skillConflicts).toContain('testing/SKILL.md');
    expect(conflictsSeen).toEqual([
      '.claude/skills/testing/SKILL.md vs .cursor/skills/testing/SKILL.md',
    ]);

    const finalContent = await fs.readFile(
      path.join(dir, '.dotai', 'skills', 'testing', 'SKILL.md'),
      'utf8',
    );
    expect(finalContent).toContain('Cursor version');
  });

  it('cleans orphaned dotai-generated skill files with --clean while keeping manual skills', async () => {
    const dir = await makeTempDir();
    await runInit({ rootDir: dir });

    const sourceSkill = path.join(dir, '.dotai', 'skills', 'temp-skill', 'SKILL.md');
    await fs.mkdir(path.dirname(sourceSkill), { recursive: true });
    await fs.writeFile(sourceSkill, '# Temp skill\n', 'utf8');

    await runSync({ rootDir: dir, targets: ['claude'] });

    // Create a manual skill alongside it
    const manualSkill = path.join(dir, '.claude', 'skills', 'manual-skill', 'SKILL.md');
    await fs.mkdir(path.dirname(manualSkill), { recursive: true });
    await fs.writeFile(manualSkill, '# Manual skill\n', 'utf8');

    // Remove source skill and run --clean
    await fs.rm(path.join(dir, '.dotai', 'skills', 'temp-skill'), {
      recursive: true,
      force: true,
    });

    const cleanRes = await runSync({
      rootDir: dir,
      targets: ['claude'],
      clean: true,
    });

    const deleted = cleanRes.files
      .filter((f) => f.status === 'deleted')
      .map((f) => f.file.relativePath);
    expect(deleted).toEqual(['.claude/skills/temp-skill/SKILL.md']);
    expect(await fs.readFile(manualSkill, 'utf8')).toContain('Manual skill');
  });

  it('syncs project skills to .github/skills for Copilot', async () => {
    const dir = await makeTempDir();
    await runInit({ rootDir: dir });
    const skillDir = path.join(dir, '.dotai', 'skills', 'review');
    await fs.mkdir(skillDir, { recursive: true });
    await fs.writeFile(path.join(skillDir, 'SKILL.md'), '---\nname: review\n---\nReview.\n', 'utf8');

    await runSync({ rootDir: dir, targets: ['copilot'] });
    const out = await fs.readFile(path.join(dir, '.github', 'skills', 'review', 'SKILL.md'), 'utf8');
    expect(out).toContain(GENERATED_MD_BANNER);
    expect(out.startsWith('---\nname: review')).toBe(true);
  });

  it('does not generate Copilot skills in global scope', async () => {
    const { copilotAdapter } = await import('../src/adapters/copilot.js');
    const files = copilotAdapter.generate(
      {
        rootDir: '/h',
        dotaiDir: '/h/.dotai',
        config: { targets: ['copilot'], rulesDir: 'rules', skillsDir: 'skills', mcpFile: 'mcp.json', ignoreFile: 'ignore' },
        ignorePatterns: [],
        rules: [],
        skills: [{ slug: 's', dirPath: '/h/.dotai/skills/s', files: [{ relativePath: 'SKILL.md', content: 'x' }] }],
        mcp: { servers: {} },
      },
      'global',
    );
    expect(files).toEqual([]);
  });

  it('cleans orphaned Copilot skills with banner and keeps manual ones', async () => {
    const dir = await makeTempDir();
    await runInit({ rootDir: dir });
    const skillDir = path.join(dir, '.dotai', 'skills', 'review');
    await fs.mkdir(skillDir, { recursive: true });
    await fs.writeFile(path.join(skillDir, 'SKILL.md'), '# Review\n', 'utf8');
    await runSync({ rootDir: dir, targets: ['copilot'] });
    await fs.access(path.join(dir, '.github', 'skills', 'review', 'SKILL.md'));

    const manual = path.join(dir, '.github', 'skills', 'manual', 'SKILL.md');
    await fs.mkdir(path.dirname(manual), { recursive: true });
    await fs.writeFile(manual, '# Manual\n', 'utf8');
    await fs.rm(skillDir, { recursive: true, force: true });

    await runSync({ rootDir: dir, targets: ['copilot'], clean: true });
    await expect(fs.access(path.join(dir, '.github', 'skills', 'review'))).rejects.toThrow();
    expect(await fs.readFile(manual, 'utf8')).toContain('Manual');
  });

  it('imports skills from .github/skills', async () => {
    const dir = await makeTempDir();
    const src = path.join(dir, '.github', 'skills', 'foo', 'SKILL.md');
    await fs.mkdir(path.dirname(src), { recursive: true });
    await fs.writeFile(src, '---\nname: foo\n---\nFoo skill\n', 'utf8');

    await runImport({ rootDir: dir });
    const imported = await fs.readFile(path.join(dir, '.dotai', 'skills', 'foo', 'SKILL.md'), 'utf8');
    expect(imported).toContain('Foo skill');
  });
});
