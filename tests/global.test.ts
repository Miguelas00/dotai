import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runAudit } from '../src/commands/audit.js';
import { runImport } from '../src/commands/import.js';
import { runInit } from '../src/commands/init.js';
import { runSync } from '../src/commands/sync.js';
import { GLOBAL_SUPPORTED_TARGETS } from '../src/types.js';

const tempDirs: string[] = [];

async function makeFakeHome(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dotai-global-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('global scope (--global) and safe JSON merge', () => {
  it('initializes ~/.dotai/config.json with global-supported targets only', async () => {
    const fakeHome = await makeFakeHome();
    const res = await runInit({ rootDir: fakeHome, scope: 'global' });

    expect(res.created).toEqual([
      '.dotai/config.json',
      '.dotai/rules/general.md',
      '.dotai/mcp.json',
    ]);

    const configRaw = await fs.readFile(
      path.join(fakeHome, '.dotai', 'config.json'),
      'utf8',
    );
    const parsed = JSON.parse(configRaw);
    expect(parsed.targets).toEqual([...GLOBAL_SUPPORTED_TARGETS]);
  });

  it('imports Antigravity global configs and syncs across global targets with deduplication and safe JSON merge', async () => {
    const fakeHome = await makeFakeHome();

    // 1. Existing Antigravity global setup
    await fs.mkdir(path.join(fakeHome, '.gemini', 'config', 'skills', 'my-skill'), {
      recursive: true,
    });
    await fs.writeFile(
      path.join(fakeHome, '.gemini', 'config', 'skills', 'my-skill', 'SKILL.md'),
      `---\nname: my-skill\ndescription: Reusable personal workflow\n---\n\n# My Skill\nSteps here.\n`,
      'utf8',
    );
    await fs.writeFile(
      path.join(fakeHome, '.gemini', 'GEMINI.md'),
      '# Personal Rules\nPrefer clean TypeScript.\n',
      'utf8',
    );
    await fs.mkdir(path.join(fakeHome, '.gemini', 'antigravity'), {
      recursive: true,
    });
    await fs.writeFile(
      path.join(fakeHome, '.gemini', 'antigravity', 'mcp_config.json'),
      JSON.stringify(
        {
          mcpServers: {
            context7: {
              command: 'npx',
              args: ['-y', '@upstash/context7-mcp'],
            },
          },
        },
        null,
        2,
      ),
      'utf8',
    );

    // 2. Existing user settings in ~/.claude.json, ~/.gemini/settings.json, and ~/.codex/config.toml
    await fs.writeFile(
      path.join(fakeHome, '.claude.json'),
      JSON.stringify(
        {
          theme: 'dark',
          oauthAccount: { id: 'keep-me' },
          mcpServers: {
            existing: { command: 'node', args: ['a.js'] },
          },
        },
        null,
        2,
      ),
      'utf8',
    );
    await fs.writeFile(
      path.join(fakeHome, '.gemini', 'settings.json'),
      JSON.stringify({ selectedAuthType: 'oauth-personal' }, null, 2),
      'utf8',
    );
    await fs.mkdir(path.join(fakeHome, '.codex'), { recursive: true });
    await fs.writeFile(
      path.join(fakeHome, '.codex', 'config.toml'),
      'model = "o3"\n',
      'utf8',
    );

    // Import global Antigravity assets into <fakeHome>/.dotai/
    const importRes = await runImport({ rootDir: fakeHome, scope: 'global' });
    expect(importRes.importedRules).toContain('.dotai/rules/gemini.md');
    expect(importRes.importedSkills).toContain('.dotai/skills/my-skill/SKILL.md');
    expect(importRes.importedServers).toContain('context7');

    // Sync across all 5 global targets using onConflict: 'skip'
    const syncRes = await runSync({
      rootDir: fakeHome,
      scope: 'global',
      targets: ['claude', 'gemini', 'antigravity', 'cursor', 'codex'],
      onConflict: 'skip',
    });

    const paths = syncRes.files.map((f) => f.file.relativePath);
    // .gemini/GEMINI.md must be deduplicated (appear exactly once)
    expect(paths.filter((p) => p === '.gemini/GEMINI.md')).toHaveLength(1);

    // Global skill synced to all 5 global skill directories
    expect(paths).toContain('.claude/skills/my-skill/SKILL.md');
    expect(paths).toContain('.gemini/skills/my-skill/SKILL.md');
    expect(paths).toContain('.gemini/config/skills/my-skill/SKILL.md');
    expect(paths).toContain('.cursor/skills/my-skill/SKILL.md');
    expect(paths).toContain('.codex/skills/my-skill/SKILL.md');

    // Safe JSON merge preserved ~/.claude.json user fields and existing MCP server
    const claudeJson = JSON.parse(
      await fs.readFile(path.join(fakeHome, '.claude.json'), 'utf8'),
    );
    expect(claudeJson.theme).toBe('dark');
    expect(claudeJson.oauthAccount).toEqual({ id: 'keep-me' });
    expect(claudeJson.mcpServers.existing).toEqual({
      command: 'node',
      args: ['a.js'],
    });
    expect(claudeJson.mcpServers.context7.command).toBe('npx');

    // Safe JSON merge preserved ~/.gemini/settings.json user fields
    const geminiSettings = JSON.parse(
      await fs.readFile(
        path.join(fakeHome, '.gemini', 'settings.json'),
        'utf8',
      ),
    );
    expect(geminiSettings.selectedAuthType).toBe('oauth-personal');
    expect(geminiSettings.mcpServers.context7.command).toBe('npx');

    // Unmanaged ~/.codex/config.toml was NOT overwritten (flagged as conflict)
    const tomlResult = syncRes.files.find(
      (f) => f.file.relativePath === '.codex/config.toml',
    );
    expect(tomlResult?.status).toBe('conflict');
    expect(
      await fs.readFile(path.join(fakeHome, '.codex', 'config.toml'), 'utf8'),
    ).toBe('model = "o3"\n');
  });

  it('audits global rule limits (.codex/AGENTS.md > 32 KiB and .claude/CLAUDE.md > 200 lines)', async () => {
    const fakeHome = await makeFakeHome();
    await runInit({ rootDir: fakeHome, scope: 'global' });

    const longBody = Array.from(
      { length: 210 },
      (_, i) => `- Global item ${i + 1}: ${'x'.repeat(150)}`,
    ).join('\n');

    await fs.writeFile(
      path.join(fakeHome, '.dotai', 'rules', 'general.md'),
      `---\ndescription: "Huge global rules"\nalwaysApply: true\n---\n\n${longBody}\n`,
      'utf8',
    );

    const audit = await runAudit({
      rootDir: fakeHome,
      scope: 'global',
      targets: ['claude', 'codex'],
    });

    expect(
      audit.findings.some(
        (f) =>
          f.code === 'codex-byte-limit' &&
          f.severity === 'error' &&
          f.file === '.codex/AGENTS.md',
      ),
    ).toBe(true);
    expect(
      audit.findings.some(
        (f) =>
          f.code === 'target-line-limit' &&
          f.severity === 'warn' &&
          f.file === '.claude/CLAUDE.md',
      ),
    ).toBe(true);
  });

  it('cleans orphaned global dotai-generated skills while preserving manual global skills', async () => {
    const fakeHome = await makeFakeHome();
    await runInit({ rootDir: fakeHome, scope: 'global' });

    const skillDir = path.join(fakeHome, '.dotai', 'skills', 'temp-global');
    await fs.mkdir(skillDir, { recursive: true });
    await fs.writeFile(path.join(skillDir, 'SKILL.md'), '# Temp\n', 'utf8');

    await runSync({
      rootDir: fakeHome,
      scope: 'global',
      targets: ['antigravity'],
    });

    const manualSkill = path.join(
      fakeHome,
      '.gemini',
      'config',
      'skills',
      'manual-skill',
      'SKILL.md',
    );
    await fs.mkdir(path.dirname(manualSkill), { recursive: true });
    await fs.writeFile(manualSkill, '# Manual\n', 'utf8');

    await fs.rm(skillDir, { recursive: true, force: true });

    const cleanRes = await runSync({
      rootDir: fakeHome,
      scope: 'global',
      targets: ['antigravity'],
      clean: true,
    });

    const deleted = cleanRes.files
      .filter((f) => f.status === 'deleted')
      .map((f) => f.file.relativePath);
    expect(deleted).toEqual(['.gemini/config/skills/temp-global/SKILL.md']);
    expect(await fs.readFile(manualSkill, 'utf8')).toBe('# Manual\n');
  });
});
