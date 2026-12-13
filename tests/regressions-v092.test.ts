import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runAudit } from '../src/commands/audit.js';
import { runImport } from '../src/commands/import.js';
import { runSync } from '../src/commands/sync.js';
import { startUiServer, type UiServerHandle } from '../src/commands/ui.js';
import { loadSourceBundle, slugifyFilename } from '../src/core/loader.js';

const tempDirs: string[] = [];
const activeServers: UiServerHandle[] = [];

async function makeTempDir(prefix = 'dotai-v092-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const srv of activeServers.splice(0)) {
    await srv.close();
  }
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('v0.9.2 client-review regressions', () => {
  it('handles UTF-8 BOM cleanly across import, loader, and sync on Windows', async () => {
    const dir = await makeTempDir();
    await fs.mkdir(path.join(dir, '.cursor', 'rules'), { recursive: true });

    const bomRule =
      '\uFEFF---\r\ndescription: "API rules"\r\nglobs: "src/**/*.ts"\r\nalwaysApply: false\r\n---\r\n\r\n- Keep handlers small.\r\n';
    await fs.writeFile(path.join(dir, '.cursor', 'rules', 'api.mdc'), bomRule, 'utf8');

    const bomMcp =
      '\uFEFF' +
      JSON.stringify({
        mcpServers: {
          fsdemo: {
            command: 'npx',
            args: ['-y', '@modelcontextprotocol/server-filesystem@1.0.0', '.'],
          },
        },
      });
    await fs.writeFile(path.join(dir, '.cursor', 'mcp.json'), bomMcp, 'utf8');

    const importRes = await runImport({ rootDir: dir });
    expect(importRes.importedRules).toContain('.dotai/rules/api.md');
    expect(importRes.importedServers).toContain('fsdemo');

    // Also verify BOM directly inside .dotai/ source files
    const dotaiRulePath = path.join(dir, '.dotai', 'rules', 'api.md');
    const savedRule = await fs.readFile(dotaiRulePath, 'utf8');
    expect(savedRule.match(/^---$/gm)?.length).toBe(2);
    expect(savedRule).toContain('alwaysApply: false');

    await fs.writeFile(dotaiRulePath, `\uFEFF${savedRule}`, 'utf8');
    const dotaiMcpPath = path.join(dir, '.dotai', 'mcp.json');
    const savedMcp = await fs.readFile(dotaiMcpPath, 'utf8');
    await fs.writeFile(dotaiMcpPath, `\uFEFF${savedMcp}`, 'utf8');

    const bundle = await loadSourceBundle(dir);
    expect(bundle.rules[0]?.alwaysApply).toBe(false);
    expect(bundle.rules[0]?.globs).toEqual(['src/**/*.ts']);
    expect(bundle.mcp.servers.fsdemo).toBeDefined();
  });

  it('throws instead of silently overwriting malformed .dotai/mcp.json during import', async () => {
    const dir = await makeTempDir();
    await fs.mkdir(path.join(dir, '.dotai', 'rules'), { recursive: true });
    await fs.writeFile(path.join(dir, '.dotai', 'mcp.json'), '{ broken ', 'utf8');
    await fs.writeFile(
      path.join(dir, '.mcp.json'),
      JSON.stringify({
        mcpServers: { extSrv: { command: 'node', args: ['-v'] } },
      }),
      'utf8',
    );

    await expect(runImport({ rootDir: dir })).rejects.toThrow(/Invalid JSON in \.dotai\/mcp\.json/);
    expect(await fs.readFile(path.join(dir, '.dotai', 'mcp.json'), 'utf8')).toBe('{ broken ');
  });

  it('normalizes accented filenames and disambiguates colliding rule/skill slugs', async () => {
    expect(slugifyFilename('áéí.md')).toBe('aei');
    expect(slugifyFilename('ñóú.md')).toBe('nou');

    const dir = await makeTempDir();
    await fs.mkdir(path.join(dir, '.dotai', 'rules'), { recursive: true });
    await fs.writeFile(path.join(dir, '.dotai', 'rules', 'áéí.md'), '- First accented rule.\n', 'utf8');
    await fs.writeFile(path.join(dir, '.dotai', 'rules', 'ñóú.md'), '- Second accented rule.\n', 'utf8');
    await fs.writeFile(path.join(dir, '.dotai', 'rules', 'foo bar.md'), '- Foo space.\n', 'utf8');
    await fs.writeFile(path.join(dir, '.dotai', 'rules', 'foo-bar.md'), '- Foo dash.\n', 'utf8');

    const bundle = await loadSourceBundle(dir);
    expect(bundle.rules.map((r) => r.slug)).toEqual(['aei', 'foo-bar', 'foo-bar-2', 'nou']);

    await runSync({ rootDir: dir, targets: ['cursor'] });
    const files = await fs.readdir(path.join(dir, '.cursor', 'rules'));
    expect(files.sort()).toEqual(['aei.mdc', 'foo-bar-2.mdc', 'foo-bar.mdc', 'nou.mdc']);
  });

  it('audits Windows backslash paths cleanly and flags unclosed frontmatter', async () => {
    const dir = await makeTempDir();
    await fs.mkdir(path.join(dir, '.dotai', 'rules'), { recursive: true });
    await fs.mkdir(path.join(dir, 'src', 'utils'), { recursive: true });
    await fs.writeFile(path.join(dir, 'src', 'utils', 'helper.ts'), 'export const x = 1;\n', 'utf8');

    await fs.writeFile(
      path.join(dir, '.dotai', 'rules', 'paths.md'),
      '---\ndescription: "Paths"\nalwaysApply: true\n---\n\n- Keep `src\\utils\\helper.ts` clean.\n- Never touch `src\\utils\\missing.ts`.\n',
      'utf8',
    );
    await fs.writeFile(
      path.join(dir, '.dotai', 'rules', 'broken-fm.md'),
      '---\ndescription: Missing closing delimiter\nalwaysApply: false\n\n- Rule body.\n',
      'utf8',
    );

    const auditRes = await runAudit({ rootDir: dir });
    const brokenPaths = auditRes.findings.filter((f) => f.code === 'broken-path');
    expect(brokenPaths.length).toBe(1);
    expect(brokenPaths[0]?.message).toContain('src/utils/missing.ts');

    const unclosed = auditRes.findings.filter((f) => f.code === 'unclosed-frontmatter');
    expect(unclosed.length).toBe(1);
    expect(unclosed[0]?.file).toBe('.dotai/rules/broken-fm.md');
  });

  it('imports MCP servers from .codex/config.toml in project and global scopes', async () => {
    const fakeHome = await makeTempDir('dotai-codex-');
    await fs.mkdir(path.join(fakeHome, '.codex'), { recursive: true });
    await fs.writeFile(
      path.join(fakeHome, '.codex', 'config.toml'),
      `[mcp_servers.local_docs]\ncommand = "npx"\nargs = ["-y", "@example/docs@1.0.0"]\n\n[mcp_servers.local_docs.env]\nDOCS_ENV = "prod"\n\n[mcp_servers.remote_api]\nurl = "https://mcp.example.com/sse"\nhttp_headers = { Authorization = "Bearer \${API_TOKEN}" }\n`,
      'utf8',
    );

    const res = await runImport({ rootDir: fakeHome, scope: 'global', sources: ['codex'] });
    expect(res.importedServers).toEqual(['local_docs', 'remote_api']);

    const bundle = await loadSourceBundle(fakeHome);
    expect(bundle.mcp.servers.local_docs).toEqual({
      command: 'npx',
      args: ['-y', '@example/docs@1.0.0'],
      env: { DOCS_ENV: 'prod' },
    });
    expect(bundle.mcp.servers.remote_api).toEqual({
      url: 'https://mcp.example.com/sse',
      headers: { Authorization: 'Bearer ${API_TOKEN}' },
    });
  });

  it('redacts secrets in /api/diff and supports /api/mcp/save with validation & CSRF', async () => {
    const projectDir = await makeTempDir('dotai-ui-sec-proj-');
    const globalDir = await makeTempDir('dotai-ui-sec-glob-');
    await fs.mkdir(path.join(projectDir, '.dotai', 'rules'), { recursive: true });
    await fs.writeFile(
      path.join(projectDir, '.dotai', 'config.json'),
      JSON.stringify({ targets: ['claude'], rulesDir: 'rules', skillsDir: 'skills', mcpFile: 'mcp.json' }),
      'utf8',
    );
    await fs.writeFile(path.join(projectDir, '.dotai', 'rules', 'general.md'), '- Hello.\n', 'utf8');

    const rawSecret = 'ghp_1234567890abcdefghij123456demo';
    await fs.writeFile(
      path.join(projectDir, '.dotai', 'mcp.json'),
      JSON.stringify({
        servers: {
          github: {
            command: 'npx',
            args: ['-y', '@modelcontextprotocol/server-github@1.0.0'],
            env: { GITHUB_TOKEN: rawSecret },
          },
        },
      }),
      'utf8',
    );

    const handle = await startUiServer({
      projectDir,
      globalDir,
      port: 0,
      defaultScope: 'project',
      open: false,
      version: '0.9.2',
    });
    activeServers.push(handle);

    const diffRes = await fetch(`${handle.url}/api/diff?scope=project`);
    expect(diffRes.status).toBe(200);
    const diffText = await diffRes.text();
    expect(diffText).not.toContain(rawSecret);
    expect(diffText).toContain('ghp_****demo');

    // Missing CSRF token
    const noCsrfRes = await fetch(`${handle.url}/api/mcp/save`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scope: 'project', serverName: 'github', config: { command: 'npx', args: [] } }),
    });
    expect(noCsrfRes.status).toBe(403);

    // Reject saving literal **** masked secret
    const maskedSaveRes = await fetch(`${handle.url}/api/mcp/save`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-dotai-token': handle.csrfToken },
      body: JSON.stringify({
        scope: 'project',
        serverName: 'github',
        config: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-github@1.0.0'], env: { GITHUB_TOKEN: 'ghp_****demo' } },
      }),
    });
    expect(maskedSaveRes.status).toBe(400);

    // Valid replacement with ${GITHUB_TOKEN} succeeds
    const validSaveRes = await fetch(`${handle.url}/api/mcp/save`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-dotai-token': handle.csrfToken },
      body: JSON.stringify({
        scope: 'project',
        serverName: 'github',
        config: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-github@1.0.0'], env: { GITHUB_TOKEN: '${GITHUB_TOKEN}' } },
      }),
    });
    expect(validSaveRes.status).toBe(200);

    const updatedMcp = JSON.parse(await fs.readFile(path.join(projectDir, '.dotai', 'mcp.json'), 'utf8'));
    expect(updatedMcp.servers.github.env.GITHUB_TOKEN).toBe('${GITHUB_TOKEN}');
  });
});
