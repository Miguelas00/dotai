import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runImport } from '../src/commands/import.js';
import { runInit } from '../src/commands/init.js';
import { runSync } from '../src/commands/sync.js';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dotai-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('dotai end-to-end workflows', () => {
  it('initializes .dotai/, syncs targets, and passes --check', async () => {
    const dir = await makeTempDir();

    const initRes = await runInit({ rootDir: dir });
    expect(initRes.created).toEqual([
      '.dotai/config.json',
      '.dotai/rules/general.md',
      '.dotai/mcp.json',
    ]);

    // First dry-run detects files need creation
    const dryRes = await runSync({ rootDir: dir, dryRun: true });
    expect(dryRes.outOfSync).toBe(true);
    expect(dryRes.files.every((f) => f.status === 'created')).toBe(true);

    // Real sync writes all rule files for all 9 targets (MCP example is disabled by default)
    const syncRes = await runSync({ rootDir: dir });
    expect(syncRes.outOfSync).toBe(true);
    expect(syncRes.files.length).toBe(9);

    // Check mode now passes cleanly
    const checkRes = await runSync({ rootDir: dir, check: true });
    expect(checkRes.outOfSync).toBe(false);
    expect(checkRes.files.every((f) => f.status === 'unchanged')).toBe(true);
  });

  it('imports existing CLAUDE.md and .cursor/mcp.json into .dotai/', async () => {
    const dir = await makeTempDir();

    await fs.writeFile(
      path.join(dir, 'CLAUDE.md'),
      '# Repo Notes\nAlways write tests.\n',
      'utf8',
    );
    await fs.mkdir(path.join(dir, '.cursor'), { recursive: true });
    await fs.writeFile(
      path.join(dir, '.cursor', 'mcp.json'),
      JSON.stringify(
        {
          mcpServers: {
            github: {
              command: 'npx',
              args: ['-y', '@modelcontextprotocol/server-github'],
            },
          },
        },
        null,
        2,
      ),
      'utf8',
    );

    const importRes = await runImport({ rootDir: dir });
    expect(importRes.createdConfig).toBe(true);
    expect(importRes.importedRules).toContain('.dotai/rules/claude.md');
    expect(importRes.importedServers).toContain('github');

    // Syncing afterwards generates all 9 targets including MCP files
    const syncRes = await runSync({ rootDir: dir });
    const paths = syncRes.files.map((f) => f.file.relativePath);
    expect(paths).toContain('GEMINI.md');
    expect(paths).toContain('.gemini/settings.json');
    expect(paths).toContain('.vscode/mcp.json');
    expect(paths).toContain('.codex/config.toml');
    expect(paths).toContain('.agents/rules/claude.md');
    expect(paths).toContain('.zed/settings.json');
  });

  it('imports existing GEMINI.md and .gemini/settings.json into .dotai/', async () => {
    const dir = await makeTempDir();

    await fs.writeFile(
      path.join(dir, 'GEMINI.md'),
      '# Gemini Notes\nUse strict TypeScript.\n',
      'utf8',
    );
    await fs.mkdir(path.join(dir, '.gemini'), { recursive: true });
    await fs.writeFile(
      path.join(dir, '.gemini', 'settings.json'),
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

    const importRes = await runImport({ rootDir: dir });
    expect(importRes.importedRules).toContain('.dotai/rules/gemini.md');
    expect(importRes.importedServers).toContain('context7');
  });

  it('removes orphaned dotai-generated rule files with --clean while preserving manual files', async () => {
    const dir = await makeTempDir();
    await runInit({ rootDir: dir });
    await runSync({ rootDir: dir, targets: ['cursor', 'antigravity'] });

    // Create a hand-written manual rule without dotai banner
    const manualPath = path.join(dir, '.cursor', 'rules', 'manual.mdc');
    await fs.writeFile(manualPath, '# Hand-written rule\nKeep me.\n', 'utf8');

    // Remove the source rule from .dotai/rules/
    await fs.unlink(path.join(dir, '.dotai', 'rules', 'general.md'));

    // Sync with clean should delete generated orphans but keep manual.mdc
    const cleanRes = await runSync({
      rootDir: dir,
      targets: ['cursor', 'antigravity'],
      clean: true,
    });

    const deletedPaths = cleanRes.files
      .filter((f) => f.status === 'deleted')
      .map((f) => f.file.relativePath);
    expect(deletedPaths).toEqual([
      '.cursor/rules/general.mdc',
      '.agents/rules/general.md',
    ]);

    // Manual file must still exist
    const manualContent = await fs.readFile(manualPath, 'utf8');
    expect(manualContent).toContain('Keep me.');
  });
});
