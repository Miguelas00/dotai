import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { clineAdapter } from '../src/adapters/cline.js';
import { renderCombinedMarkdown } from '../src/adapters/shared.js';
import { runImport } from '../src/commands/import.js';
import { runSync } from '../src/commands/sync.js';
import { formatFrontmatter, parseRuleMarkdown } from '../src/core/frontmatter.js';
import { loadSourceBundle } from '../src/core/loader.js';
import { readLockfile, writeLockfile } from '../src/core/lockfile.js';
import { redactSecretsInText, scanMcpSecrets } from '../src/core/secrets.js';
import { scanHiddenUnicode, stripHiddenUnicode } from '../src/core/unicode.js';

const execFileAsync = promisify(execFile);
const tempDirs: string[] = [];

async function makeTempDir(prefix = 'dotai-v093-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('v0.9.3 QA fixes regressions', () => {
  it('escapes and unescapes quotes and backslashes idempotently in rule frontmatter', () => {
    const raw =
      '---\ndescription: "Rules with \\"quotes\\", colons: here, and C:\\\\path\\\\to\\\\dir"\nglobs: src/**/*.ts\nalwaysApply: false\n---\n\n- Keep clean.\n';

    const parsed1 = parseRuleMarkdown(raw, 'fallback');
    expect(parsed1.description).toBe(
      'Rules with "quotes", colons: here, and C:\\path\\to\\dir',
    );

    const formatted = formatFrontmatter({
      description: parsed1.description,
      globs: parsed1.globs,
      alwaysApply: parsed1.alwaysApply,
    });
    expect(formatted).toContain(
      'description: "Rules with \\"quotes\\", colons: here, and C:\\\\path\\\\to\\\\dir"',
    );

    const parsed2 = parseRuleMarkdown(`${formatted}\n\n${parsed1.body}\n`, 'fallback');
    expect(parsed2.description).toBe(parsed1.description);
  });

  it('removes orphaned non-markdown skill helper files during sync --clean while preserving unmanaged manual skills', async () => {
    const dir = await makeTempDir();
    await fs.mkdir(path.join(dir, '.dotai', 'skills', 'nested-skill', 'scripts'), {
      recursive: true,
    });
    await fs.writeFile(
      path.join(dir, '.dotai', 'config.json'),
      JSON.stringify({ targets: ['claude'], rulesDir: 'rules', skillsDir: 'skills', mcpFile: 'mcp.json' }),
      'utf8',
    );
    await fs.writeFile(
      path.join(dir, '.dotai', 'skills', 'nested-skill', 'SKILL.md'),
      '---\nname: nested-skill\ndescription: Nested helper test\n---\n\n- Run helper.\n',
      'utf8',
    );
    await fs.writeFile(
      path.join(dir, '.dotai', 'skills', 'nested-skill', 'scripts', 'check.sh'),
      'echo ok\n',
      'utf8',
    );

    await runSync({ rootDir: dir, targets: ['claude'] });
    expect(await exists(path.join(dir, '.claude', 'skills', 'nested-skill', 'scripts', 'check.sh'))).toBe(true);

    // Add an unmanaged manual skill with its own helper script
    await fs.mkdir(path.join(dir, '.claude', 'skills', 'manual-skill', 'scripts'), {
      recursive: true,
    });
    await fs.writeFile(
      path.join(dir, '.claude', 'skills', 'manual-skill', 'SKILL.md'),
      '# Manual Skill\n',
      'utf8',
    );
    await fs.writeFile(
      path.join(dir, '.claude', 'skills', 'manual-skill', 'scripts', 'run.sh'),
      'echo manual\n',
      'utf8',
    );

    // Delete managed skill from .dotai and clean
    await fs.rm(path.join(dir, '.dotai', 'skills', 'nested-skill'), { recursive: true, force: true });
    await runSync({ rootDir: dir, targets: ['claude'], clean: true, onConflict: 'skip' });

    expect(await exists(path.join(dir, '.claude', 'skills', 'nested-skill', 'SKILL.md'))).toBe(false);
    expect(await exists(path.join(dir, '.claude', 'skills', 'nested-skill', 'scripts', 'check.sh'))).toBe(false);
    expect(await exists(path.join(dir, '.claude', 'skills', 'nested-skill'))).toBe(false);
    expect(await exists(path.join(dir, '.claude', 'skills', 'manual-skill', 'SKILL.md'))).toBe(true);
    expect(await exists(path.join(dir, '.claude', 'skills', 'manual-skill', 'scripts', 'run.sh'))).toBe(true);
  });

  it('catches and redacts 36-char AIza keys as well as masking CLI diff output', async () => {
    const google36 = 'AIzaSyDemo1234567890abcdefghij123456';
    const findings = scanMcpSecrets({
      servers: {
        google: {
          command: 'npx',
          args: ['-y', '@example/srv@1.0.0'],
          env: { GOOGLE: google36 },
        },
      },
    });
    expect(findings.length).toBe(1);
    expect(findings[0]?.rule).toBe('api-key-prefix');

    const redacted = redactSecretsInText(`"GOOGLE": "${google36}"`);
    expect(redacted).not.toContain(google36);
    expect(redacted).toContain('AIza****3456');

    // Verify CLI diff redacts MCP secrets in stdout
    const dir = await makeTempDir('dotai-cli-diff-');
    await fs.mkdir(path.join(dir, '.dotai', 'rules'), { recursive: true });
    await fs.writeFile(
      path.join(dir, '.dotai', 'config.json'),
      JSON.stringify({ targets: ['claude'], rulesDir: 'rules', skillsDir: 'skills', mcpFile: 'mcp.json' }),
      'utf8',
    );
    await fs.writeFile(
      path.join(dir, '.dotai', 'mcp.json'),
      JSON.stringify({
        servers: {
          google: { command: 'npx', args: ['-y', '@example/srv@1.0.0'], env: { GOOGLE: google36 } },
        },
      }),
      'utf8',
    );

    const cliPath = path.resolve(process.cwd(), 'dist', 'cli.js');
    // Only test CLI diff if dist/cli.js exists (build runs before or separately; run tsc in test setup or skip gracefully if not compiled yet)
    if (await exists(cliPath)) {
      const { stdout } = await execFileAsync(process.execPath, [cliPath, 'diff', '--dir', dir], {
        env: { ...process.env, NO_COLOR: '1' },
      });
      expect(stdout).not.toContain(google36);
      expect(stdout).toContain('AIza****3456');
    }
  });

  it('imports multiline TOML arrays and inline comments from .codex/config.toml', async () => {
    const dir = await makeTempDir();
    await fs.mkdir(path.join(dir, '.codex'), { recursive: true });
    await fs.writeFile(
      path.join(dir, '.codex', 'config.toml'),
      `[mcp_servers.multi]
command = "npx" # inline comment
args = [
  "-y", # yes
  "@pkg/tool@1.0.0",
  "val#1",
]
`,
      'utf8',
    );

    const res = await runImport({ rootDir: dir, sources: ['codex'] });
    expect(res.importedServers).toEqual(['multi']);

    const bundle = await loadSourceBundle(dir);
    expect(bundle.mcp.servers.multi).toEqual({
      command: 'npx',
      args: ['-y', '@pkg/tool@1.0.0', 'val#1'],
    });
  });

  it('handles UTF-8 BOM and clear errors in .dotai/lock.json and supports mcpServers alias in .dotai/mcp.json', async () => {
    const dir = await makeTempDir();
    await fs.mkdir(path.join(dir, '.dotai', 'rules'), { recursive: true });
    await fs.writeFile(
      path.join(dir, '.dotai', 'config.json'),
      JSON.stringify({ targets: ['claude'], rulesDir: 'rules', skillsDir: 'skills', mcpFile: 'mcp.json' }),
      'utf8',
    );
    await fs.writeFile(
      path.join(dir, '.dotai', 'mcp.json'),
      JSON.stringify({
        mcpServers: {
          fs: { command: 'node', args: ['-v'] },
        },
      }),
      'utf8',
    );

    const bundle = await loadSourceBundle(dir);
    expect(bundle.mcp.servers.fs).toEqual({ command: 'node', args: ['-v'] });

    await writeLockfile(bundle.dotaiDir, bundle);
    const lockPath = path.join(bundle.dotaiDir, 'lock.json');
    const lockRaw = await fs.readFile(lockPath, 'utf8');
    await fs.writeFile(lockPath, `\uFEFF${lockRaw}`, 'utf8');

    const lockWithBom = await readLockfile(bundle.dotaiDir);
    expect(lockWithBom?.mcpServers.fs).toBeDefined();

    await fs.writeFile(lockPath, '{ broken', 'utf8');
    await expect(readLockfile(bundle.dotaiDir)).rejects.toThrow(/lock\.json/);

    await fs.writeFile(lockPath, JSON.stringify({ lockVersion: 2 }), 'utf8');
    await expect(readLockfile(bundle.dotaiDir)).rejects.toThrow(/lock\.json/);
  });

  it('re-escapes newlines/tabs in frontmatter, masks --token= args, preserves skin-tone ZWJ emojis, and handles commas in TOML inline tables', async () => {
    // 1. Frontmatter newline/tab roundtrip
    const rawFm =
      '---\ndescription: "Quote \\"a\\" and backslash \\\\ and newline\\nhere\\tand\\ttab"\nalwaysApply: false\n---\n\nBody.\n';
    const parsed = parseRuleMarkdown(rawFm, 'fb');
    expect(parsed.description).toBe('Quote "a" and backslash \\ and newline\nhere\tand\ttab');
    const formatted = formatFrontmatter({
      description: parsed.description,
      globs: [],
      alwaysApply: false,
    });
    expect(formatted).toContain('\\nhere\\tand\\ttab"');
    expect(parseRuleMarkdown(`${formatted}\n\nBody.\n`, 'fb').description).toBe(parsed.description);

    // 2. Non-prefixed CLI --token= / --api-key= / --private-key= / X-Api-Key / ?api-key= detection & redaction
    const cliSecret = 'myCustomRawSecretToken9988';
    const cliRedacted = redactSecretsInText(
      `"--token=${cliSecret}" "--api-key=${cliSecret}" "--private-key=${cliSecret}" "X-Api-Key": "${cliSecret}" "https://mcp.example.com/sse?api-key=${cliSecret}"`,
    );
    expect(cliRedacted).not.toContain(cliSecret);
    expect(cliRedacted).toContain('--token=myCu****9988');
    expect(cliRedacted).toContain('--api-key=myCu****9988');
    expect(cliRedacted).toContain('--private-key=myCu****9988');
    expect(cliRedacted).toContain('"X-Api-Key": "myCu****9988"');
    expect(cliRedacted).toContain('api-key=myCu****9988');

    const hyphenFindings = scanMcpSecrets({
      servers: {
        cli_apikey: { command: 'npx', args: ['-y', 'pkg@1.0.0', `--api-key=${cliSecret}`] },
        cli_privkey: { command: 'npx', args: ['-y', 'pkg@1.0.0', `--private-key=${cliSecret}`] },
        http_xapikey: { url: 'https://mcp.example.com/sse', headers: { 'X-Api-Key': cliSecret } },
        http_query: { url: `https://mcp.example.com/sse?api-key=${cliSecret}` },
      },
    });
    expect(hyphenFindings.length).toBe(4);

    // 2b. Single-line heading sanitization in both combined markdown and cline adapter
    const fakeBundle = {
      rootDir: process.cwd(),
      dotaiDir: path.join(process.cwd(), '.dotai'),
      config: { targets: ['claude', 'cline'], rulesDir: 'rules', skillsDir: 'skills', mcpFile: 'mcp.json', ignoreFile: 'ignore' },
      rules: [{ slug: 'fm', filePath: 'fm.md', description: parsed.description, globs: [], alwaysApply: false, content: 'Body.' }],
      skills: [],
      mcp: { servers: {} },
      ignorePatterns: [],
    };
    const combinedOut = renderCombinedMarkdown('Instructions', fakeBundle.rules);
    expect(combinedOut).toContain('## Quote "a" and backslash \\ and newline here and tab\n');
    const clineOut = clineAdapter.generate(fakeBundle as never, 'project')[0]?.content ?? '';
    expect(clineOut).toContain('# Quote "a" and backslash \\ and newline here and tab\n');

    // 3. Skin-tone ZWJ emoji preservation (👩🏽‍💻)
    const emojiText = 'Dev: 👩🏽‍💻 and 👨🏿‍🔬';
    expect(scanHiddenUnicode(emojiText)).toEqual([]);
    const stripped = stripHiddenUnicode(emojiText);
    expect(stripped.removedCount).toBe(0);
    expect(stripped.cleaned).toBe(emojiText);

    // 4. Commas inside TOML inline table values
    const dir = await makeTempDir('dotai-toml-comma-');
    await fs.mkdir(path.join(dir, '.codex'), { recursive: true });
    await fs.writeFile(
      path.join(dir, '.codex', 'config.toml'),
      '[mcp_servers.win_tool]\ncommand = "node"\nenv = { A = "1,2", B = "x" }\n',
      'utf8',
    );
    await runImport({ rootDir: dir, sources: ['codex'] });
    const bundle = await loadSourceBundle(dir);
    expect(bundle.mcp.servers.win_tool).toEqual({
      command: 'node',
      args: [],
      env: { A: '1,2', B: 'x' },
    });
  });
});
