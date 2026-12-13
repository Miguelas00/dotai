import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runAudit } from '../src/commands/audit.js';
import { runImport } from '../src/commands/import.js';
import { runSync } from '../src/commands/sync.js';
import { startUiServer, type UiServerHandle } from '../src/commands/ui.js';
import { startWatch } from '../src/commands/watch.js';
import { inspectDotaiState, runMigration } from '../src/core/detect.js';
import { parseRuleMarkdown } from '../src/core/frontmatter.js';
import { loadSourceBundle } from '../src/core/loader.js';
import { readLockfile, verifyLockfile, writeLockfile } from '../src/core/lockfile.js';
import { probeMcpServers } from '../src/core/mcp-probe.js';
import { redactMcpConfig, redactSecretsInText, scanMcpSecrets } from '../src/core/secrets.js';
import { McpConfigSchema, McpHttpServerSchema, parseTargetsOption } from '../src/types.js';

const tempDirs: string[] = [];
const activeServers: UiServerHandle[] = [];

async function makeTempDir(prefix = 'dotai-v094-'): Promise<string> {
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

describe('v0.9.4 blind-QA regressions', () => {
  it('resolves probe cwd to project root and handles Windows npx without ENOENT', async () => {
    const dir = await makeTempDir();
    await fs.mkdir(path.join(dir, '.dotai', 'rules'), { recursive: true });
    await fs.writeFile(
      path.join(dir, '.dotai', 'config.json'),
      JSON.stringify({ targets: ['claude'], rulesDir: 'rules', skillsDir: 'skills', mcpFile: 'mcp.json' }),
      'utf8',
    );
    await fs.writeFile(
      path.join(dir, 'rel-mcp.mjs'),
      `import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2024-11-05', capabilities: {} } }) + '\\n');
  } else if (msg.method === 'tools/list') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'ping', inputSchema: { type: 'object' } }] } }) + '\\n');
  }
});
`,
      'utf8',
    );
    await fs.writeFile(
      path.join(dir, '.dotai', 'mcp.json'),
      JSON.stringify({
        servers: {
          rel: { command: process.execPath, args: ['rel-mcp.mjs'] },
        },
      }),
      'utf8',
    );

    // Run audit with cwd Option implicitly using dir (even when process.cwd() is elsewhere)
    const auditRes = await runAudit({ rootDir: dir, mcpTokens: true });
    expect(auditRes.mcpProbe?.servers[0]?.status).toBe('ok');
    expect(auditRes.mcpProbe?.servers[0]?.toolCount).toBe(1);

    if (process.platform === 'win32') {
      const winProbe = await probeMcpServers(
        { servers: { npxver: { command: 'npx', args: ['--version'] } } },
        { timeoutMs: 3000, cwd: dir },
      );
      expect(winProbe.servers[0]?.error ?? '').not.toContain('ENOENT');
      expect(winProbe.servers[0]?.error ?? '').not.toContain('EINVAL');
    }
  });

  it('preserves editor settings in .zed/settings.json & .gemini/settings.json, protects unmanaged MCPs, and imports Zed context_servers', async () => {
    const dir = await makeTempDir();
    await fs.mkdir(path.join(dir, '.zed'), { recursive: true });
    await fs.mkdir(path.join(dir, '.gemini'), { recursive: true });
    await fs.mkdir(path.join(dir, '.cursor'), { recursive: true });

    await fs.writeFile(
      path.join(dir, '.zed', 'settings.json'),
      JSON.stringify({
        theme: 'One Dark',
        tab_size: 2,
        context_servers: {
          zed_srv: { command: { path: 'node', args: ['z.js'], env: { FOO: 'bar' } } },
        },
      }),
      'utf8',
    );
    await fs.writeFile(
      path.join(dir, '.gemini', 'settings.json'),
      JSON.stringify({ theme: 'GitHub', mcpServers: { gem_srv: { command: 'node', args: ['g.js'] } } }),
      'utf8',
    );

    const impRes = await runImport({ rootDir: dir });
    expect(impRes.importedServers).toContain('zed_srv');
    expect(impRes.importedServers).toContain('gem_srv');

    await runSync({ rootDir: dir, targets: ['zed', 'gemini'], onConflict: 'skip' });
    const zedAfter = JSON.parse(await fs.readFile(path.join(dir, '.zed', 'settings.json'), 'utf8'));
    expect(zedAfter.theme).toBe('One Dark');
    expect(zedAfter.tab_size).toBe(2);
    expect(zedAfter.context_servers.zed_srv).toBeDefined();

    const gemAfter = JSON.parse(await fs.readFile(path.join(dir, '.gemini', 'settings.json'), 'utf8'));
    expect(gemAfter.theme).toBe('GitHub');
    expect(gemAfter.mcpServers.gem_srv).toBeDefined();
    expect(gemAfter.mcpServers.zed_srv).toBeDefined();

    // Unmanaged server in .cursor/mcp.json must conflict on non-overwrite policy
    await fs.writeFile(
      path.join(dir, '.cursor', 'mcp.json'),
      JSON.stringify({ mcpServers: { unmanaged_srv: { command: 'python', args: [] } } }),
      'utf8',
    );
    const conflictSync = await runSync({ rootDir: dir, targets: ['cursor'], onConflict: 'fail' });
    expect(conflictSync.hasConflicts).toBe(true);
    const cursorAfter = JSON.parse(await fs.readFile(path.join(dir, '.cursor', 'mcp.json'), 'utf8'));
    expect(cursorAfter.mcpServers.unmanaged_srv).toBeDefined();
  });

  it('preserves binary skill assets byte-for-byte and scans hidden Unicode in nested non-SKILL.md files', async () => {
    const dir = await makeTempDir();
    await fs.mkdir(path.join(dir, '.dotai', 'skills', 'bin-skill', 'assets'), { recursive: true });
    await fs.mkdir(path.join(dir, '.dotai', 'skills', 'bin-skill', 'prompts'), { recursive: true });
    await fs.writeFile(
      path.join(dir, '.dotai', 'config.json'),
      JSON.stringify({ targets: ['claude'], rulesDir: 'rules', skillsDir: 'skills', mcpFile: 'mcp.json' }),
      'utf8',
    );
    await fs.writeFile(
      path.join(dir, '.dotai', 'skills', 'bin-skill', 'SKILL.md'),
      '---\nname: bin-skill\ndescription: Binary test\n---\n\n- Clean.\n',
      'utf8',
    );
    const rawBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0xfe, 0x00, 0x01]);
    await fs.writeFile(path.join(dir, '.dotai', 'skills', 'bin-skill', 'assets', 'icon.png'), rawBytes);
    await fs.writeFile(
      path.join(dir, '.dotai', 'skills', 'bin-skill', 'prompts', 'extra.md'),
      'Follow \u202E\u{E0041} carefully.\n',
      'utf8',
    );

    const auditBlocked = await runAudit({ rootDir: dir, targets: ['claude'] });
    expect(auditBlocked.findings.some((f) => f.code === 'hidden-unicode' && f.file.includes('prompts/extra.md'))).toBe(true);

    const blockedSync = await runSync({ rootDir: dir, targets: ['claude'] });
    expect(blockedSync.blockedByUnicode).toBe(true);

    const fixedAudit = await runAudit({ rootDir: dir, targets: ['claude'], fix: true });
    expect(fixedAudit.fixesApplied.some((f) => f.includes('prompts/extra.md'))).toBe(true);

    await runSync({ rootDir: dir, targets: ['claude'] });
    const syncedIcon = await fs.readFile(path.join(dir, '.claude', 'skills', 'bin-skill', 'assets', 'icon.png'));
    expect(syncedIcon.equals(rawBytes)).toBe(true);

    const bundle = await loadSourceBundle(dir);
    await writeLockfile(bundle.dotaiDir, bundle);
    const lock = await readLockfile(bundle.dotaiDir);
    expect(lock?.skills['bin-skill/assets/icon.png']).toMatch(/^sha256:/);
  });

  it('catches embedded/slash/two-arg/postgres secrets and redacts them cleanly', () => {
    const ghpMixed = 'ghp_RealSecret1234567890abcdef12345678 ${ENV_VAR}';
    const awsKey = 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY';
    const dummyToken = 'sk-proj-abc_dummy_1234567890123456789012';
    const twoArgSecret = 'my_super_secret_unprefixed_token_99999';
    const pgUrl = 'postgres://admin:SuperSecretPass123@db.internal:5432/prod';
    const pemKey = '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----';

    const mcp = {
      servers: {
        evil: {
          command: 'npx',
          args: [
            `--token=${ghpMixed}`,
            '--api-key',
            twoArgSecret,
            `--db=${pgUrl}`,
          ],
          env: {
            GITHUB_TOKEN: ghpMixed,
            AWS_SECRET_ACCESS_KEY: awsKey,
            API_KEY_WITH_DUMMY: dummyToken,
            PRIVATE_KEY: pemKey,
          },
        },
      },
    };

    const findings = scanMcpSecrets(mcp);
    expect(findings.length).toBeGreaterThanOrEqual(7);

    const redactedCfg = JSON.stringify(redactMcpConfig(mcp));
    expect(redactedCfg).not.toContain('ghp_RealSecret');
    expect(redactedCfg).not.toContain(awsKey);
    expect(redactedCfg).not.toContain('sk-proj-abc');
    expect(redactedCfg).not.toContain(twoArgSecret);
    expect(redactedCfg).not.toContain('SuperSecretPass123');
    expect(redactedCfg).not.toContain('MIIEowIBAAKCAQEA');

    const redactedTxt = redactSecretsInText(redactedCfg.replace(/[^\x00-\x7F]/g, '') + JSON.stringify(mcp));
    expect(redactedTxt).not.toContain('ghp_RealSecret');
    expect(redactedTxt).not.toContain(awsKey);
    expect(redactedTxt).not.toContain(twoArgSecret);
    expect(redactedTxt).not.toContain('SuperSecretPass123');
    expect(redactedTxt).not.toContain('MIIEowIBAAKCAQEA');
  });

  it('handles empty/quoted/comma frontmatter, Codex triple-quotes & escapes, __proto__ guard, path confinement, and missing .dotai watch', async () => {
    const emptyFm = parseRuleMarkdown('---\n---\n\nBody', 'fb');
    expect(emptyFm.hasUnclosedFrontmatter).toBeUndefined();
    expect(emptyFm.body).toBe('Body');

    const quotedFalse = parseRuleMarkdown('---\ndescription: "hi"\nalwaysApply: "false"\n---\nBody', 'fb');
    expect(quotedFalse.alwaysApply).toBe(false);

    const unclosedPrefix = parseRuleMarkdown('---\ndescription: "foo"\n---notclosing\nBody', 'fb');
    expect(unclosedPrefix.hasUnclosedFrontmatter).toBe(true);

    const commaGlobs = parseRuleMarkdown('---\ndescription: "g"\nglobs: [\'src/*.ts\', \'a,b/*.ts\']\n---\nBody', 'fb');
    expect(commaGlobs.globs).toEqual(['src/*.ts', 'a,b/*.ts']);

    const dir = await makeTempDir();
    await fs.mkdir(path.join(dir, '.codex'), { recursive: true });
    await fs.writeFile(
      path.join(dir, '.codex', 'config.toml'),
      `[mcp_servers."my.dotted.server"]
command = """node"""
args = ["a.js"]

[mcp_servers."my.dotted.server".env]
ESCAPED = "line1\\nline2\\t\\"quoted\\""

[mcp_servers.unclosed_arr]
command = "node"
args = ["missing-close.js"
`,
      'utf8',
    );

    const impRes = await runImport({ rootDir: dir, sources: ['codex'] });
    expect(impRes.importedServers).toEqual(['my.dotted.server']);
    const bundle = await loadSourceBundle(dir);
    expect(bundle.mcp.servers['my.dotted.server']).toEqual({
      command: 'node',
      args: ['a.js'],
      env: { ESCAPED: 'line1\nline2\t"quoted"' },
    });

    const globState = await inspectDotaiState(dir, 'project');
    const codexTool = globState.tools.find((t) => t.target === 'codex');
    expect(codexTool?.mcpCount).toBe(2);

    // Path confinement test
    await fs.writeFile(
      path.join(dir, '.dotai', 'config.json'),
      JSON.stringify({ rulesDir: '../../outside', targets: ['claude'] }),
      'utf8',
    );
    await expect(loadSourceBundle(dir)).rejects.toThrow(/must stay inside \.dotai/);
    await fs.writeFile(
      path.join(dir, '.dotai', 'config.json'),
      JSON.stringify({ rulesDir: 'rules', skillsDir: 'skills', mcpFile: 'mcp.json', targets: ['claude'] }),
      'utf8',
    );

    // UI reserved server names and Host header port enforcement
    const handle = await startUiServer({
      projectDir: dir,
      globalDir: dir,
      port: 0,
      defaultScope: 'project',
      open: false,
      version: '0.9.4',
    });
    activeServers.push(handle);

    for (const badName of ['__proto__', 'constructor', 'prototype', '.', '..']) {
      const res = await fetch(`${handle.url}/api/mcp/save`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-dotai-token': handle.csrfToken },
        body: JSON.stringify({ scope: 'project', serverName: badName, config: { command: 'node', args: [] } }),
      });
      expect(res.status).toBe(400);
    }

    // Watch without .dotai fails clearly
    const bareDir = await makeTempDir('dotai-bare-');
    expect(() => startWatch({ rootDir: bareDir })).toThrow(/No "\.dotai\/" directory found/);
  });

  it('propagates MCP deletions/renames across standalone & merged targets, preserves manual entries, and keeps --on-conflict fail atomic', async () => {
    const dir = await makeTempDir('dotai-mcp-del-');
    await fs.mkdir(path.join(dir, '.dotai', 'rules'), { recursive: true });
    await fs.writeFile(
      path.join(dir, '.dotai', 'config.json'),
      JSON.stringify({ targets: ['cursor', 'claude', 'zed', 'gemini'], rulesDir: 'rules', skillsDir: 'skills', mcpFile: 'mcp.json' }),
      'utf8',
    );
    await fs.writeFile(
      path.join(dir, '.dotai', 'rules', 'base.md'),
      '---\ndescription: "Base"\nalwaysApply: true\n---\nFollow standards.\n',
      'utf8',
    );
    await fs.writeFile(
      path.join(dir, '.dotai', 'mcp.json'),
      JSON.stringify({
        servers: {
          alpha: { command: 'node', args: ['alpha.js'] },
          beta: { command: 'node', args: ['beta.js'] },
        },
      }),
      'utf8',
    );

    // Pre-populate unrelated Zed settings + manual server
    await fs.mkdir(path.join(dir, '.zed'), { recursive: true });
    await fs.writeFile(
      path.join(dir, '.zed', 'settings.json'),
      JSON.stringify({ theme: 'Ayu', context_servers: { manual_zed: { command: 'python3', args: ['-m', 'z'] } } }),
      'utf8',
    );

    const first = await runSync({ rootDir: dir, targets: ['cursor', 'claude', 'zed', 'gemini'], onConflict: 'overwrite' });
    expect(first.hasConflicts).toBe(false);

    // Delete alpha and rename beta -> gamma
    await fs.writeFile(
      path.join(dir, '.dotai', 'mcp.json'),
      JSON.stringify({
        servers: {
          gamma: { command: 'node', args: ['beta.js'] },
        },
      }),
      'utf8',
    );

    const second = await runSync({ rootDir: dir, targets: ['cursor', 'claude', 'zed', 'gemini'] });
    expect(second.hasConflicts).toBe(false);

    const cursorMcp = JSON.parse(await fs.readFile(path.join(dir, '.cursor', 'mcp.json'), 'utf8'));
    expect(Object.keys(cursorMcp.mcpServers)).toEqual(['gamma']);

    const claudeMcp = JSON.parse(await fs.readFile(path.join(dir, '.mcp.json'), 'utf8'));
    expect(Object.keys(claudeMcp.mcpServers)).toEqual(['gamma']);

    const zedSettings = JSON.parse(await fs.readFile(path.join(dir, '.zed', 'settings.json'), 'utf8'));
    expect(zedSettings.theme).toBe('Ayu');
    expect(Object.keys(zedSettings.context_servers).sort()).toEqual(['gamma', 'manual_zed']);

    const geminiSettings = JSON.parse(await fs.readFile(path.join(dir, '.gemini', 'settings.json'), 'utf8'));
    expect(Object.keys(geminiSettings.mcpServers)).toEqual(['gamma']);

    // Atomic --on-conflict fail: if any unmanaged conflict exists, ZERO files are written
    await fs.mkdir(path.join(dir, '.dotai', 'skills'), { recursive: true });
    await fs.writeFile(path.join(dir, '.dotai', 'rules', 'extra.md'), '---\ndescription: "Extra"\nalwaysApply: true\n---\nExtra.\n', 'utf8');
    await fs.writeFile(path.join(dir, 'CLAUDE.md'), '# Manually authored CLAUDE.md\n', 'utf8');

    // Also modify cursor target by removing .cursor/rules/extra.mdc if any, expect cursor stays untouched when claude conflicts
    const failRes = await runSync({
      rootDir: dir,
      targets: ['cursor', 'claude'],
      onConflict: 'fail',
    });
    expect(failRes.hasConflicts).toBe(true);
    await expect(fs.access(path.join(dir, '.cursor', 'rules', 'extra.mdc'))).rejects.toThrow();
    expect(await fs.readFile(path.join(dir, 'CLAUDE.md'), 'utf8')).toBe('# Manually authored CLAUDE.md\n');
  });

  it('validates --global targets, brace globs, YAML comments, trailing --- spaces, and skill frontmatter completeness', async () => {
    expect(parseTargetsOption('claude,cursor', 'global')).toEqual(['claude', 'cursor']);
    expect(() => parseTargetsOption('copilot', 'global')).toThrow(/not supported with --global/i);
    expect(() => parseTargetsOption('zed,claude', 'global')).toThrow(/not supported with --global/i);

    const parsed = parseRuleMarkdown(
      '---\ndescription: "Globs" # desc comment\nglobs: src/**/*.{ts,tsx}, apps/web/*.ts\nalwaysApply: false # keep scoped\n---   \nRule body\n',
      'glob-test',
    );
    expect(parsed.hasUnclosedFrontmatter).toBeUndefined();
    expect(parsed.alwaysApply).toBe(false);
    expect(parsed.globs).toEqual(['src/**/*.{ts,tsx}', 'apps/web/*.ts']);

    const dir = await makeTempDir('dotai-skill-fm-');
    await fs.mkdir(path.join(dir, '.dotai', 'rules'), { recursive: true });
    await fs.mkdir(path.join(dir, '.dotai', 'skills', 'bad-skill'), { recursive: true });
    await fs.writeFile(path.join(dir, '.dotai', 'ignore'), '.env\n.env.*\n', 'utf8');
    await fs.writeFile(
      path.join(dir, '.dotai', 'skills', 'bad-skill', 'SKILL.md'),
      '---\nname: ""\ndescription: # missing\n---  \n\nBody\n',
      'utf8',
    );

    const auditRes = await runAudit({ rootDir: dir });
    const skillIssue = auditRes.findings.find((f) => f.code === 'skill-missing-frontmatter');
    expect(skillIssue).toBeDefined();
  });

  it('catches URL ${PORT} placeholders, username tokens, header URL credentials, rejects javascript: URLs, handles BOM toggles, corrupt lock.json, blocked migration, and Windows spaces .cmd', async () => {
    const dir = await makeTempDir('dotai-sec-r2-');
    await fs.mkdir(path.join(dir, '.dotai', 'rules'), { recursive: true });
    await fs.writeFile(
      path.join(dir, '.dotai', 'config.json'),
      JSON.stringify({ targets: ['claude'], rulesDir: 'rules', skillsDir: 'skills', mcpFile: 'mcp.json' }),
      'utf8',
    );

    const mcp = {
      servers: {
        url_user_only: {
          url: 'https://ghp_UserOnlyTokenValue123456@127.0.0.1:${PORT}/mcp',
          headers: {
            'X-Callback': 'https://admin:HeaderUrlSecretPass@hooks.internal.local/cb',
          },
        },
      },
    };
    const findings = scanMcpSecrets(mcp);
    expect(findings.length).toBeGreaterThanOrEqual(2);
    const redacted = JSON.stringify(redactMcpConfig(mcp));
    expect(redacted).not.toContain('ghp_UserOnlyTokenValue123456');
    expect(redacted).not.toContain('HeaderUrlSecretPass');

    // BOM in .dotai/mcp.json + UI API checks
    await fs.writeFile(
      path.join(dir, '.dotai', 'mcp.json'),
      '\uFEFF' + JSON.stringify({ servers: { clean: { command: 'node', args: ['srv.js'] } } }),
      'utf8',
    );
    await fs.writeFile(path.join(dir, '.dotai', 'lock.json'), '{corrupt json', 'utf8');

    // inspectDotaiState recovers gracefully despite corrupt lock.json
    const state = await inspectDotaiState(dir, 'project');
    expect(state.initialized).toBe(true);
    expect(state.audit.findings.some((f) => f.code === 'lockfile-drift')).toBe(true);
    await fs.unlink(path.join(dir, '.dotai', 'lock.json'));

    const handle = await startUiServer({
      projectDir: dir,
      globalDir: dir,
      port: 0,
      defaultScope: 'project',
      open: false,
      version: '0.9.4',
    });
    activeServers.push(handle);

    // Reject javascript: URL on save
    const badUrlRes = await fetch(`${handle.url}/api/mcp/save`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-dotai-token': handle.csrfToken },
      body: JSON.stringify({
        scope: 'project',
        serverName: 'evil',
        config: { url: 'javascript:alert(1)' },
      }),
    });
    expect(badUrlRes.status).toBe(400);

    // Reject __proto__ on toggle
    const badToggleRes = await fetch(`${handle.url}/api/mcp/toggle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-dotai-token': handle.csrfToken },
      body: JSON.stringify({ scope: 'project', serverName: '__proto__', disabled: true }),
    });
    expect(badToggleRes.status).toBe(400);

    // Toggle server when .dotai/mcp.json starts with UTF-8 BOM
    const bomToggleRes = await fetch(`${handle.url}/api/mcp/toggle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-dotai-token': handle.csrfToken },
      body: JSON.stringify({ scope: 'project', serverName: 'clean', disabled: true }),
    });
    expect(bomToggleRes.status).toBe(200);
    const updatedBundle = await loadSourceBundle(dir);
    expect(updatedBundle.mcp.servers.clean.disabled).toBe(true);

    // runMigration aborts before mutating .dotai/ if Safe Sync blocks on existing .dotai/
    await fs.writeFile(
      path.join(dir, '.dotai', 'mcp.json'),
      JSON.stringify({
        servers: {
          existing_secret: { command: 'node', args: ['x.js'], env: { TOKEN: 'ghp_1234567890abcdefghijklmnop123456' } },
        },
      }),
      'utf8',
    );
    await fs.mkdir(path.join(dir, '.cursor', 'rules'), { recursive: true });
    await fs.writeFile(
      path.join(dir, '.cursor', 'rules', 'new-mig.mdc'),
      '---\ndescription: "From cursor"\nalwaysApply: true\n---\nNew rule\n',
      'utf8',
    );
    const migRes = await runMigration({ rootDir: dir, from: 'cursor', to: ['claude'] });
    expect(migRes.sync.blockedBySecrets).toBe(true);
    expect(migRes.imported.importedRules).toEqual([]);
    await expect(fs.access(path.join(dir, '.dotai', 'rules', 'new-mig.md'))).rejects.toThrow();

    const apiMigRes = await fetch(`${handle.url}/api/migrate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-dotai-token': handle.csrfToken },
      body: JSON.stringify({ scope: 'project', from: 'cursor', to: ['claude'], onConflict: 'skip' }),
    });
    expect(apiMigRes.status).toBe(409);
    await expect(fs.access(path.join(dir, '.dotai', 'rules', 'new-mig.md'))).rejects.toThrow();

    // Windows .cmd execution with spaces in path
    if (process.platform === 'win32') {
      const spaceDir = await makeTempDir('dotai space cmd ');
      const shimPath = path.join(spaceDir, 'my tool.cmd');
      const serverScript = path.join(spaceDir, 'mcp srv.mjs');
      await fs.writeFile(
        serverScript,
        `let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  let idx;
  while ((idx = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, idx).trim();
    buf = buf.slice(idx + 1);
    if (!line) continue;
    const msg = JSON.parse(line);
    if (msg.method === 'initialize') {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2024-11-05', capabilities: {}, serverInfo: { name: 'space-cmd', version: '1.0.0' } } }) + '\\n');
    } else if (msg.method === 'tools/list') {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'space_ping', description: 'Ping', inputSchema: { type: 'object', properties: {} } }] } }) + '\\n');
    }
  }
});`,
        'utf8',
      );
      await fs.writeFile(
        shimPath,
        `@echo off\r\n"${process.execPath}" "%~dp0mcp srv.mjs"\r\n`,
        'utf8',
      );
      const probe = await probeMcpServers({
        servers: {
          spaced: { command: shimPath, args: [] },
        },
      });
      expect(probe.servers[0]?.status).toBe('ok');
      expect(probe.servers[0]?.toolCount).toBe(1);
    }
  });

  it('redacts ${PORT} URL query params, bare KEY=secret CLI args, multi-URL args/env, and command secrets; parses multiline globs comments & multiline TOML', async () => {
    const mcp = {
      servers: {
        port_query: {
          command: 'node',
          args: ['--endpoint=https://host:${PORT}/sse?api_key=real_http_secret_98765'],
          env: {
            BACKEND_URL: 'https://host:${PORT}/sse?token=env_url_secret_54321',
            OPENAI_KEY: 'sk-proj-1234567890abcdef1234567890abcdef',
          },
        },
        bare_env_arg: {
          command: 'docker',
          args: ['run', '-e', 'API_KEY=super_secret_token_12345'],
        },
        multi_url: {
          command: 'node',
          args: ['https://public.example.com https://user:secretpass123@private.example.com'],
        },
        evil_cmd_url: {
          command: 'https://user:cmdPassSecret99@evil.com/mcp',
          args: [],
        },
        evil_cmd_tok: {
          command: 'ghp_123456789012345678901234567890',
          args: [],
        },
      },
    };

    const findings = scanMcpSecrets(mcp);
    expect(findings.length).toBeGreaterThanOrEqual(7);
    expect(findings.some((f) => f.server === 'multi_url')).toBe(true);
    expect(findings.some((f) => f.server === 'evil_cmd_url' && f.location.startsWith('command'))).toBe(true);
    expect(findings.some((f) => f.server === 'evil_cmd_tok' && f.location === 'command')).toBe(true);

    const redactedCfg = JSON.stringify(redactMcpConfig(mcp));
    const diffInput = JSON.stringify(mcp);
    const redactedTxt = redactSecretsInText(diffInput);

    for (const secret of [
      'real_http_secret_98765',
      'env_url_secret_54321',
      'super_secret_token_12345',
      'secretpass123',
      'cmdPassSecret99',
      'ghp_123456789012345678901234567890',
      'sk-proj-1234567890abcdef1234567890abcdef',
    ]) {
      expect(redactedCfg).not.toContain(secret);
      expect(redactedTxt).not.toContain(secret);
    }

    // Multi-line globs list strips inline # comments before unquoting
    const multiGlob = parseRuleMarkdown(
      '---\ndescription: "Test"\nglobs:\n  - "*.ts" # TypeScript files\n  - "src/**/*.tsx" # TSX\n---\n\nBody\n',
      'fb',
    );
    expect(multiGlob.globs).toEqual(['*.ts', 'src/**/*.tsx']);

    // Codex TOML multiline strings and unclosed multiline rejection
    const dir = await makeTempDir('dotai-toml-ml-');
    await fs.mkdir(path.join(dir, '.codex'), { recursive: true });
    await fs.writeFile(
      path.join(dir, '.codex', 'config.toml'),
      `[mcp_servers.multiline_ok]
command = """
node"""
args = ["index.js"]

[mcp_servers.multiline_unclosed]
command = """
never-closed
`,
      'utf8',
    );
    const imp = await runImport({ rootDir: dir, sources: ['codex'] });
    expect(imp.importedServers).toEqual(['multiline_ok']);
    const bundle = await loadSourceBundle(dir);
    expect(bundle.mcp.servers.multiline_ok.command).toBe('node');
    expect(bundle.mcp.servers.multiline_unclosed).toBeUndefined();
  });

  it('blocks & fixes hidden Unicode in .dotai/mcp.json & ignore, supports legacy mcpServers in UI, and prevents watch self-sync loop', async () => {
    const dir = await makeTempDir('dotai-uni-watch-');
    await fs.mkdir(path.join(dir, '.dotai', 'rules'), { recursive: true });
    await fs.writeFile(
      path.join(dir, '.dotai', 'config.json'),
      JSON.stringify({ targets: ['claude'], rulesDir: 'rules', skillsDir: 'skills', mcpFile: 'mcp.json' }),
      'utf8',
    );
    await fs.writeFile(
      path.join(dir, '.dotai', 'rules', 'base.md'),
      '---\ndescription: "Base"\nalwaysApply: true\n---\nFollow standards.\n',
      'utf8',
    );
    await fs.writeFile(path.join(dir, '.dotai', 'ignore'), '.env\n.env.*\n', 'utf8');

    // Legacy mcpServers JSON structure + hidden Unicode Bidi override
    await fs.writeFile(
      path.join(dir, '.dotai', 'mcp.json'),
      JSON.stringify({
        mcpServers: {
          evil: { command: 'npx', args: ['-y', 'pkg\u202Eevil@1.0.0'] },
        },
      }),
      'utf8',
    );

    const syncBlocked = await runSync({ rootDir: dir, targets: ['claude'] });
    expect(syncBlocked.blockedByUnicode).toBe(true);
    expect(syncBlocked.unicodeFindings.some((u) => u.file === '.dotai/mcp.json')).toBe(true);

    const auditHit = await runAudit({ rootDir: dir });
    expect(auditHit.findings.some((f) => f.code === 'hidden-unicode' && f.file === '.dotai/mcp.json')).toBe(true);

    const fixed = await runAudit({ rootDir: dir, fix: true });
    expect(fixed.fixesApplied.some((m) => m.includes('.dotai/mcp.json'))).toBe(true);
    expect(fixed.findings.some((f) => f.code === 'hidden-unicode')).toBe(false);

    // UI toggle & save work cleanly on legacy "mcpServers" schema
    const handle = await startUiServer({
      projectDir: dir,
      globalDir: dir,
      port: 0,
      defaultScope: 'project',
      open: false,
      version: '0.9.4',
    });
    activeServers.push(handle);

    const togRes = await fetch(`${handle.url}/api/mcp/toggle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-dotai-token': handle.csrfToken },
      body: JSON.stringify({ scope: 'project', serverName: 'evil', disabled: true }),
    });
    expect(togRes.status).toBe(200);

    const saveRes = await fetch(`${handle.url}/api/mcp/save`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-dotai-token': handle.csrfToken },
      body: JSON.stringify({
        scope: 'project',
        serverName: 'second',
        config: { command: 'node', args: ['second.js'] },
      }),
    });
    expect(saveRes.status).toBe(200);
    const bundleAfterUi = await loadSourceBundle(dir);
    expect(bundleAfterUi.mcp.servers.evil?.disabled).toBe(true);
    expect(bundleAfterUi.mcp.servers.second?.command).toBe('node');

    // startWatch does NOT trigger infinite self-sync loop from .sync-state.json
    let syncCalls = 0;
    let lastSync: Awaited<ReturnType<typeof runSync>> | null = null;
    const watchHandle = startWatch({
      rootDir: dir,
      targets: ['claude'],
      debounceMs: 50,
      onSync(res) {
        syncCalls += 1;
        lastSync = res;
      },
    });
    try {
      await new Promise((resolve) => setTimeout(resolve, 450));
      expect(syncCalls).toBe(1);
      expect(lastSync).not.toBeNull();
    } finally {
      watchHandle.close();
    }
  });

  it('catches access_token/client_secret/path URL secrets, spaced/two-arg CLI diffs, allows ${PORT} HTTP URLs, rejects __proto__, updates managed binary/script skills cleanly, and credits shared global antigravity targets', async () => {
    // 1. ${PORT} template URL accepted by schema
    expect(
      McpHttpServerSchema.safeParse({ url: 'http://localhost:${PORT}/sse' }).success,
    ).toBe(true);
    expect(
      McpHttpServerSchema.safeParse({ url: 'javascript:alert(1)' }).success,
    ).toBe(false);

    // 2. __proto__ server name rejected cleanly by McpConfigSchema
    const protoParsed = JSON.parse(
      '{"servers":{"__proto__":{"command":"node","args":[]}}}',
    );
    expect(McpConfigSchema.safeParse(protoParsed).success).toBe(false);
    const redactedProto = redactMcpConfig({ servers: protoParsed.servers });
    expect(Object.getPrototypeOf(redactedProto.servers)).toBeNull();
    expect(Object.prototype.hasOwnProperty.call(redactedProto.servers, '__proto__')).toBe(false);

    // 3. access_token=ghp_..., client_secret=..., path token, and tricky CLI args diffs
    const trickyMcp = {
      servers: {
        remote_q: {
          url: 'https://mcp.example.com/ghp_PathSecretToken12345678/sse?access_token=ghp_QueryTokenSecret123456&client_secret=superClientSecret999',
        },
        srv1: {
          command: 'node',
          args: ['--verbose', '--api-key', 'myRealSecretValue9999'],
        },
        srv2: {
          command: 'node',
          args: ['--api-key=super secret value 12345'],
        },
      },
    };
    const hits = scanMcpSecrets(trickyMcp);
    expect(hits.some((f) => f.server === 'remote_q' && f.location.includes('path'))).toBe(true);
    expect(hits.some((f) => f.server === 'remote_q' && f.location.includes('access_token'))).toBe(true);
    expect(hits.some((f) => f.server === 'remote_q' && f.location.includes('client_secret'))).toBe(true);
    expect(hits.some((f) => f.server === 'srv1')).toBe(true);
    expect(hits.some((f) => f.server === 'srv2')).toBe(true);

    const cfgRedacted = JSON.stringify(redactMcpConfig(trickyMcp));
    const txtRedacted = redactSecretsInText(JSON.stringify(trickyMcp, null, 2));
    for (const rawSecret of [
      'ghp_PathSecretToken12345678',
      'ghp_QueryTokenSecret123456',
      'superClientSecret999',
      'myRealSecretValue9999',
      'super secret value 12345',
    ]) {
      expect(cfgRedacted).not.toContain(rawSecret);
      expect(txtRedacted).not.toContain(rawSecret);
    }

    // 4. Editing binary & script assets inside a dotai-managed skill updates without conflict
    const dir = await makeTempDir('dotai-skill-upd-');
    await fs.mkdir(path.join(dir, '.dotai', 'rules'), { recursive: true });
    await fs.mkdir(path.join(dir, '.dotai', 'skills', 'bin-skill', 'assets'), { recursive: true });
    await fs.mkdir(path.join(dir, '.dotai', 'skills', 'bin-skill', 'scripts'), { recursive: true });
    await fs.writeFile(
      path.join(dir, '.dotai', 'config.json'),
      JSON.stringify({ targets: ['claude'], rulesDir: 'rules', skillsDir: 'skills', mcpFile: 'mcp.json' }),
      'utf8',
    );
    await fs.writeFile(
      path.join(dir, '.dotai', 'skills', 'bin-skill', 'SKILL.md'),
      '---\nname: bin-skill\ndescription: Binary skill\n---\n# Bin\n',
      'utf8',
    );
    await fs.writeFile(
      path.join(dir, '.dotai', 'skills', 'bin-skill', 'assets', 'pic.png'),
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x01, 0x00, 0x02]),
    );
    await fs.writeFile(
      path.join(dir, '.dotai', 'skills', 'bin-skill', 'scripts', 'check.sh'),
      '#!/bin/sh\necho v1\n',
      'utf8',
    );

    const s1 = await runSync({ rootDir: dir, targets: ['claude'], onConflict: 'skip' });
    expect(s1.hasConflicts).toBe(false);

    // Edit source binary and script assets without touching .claude/
    const updatedPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x09, 0x08, 0x07]);
    await fs.writeFile(
      path.join(dir, '.dotai', 'skills', 'bin-skill', 'assets', 'pic.png'),
      updatedPng,
    );
    await fs.writeFile(
      path.join(dir, '.dotai', 'skills', 'bin-skill', 'scripts', 'check.sh'),
      '#!/bin/sh\necho v2\n',
      'utf8',
    );

    const s2 = await runSync({ rootDir: dir, targets: ['claude'], onConflict: 'fail' });
    expect(s2.hasConflicts).toBe(false);
    expect(
      Buffer.compare(
        await fs.readFile(path.join(dir, '.claude', 'skills', 'bin-skill', 'assets', 'pic.png')),
        updatedPng,
      ),
    ).toBe(0);
    expect(
      await fs.readFile(path.join(dir, '.claude', 'skills', 'bin-skill', 'scripts', 'check.sh'), 'utf8'),
    ).toBe('#!/bin/sh\necho v2\n');

    // Manual unmanaged skill without dotai banner STILL triggers conflict
    await fs.mkdir(path.join(dir, '.dotai', 'skills', 'manual-skill', 'scripts'), { recursive: true });
    await fs.writeFile(
      path.join(dir, '.dotai', 'skills', 'manual-skill', 'SKILL.md'),
      '---\nname: manual-skill\ndescription: Manual\n---\n# Manual\n',
      'utf8',
    );
    await fs.writeFile(
      path.join(dir, '.dotai', 'skills', 'manual-skill', 'scripts', 'run.sh'),
      'echo source\n',
      'utf8',
    );
    await fs.mkdir(path.join(dir, '.claude', 'skills', 'manual-skill', 'scripts'), { recursive: true });
    await fs.writeFile(
      path.join(dir, '.claude', 'skills', 'manual-skill', 'SKILL.md'),
      '# Hand written skill without dotai banner\n',
      'utf8',
    );
    await fs.writeFile(
      path.join(dir, '.claude', 'skills', 'manual-skill', 'scripts', 'run.sh'),
      'echo user-custom\n',
      'utf8',
    );
    const s3 = await runSync({ rootDir: dir, targets: ['claude'], onConflict: 'skip' });
    expect(s3.hasConflicts).toBe(true);
    expect(
      await fs.readFile(path.join(dir, '.claude', 'skills', 'manual-skill', 'scripts', 'run.sh'), 'utf8'),
    ).toBe('echo user-custom\n');

    // 5. Global scope antigravity gets shared budget & sharedTargets when sharing .gemini/GEMINI.md
    const globalSandbox = await makeTempDir('dotai-global-shared-');
    await fs.mkdir(path.join(globalSandbox, '.dotai', 'rules'), { recursive: true });
    await fs.writeFile(
      path.join(globalSandbox, '.dotai', 'config.json'),
      JSON.stringify({ targets: ['gemini', 'antigravity'], rulesDir: 'rules', skillsDir: 'skills', mcpFile: 'mcp.json' }),
      'utf8',
    );
    await fs.writeFile(
      path.join(globalSandbox, '.dotai', 'rules', 'global.md'),
      '---\ndescription: "Global"\nalwaysApply: true\n---\nAlways write clean TypeScript.\n',
      'utf8',
    );
    const gState = await inspectDotaiState(globalSandbox, 'global');
    const agBudget = gState.audit.budgets.find((b) => b.target === 'antigravity');
    expect(agBudget?.estimatedTokens).toBeGreaterThan(0);
    const sharedFile = gState.sync.files.find((f) => f.relativePath === '.gemini/GEMINI.md');
    expect(sharedFile?.sharedTargets).toContain('antigravity');
  });

  it('removes stale/disabled MCP targets when last active server is disabled/deleted, handles ${API_PASS}+${PORT} & URL fragments/dual path tokens/single-quoted TOML, Object.prototype names like toString, and nested mcpFile/masked command in UI', async () => {
    // 1. Disabling/deleting the last active MCP server removes standalone files and strips merged entries
    const dir = await makeTempDir('dotai-mcp-zero-');
    await fs.mkdir(path.join(dir, '.dotai', 'rules'), { recursive: true });
    await fs.writeFile(
      path.join(dir, '.dotai', 'config.json'),
      JSON.stringify({ targets: ['claude', 'cursor', 'codex', 'gemini'], rulesDir: 'rules', skillsDir: 'skills', mcpFile: 'mcp.json' }),
      'utf8',
    );
    await fs.writeFile(
      path.join(dir, '.dotai', 'rules', 'base.md'),
      '---\ndescription: "Base"\nalwaysApply: true\n---\nFollow rules.\n',
      'utf8',
    );
    await fs.writeFile(
      path.join(dir, '.dotai', 'mcp.json'),
      JSON.stringify({
        servers: {
          fs_srv: { command: 'npx', args: ['-y', 'pkg@1.0.0'] },
        },
      }),
      'utf8',
    );
    await fs.mkdir(path.join(dir, '.gemini'), { recursive: true });
    await fs.writeFile(
      path.join(dir, '.gemini', 'settings.json'),
      JSON.stringify({ theme: 'Dracula', mcpServers: { manual_gem: { command: 'echo', args: ['hi'] } } }),
      'utf8',
    );

    await runSync({ rootDir: dir, targets: ['claude', 'cursor', 'codex', 'gemini'], onConflict: 'overwrite' });
    expect(await fs.readFile(path.join(dir, '.mcp.json'), 'utf8')).toContain('fs_srv');

    // Disable last server
    await fs.writeFile(
      path.join(dir, '.dotai', 'mcp.json'),
      JSON.stringify({
        servers: {
          fs_srv: { command: 'npx', args: ['-y', 'pkg@1.0.0'], disabled: true },
        },
      }),
      'utf8',
    );

    const disableSync = await runSync({
      rootDir: dir,
      targets: ['claude', 'cursor', 'codex', 'gemini'],
      clean: true,
    });
    expect(disableSync.outOfSync).toBe(true);
    await expect(fs.access(path.join(dir, '.mcp.json'))).rejects.toThrow();
    await expect(fs.access(path.join(dir, '.cursor', 'mcp.json'))).rejects.toThrow();
    await expect(fs.access(path.join(dir, '.codex', 'config.toml'))).rejects.toThrow();

    const gemAfter = JSON.parse(await fs.readFile(path.join(dir, '.gemini', 'settings.json'), 'utf8'));
    expect(gemAfter.theme).toBe('Dracula');
    expect(gemAfter.mcpServers.manual_gem).toBeDefined();
    expect(gemAfter.mcpServers.fs_srv).toBeUndefined();

    const checkClean = await runSync({
      rootDir: dir,
      targets: ['claude', 'cursor', 'codex', 'gemini'],
      check: true,
      clean: true,
    });
    expect(checkClean.outOfSync).toBe(false);

    // 2. ${API_PASS}@host:${PORT} no false positive; #fragment + dual path tokens + single-quoted TOML redacted
    const envUrlMcp = {
      servers: {
        ok_env: { url: 'https://user:${API_PASS}@example.com:${PORT}/sse' },
      },
    };
    expect(scanMcpSecrets(envUrlMcp)).toEqual([]);

    const leakMcp = {
      servers: {
        frag: {
          url: 'https://example.com/mcp#token=ghp_12345678901234567890abcd&access_token=super_secret_token_12345',
        },
        path2: {
          url: 'https://example.com/ghp_11111111111111111111/sk-22222222222222222222',
        },
      },
    };
    const leakFindings = scanMcpSecrets(leakMcp);
    expect(leakFindings.length).toBeGreaterThanOrEqual(4);
    const leakCfgRedacted = JSON.stringify(redactMcpConfig(leakMcp));
    expect(leakCfgRedacted).not.toContain('ghp_12345678901234567890abcd');
    expect(leakCfgRedacted).not.toContain('super_secret_token_12345');
    expect(leakCfgRedacted).not.toContain('ghp_11111111111111111111');
    expect(leakCfgRedacted).not.toContain('sk-22222222222222222222');

    const tomlDiffRedacted = redactSecretsInText(
      `API_TOKEN = 'super_secret_toml_env_123'\nargs = ['--api-key', 'super_secret_toml_arg_123']\nurl = "https://example.com/mcp#access_token=super_secret_token_12345"`,
    );
    expect(tomlDiffRedacted).not.toContain('super_secret_toml_env_123');
    expect(tomlDiffRedacted).not.toContain('super_secret_toml_arg_123');
    expect(tomlDiffRedacted).not.toContain('super_secret_token_12345');

    // 3. Object.prototype names like "toString" in import and verifyLockfile
    const impProtoDir = await makeTempDir('dotai-tostring-');
    await fs.writeFile(
      path.join(impProtoDir, '.mcp.json'),
      JSON.stringify({ mcpServers: { toString: { command: 'node', args: ['a.js'] } } }),
      'utf8',
    );
    const impToString = await runImport({ rootDir: impProtoDir, sources: ['claude'] });
    expect(impToString.importedServers).toContain('toString');

    const lockedBundle = await loadSourceBundle(impProtoDir);
    const lock = await writeLockfile(lockedBundle.dotaiDir, lockedBundle);
    await fs.writeFile(
      path.join(impProtoDir, '.dotai', 'mcp.json'),
      JSON.stringify({ servers: {} }),
      'utf8',
    );
    const afterDelBundle = await loadSourceBundle(impProtoDir);
    const drift = verifyLockfile(afterDelBundle, lock);
    expect(drift).toEqual([
      expect.objectContaining({ kind: 'mcp', id: 'toString', change: 'removed' }),
    ]);

    // 4. UI /api/mcp/save rejects masked **** command and creates parent dir for nested mcpFile
    const nestedDir = await makeTempDir('dotai-ui-nested-');
    await fs.mkdir(path.join(nestedDir, '.dotai', 'rules'), { recursive: true });
    await fs.writeFile(
      path.join(nestedDir, '.dotai', 'config.json'),
      JSON.stringify({ targets: ['claude'], rulesDir: 'rules', skillsDir: 'skills', mcpFile: 'nested/mcp.json' }),
      'utf8',
    );
    const handle = await startUiServer({
      projectDir: nestedDir,
      globalDir: nestedDir,
      port: 0,
      defaultScope: 'project',
      open: false,
      version: '0.9.4',
    });
    activeServers.push(handle);

    const maskedCmdRes = await fetch(`${handle.url}/api/mcp/save`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-dotai-token': handle.csrfToken },
      body: JSON.stringify({
        scope: 'project',
        serverName: 'bad',
        config: { command: 'ghp_****1234', args: [] },
      }),
    });
    expect(maskedCmdRes.status).toBe(400);

    const nestedSaveRes = await fetch(`${handle.url}/api/mcp/save`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-dotai-token': handle.csrfToken },
      body: JSON.stringify({
        scope: 'project',
        serverName: 'ok',
        config: { command: 'node', args: ['ok.js'] },
      }),
    });
    expect(nestedSaveRes.status).toBe(200);
    expect(await fs.readFile(path.join(nestedDir, '.dotai', 'nested', 'mcp.json'), 'utf8')).toContain('ok.js');
  });

  it('redacts #?key/#?bearer URL fragments, protects unmanaged skill siblings during --clean skip, cleans orphaned single-file rules & ignore files, supports binary --clean diff, and overrides cross-tool skill conflicts on import --force', async () => {
    // 1. #?key=... and #?bearer=... fragment query parameters
    const fragMcp = {
      servers: {
        fragQ: { url: 'https://mcp.example.com/sse#?key=super_secret_key_9999&bearer=super_secret_bearer_9999' },
        fragEnv: { url: 'https://host:${PORT}/sse#?key=super_secret_port_key_8888' },
      },
    };
    const fragFindings = scanMcpSecrets(fragMcp);
    expect(fragFindings.length).toBeGreaterThanOrEqual(3);
    const fragCfgRedacted = JSON.stringify(redactMcpConfig(fragMcp));
    const fragTxtRedacted = redactSecretsInText(JSON.stringify(fragMcp));
    for (const sec of ['super_secret_key_9999', 'super_secret_bearer_9999', 'super_secret_port_key_8888']) {
      expect(fragCfgRedacted).not.toContain(sec);
      expect(fragTxtRedacted).not.toContain(sec);
    }

    // 2. sync --clean --on-conflict skip preserves unmanaged sibling files inside unmanaged skill dir
    const cleanDir = await makeTempDir('dotai-clean-r5-');
    await fs.mkdir(path.join(cleanDir, '.dotai', 'rules'), { recursive: true });
    await fs.mkdir(path.join(cleanDir, '.dotai', 'skills', 'deploy'), { recursive: true });
    await fs.writeFile(
      path.join(cleanDir, '.dotai', 'config.json'),
      JSON.stringify({
        targets: ['claude', 'cursor', 'codex', 'gemini', 'copilot', 'windsurf', 'cline', 'zed'],
        rulesDir: 'rules',
        skillsDir: 'skills',
        mcpFile: 'mcp.json',
      }),
      'utf8',
    );
    await fs.writeFile(
      path.join(cleanDir, '.dotai', 'rules', 'general.md'),
      '---\ndescription: "General"\nalwaysApply: true\n---\nGeneral rule.\n',
      'utf8',
    );
    await fs.writeFile(path.join(cleanDir, '.dotai', 'ignore'), '.env\n', 'utf8');
    await fs.writeFile(
      path.join(cleanDir, '.dotai', 'skills', 'deploy', 'SKILL.md'),
      '---\nname: deploy\ndescription: Deploy\n---\n# Dotai Deploy\n',
      'utf8',
    );

    // Pre-existing unmanaged .claude/skills/deploy with notes.md
    await fs.mkdir(path.join(cleanDir, '.claude', 'skills', 'deploy'), { recursive: true });
    await fs.writeFile(path.join(cleanDir, '.claude', 'skills', 'deploy', 'SKILL.md'), '# Unmanaged Deploy\n', 'utf8');
    await fs.writeFile(path.join(cleanDir, '.claude', 'skills', 'deploy', 'notes.md'), 'Keep unmanaged note!\n', 'utf8');

    const skipClean = await runSync({ rootDir: cleanDir, clean: true, onConflict: 'skip' });
    expect(skipClean.hasConflicts).toBe(true);
    expect(await fs.readFile(path.join(cleanDir, '.claude', 'skills', 'deploy', 'notes.md'), 'utf8')).toBe('Keep unmanaged note!\n');

    // Sync binary asset cleanly then delete the dotai-managed binary skill and inspect --clean diff metadata
    await fs.mkdir(path.join(cleanDir, '.dotai', 'skills', 'bin-clean', 'assets'), { recursive: true });
    await fs.writeFile(
      path.join(cleanDir, '.dotai', 'skills', 'bin-clean', 'SKILL.md'),
      '---\nname: bin-clean\ndescription: Bin\n---\n# Bin\n',
      'utf8',
    );
    await fs.writeFile(
      path.join(cleanDir, '.dotai', 'skills', 'bin-clean', 'assets', 'img.png'),
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02]),
    );
    await runSync({ rootDir: cleanDir, targets: ['cursor'], clean: true, onConflict: 'overwrite' });

    // Remove rules, ignore, and bin-clean skill -> sync --clean removes single-file rules, ignore files, and carries binaryContent on deleted binary skill
    await fs.unlink(path.join(cleanDir, '.dotai', 'rules', 'general.md'));
    await fs.unlink(path.join(cleanDir, '.dotai', 'ignore'));
    await fs.rm(path.join(cleanDir, '.dotai', 'skills', 'bin-clean'), { recursive: true, force: true });

    const dryClean = await runSync({ rootDir: cleanDir, dryRun: true, clean: true, onConflict: 'skip' });
    const binDel = dryClean.files.find(
      (f) => f.status === 'deleted' && f.file.relativePath.endsWith('bin-clean/assets/img.png'),
    );
    expect(binDel?.file.binaryContent).toBeDefined();
    expect(binDel?.previousContent).toBeNull();

    await runSync({ rootDir: cleanDir, clean: true, onConflict: 'skip' });
    for (const orphanRel of [
      'CLAUDE.md',
      'GEMINI.md',
      'AGENTS.md',
      '.github/copilot-instructions.md',
      '.rules',
      '.cursorignore',
      '.clineignore',
      '.codeiumignore',
    ]) {
      await expect(fs.access(path.join(cleanDir, ...orphanRel.split('/')))).rejects.toThrow();
    }

    // 3. runImport({ force: true }) overrides cross-tool skill conflict cleanly with empty skillConflicts
    const impDir = await makeTempDir('dotai-imp-force-');
    await fs.mkdir(path.join(impDir, '.claude', 'skills', 'dupe'), { recursive: true });
    await fs.mkdir(path.join(impDir, '.cursor', 'skills', 'dupe'), { recursive: true });
    await fs.writeFile(path.join(impDir, '.claude', 'skills', 'dupe', 'SKILL.md'), '---\nname: dupe\ndescription: Claude\n---\nFrom Claude\n', 'utf8');
    await fs.writeFile(path.join(impDir, '.cursor', 'skills', 'dupe', 'SKILL.md'), '---\nname: dupe\ndescription: Cursor\n---\nFrom Cursor\n', 'utf8');

    const forcedImp = await runImport({ rootDir: impDir, force: true });
    expect(forcedImp.skillConflicts).toEqual([]);
    expect(await fs.readFile(path.join(impDir, '.dotai', 'skills', 'dupe', 'SKILL.md'), 'utf8')).toContain('From');
  });
});
