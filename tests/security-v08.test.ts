import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runAudit } from '../src/commands/audit.js';
import { runImport } from '../src/commands/import.js';
import { runInit } from '../src/commands/init.js';
import { runSync } from '../src/commands/sync.js';
import { scanMcpSupplyChain } from '../src/core/supply-chain.js';
import { scanHiddenUnicode, stripHiddenUnicode } from '../src/core/unicode.js';
import type { McpConfig } from '../src/types.js';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dotai-sec08-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('dotai v0.8.0 deterministic security shield & ignore parity', () => {
  it('detects bidi, zero-width, and unicode-tag characters while preserving ZWJ emojis', () => {
    const emojiFamily = 'Hello team 👨‍👩‍👧‍👦 and heart 🔥❤️‍🔥!';
    expect(scanHiddenUnicode(emojiFamily)).toEqual([]);
    expect(stripHiddenUnicode(emojiFamily)).toEqual({
      cleaned: emojiFamily,
      removedCount: 0,
    });

    const poisoned =
      'Normal text\u200B line 1\nSecond line \u202Ehidden\u202C ' +
      String.fromCodePoint(0xe0041, 0xe0042);
    const findings = scanHiddenUnicode(poisoned);
    expect(findings.some((f) => f.category === 'zero-width' && f.codePoint === 'U+200B')).toBe(true);
    expect(findings.some((f) => f.category === 'bidi' && f.codePoint === 'U+202E')).toBe(true);
    expect(findings.some((f) => f.category === 'unicode-tag' && f.codePoint === 'U+E0041')).toBe(true);

    const { cleaned, removedCount } = stripHiddenUnicode(poisoned);
    expect(removedCount).toBe(5);
    expect(cleaned).toBe('Normal text line 1\nSecond line hidden ');
    expect(scanHiddenUnicode(cleaned)).toEqual([]);
  });

  it('blocks sync writes on hidden Unicode and fixes them cleanly via audit --fix', async () => {
    const dir = await makeTempDir();
    await runInit({ rootDir: dir });

    await fs.writeFile(
      path.join(dir, '.dotai', 'rules', 'general.md'),
      `---\ndescription: "Standards"\nalwaysApply: true\n---\n\n- Keep functions\u200B clean.\u202E\n`,
      'utf8',
    );
    await fs.writeFile(path.join(dir, '.env'), 'SECRET=123\n', 'utf8');

    const blocked = await runSync({ rootDir: dir, targets: ['claude'] });
    expect(blocked.blockedByUnicode).toBe(true);
    expect(blocked.files).toEqual([]);
    await expect(fs.access(path.join(dir, 'CLAUDE.md'))).rejects.toThrow();

    // Explicit bypass writes cleanly when requested
    const bypassed = await runSync({
      rootDir: dir,
      targets: ['claude'],
      allowUnsafe: true,
    });
    expect(bypassed.blockedByUnicode).toBe(false);
    await expect(fs.access(path.join(dir, 'CLAUDE.md'))).resolves.toBeUndefined();

    // Auto-fix strips hidden Unicode and adds .env / .env.* to .dotai/ignore
    const fixedAudit = await runAudit({ rootDir: dir, targets: ['claude'], fix: true });
    expect(fixedAudit.fixesApplied.length).toBe(2);
    expect(fixedAudit.findings.some((f) => f.code === 'hidden-unicode')).toBe(false);
    expect(fixedAudit.findings.some((f) => f.code === 'ignore-missing-env')).toBe(false);
    expect(fixedAudit.score).toBe(100);

    const afterClean = await fs.readFile(path.join(dir, '.dotai', 'rules', 'general.md'), 'utf8');
    expect(scanHiddenUnicode(afterClean)).toEqual([]);
  });

  it('audits MCP supply-chain risks (unpinned npx/uvx and dangerous shell wrappers) without flagging pinned or disabled servers', () => {
    const mcp: McpConfig = {
      servers: {
        unpinnedNpx: {
          command: 'npx',
          args: ['-y', '@modelcontextprotocol/server-github'],
        },
        latestTag: {
          command: 'npx',
          args: ['-y', 'some-mcp@latest'],
        },
        unpinnedUvx: {
          command: 'uvx',
          args: ['mcp-server-sqlite'],
        },
        shellWrapper: {
          command: 'bash',
          args: ['-c', 'npx -y mcp-tool'],
        },
        pinnedSafe: {
          command: 'npx',
          args: ['-y', '@modelcontextprotocol/server-filesystem@2025.3.1', '.'],
        },
        pinnedPython: {
          command: 'uvx',
          args: ['mcp-server-fetch==0.6.2'],
        },
        disabledUnpinned: {
          command: 'npx',
          args: ['-y', '@modelcontextprotocol/server-filesystem', '.'],
          disabled: true,
        },
      },
    };

    const hits = scanMcpSupplyChain(mcp);
    expect(hits.filter((h) => h.code === 'mcp-unpinned-package').map((h) => h.server).sort()).toEqual([
      'latestTag',
      'unpinnedNpx',
      'unpinnedUvx',
    ]);
    expect(hits.filter((h) => h.code === 'mcp-dangerous-shell').map((h) => h.server)).toEqual([
      'shellWrapper',
    ]);
  });

  it('syncs .dotai/ignore to .cursorignore, .clineignore, and .codeiumignore with conflict protection and import support', async () => {
    const dir = await makeTempDir();
    await fs.writeFile(path.join(dir, '.cursorignore'), '# Local manual ignore\n.env\nsecrets/\n', 'utf8');

    const imported = await runImport({ rootDir: dir, sources: ['cursor'] });
    expect(imported.importedIgnorePatterns).toBe(2);

    const dotaiIgnore = await fs.readFile(path.join(dir, '.dotai', 'ignore'), 'utf8');
    expect(dotaiIgnore).toContain('.env');
    expect(dotaiIgnore).toContain('secrets/');

    // Skipping unmanaged .cursorignore protects it while writing .clineignore and .codeiumignore
    const syncRes = await runSync({
      rootDir: dir,
      targets: ['cursor', 'cline', 'windsurf'],
      onConflict: 'skip',
    });
    const cursorIgnoreStatus = syncRes.files.find((f) => f.file.relativePath === '.cursorignore');
    expect(cursorIgnoreStatus?.status).toBe('conflict');

    const clineIgnore = await fs.readFile(path.join(dir, '.clineignore'), 'utf8');
    const windsurfIgnore = await fs.readFile(path.join(dir, '.codeiumignore'), 'utf8');
    expect(clineIgnore).toContain('.env');
    expect(windsurfIgnore).toContain('secrets/');
  });
});
