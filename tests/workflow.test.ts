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

    // Real sync writes all rule files (MCP example is disabled by default)
    const syncRes = await runSync({ rootDir: dir });
    expect(syncRes.outOfSync).toBe(true);
    expect(syncRes.files.length).toBe(5);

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

    // Syncing afterwards generates all 5 targets including MCP files
    const syncRes = await runSync({ rootDir: dir });
    const paths = syncRes.files.map((f) => f.file.relativePath);
    expect(paths).toContain('.vscode/mcp.json');
    expect(paths).toContain('.codex/config.toml');
    expect(paths).toContain('.agent/rules/claude.md');
  });
});
