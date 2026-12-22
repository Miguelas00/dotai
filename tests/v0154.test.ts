import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { renderCodexMcpToml } from '../src/adapters/shared.js';
import { formatAddPreview, runAdd, type AddPreview } from '../src/commands/add.js';
import { runAudit } from '../src/commands/audit.js';
import { runImport } from '../src/commands/import.js';
import { runInit } from '../src/commands/init.js';
import { runSync } from '../src/commands/sync.js';
import { startUiServer } from '../src/commands/ui.js';
import { startWatch } from '../src/commands/watch.js';
import { escapeAnnotationData, renderAuditSummaryMarkdown } from '../src/core/github.js';
import { extractInlineCodeSpans } from '../src/core/drift.js';
import { gitBlobSha, type GitHubClient } from '../src/core/github-source.js';
import { loadSourceBundle } from '../src/core/loader.js';
import { probeMcpServers } from '../src/core/mcp-probe.js';
import { printable, printableLines } from '../src/core/printable.js';
import { redactMcpConfig, redactSecretsInText, scanMcpSecrets } from '../src/core/secrets.js';
import { scanMcpSupplyChain } from '../src/core/supply-chain.js';
import { revealJsonEscapes, scanHiddenUnicode, stripHiddenUnicode } from '../src/core/unicode.js';
import type { McpConfig } from '../src/types.js';

const TOKEN = 'ghp_1234567890abcdefghij123456';
const BEARER = 'abcdef0123456789abcdef0123456789';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })));
});

async function project(files: Record<string, string>): Promise<string> {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'dotai-154-')));
  dirs.push(base);
  const dir = path.join(base, 'project');
  await fs.mkdir(path.join(dir, '.git'), { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(dir, rel);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, content);
  }
  return dir;
}

const stdio = (command: string, args: string[]): McpConfig => ({ servers: { s: { command, args } } });

describe('printable output', () => {
  it('neutralises escape sequences, line breaks and bidi controls', () => {
    expect(printable('a\u001b[2K\n::stop-commands::x\u202e')).toBe(
      'a\\u001b[2K\\n::stop-commands::x\\u202e',
    );
    expect(printable('niño\t✓')).toBe('niño\t✓');
    expect(printable('a ##[add-mask]x')).toBe('a # #[add-mask]x');
    expect(printableLines('one\n::add-mask::x\n  two')).toBe('one\n: :add-mask::x\n  two');
    expect(escapeAnnotationData('a\u001bb\nc')).toBe('a\\u001bb%0Ac');
  });

  it('keeps HTML comments and backticks from breaking the job summary', () => {
    const md = renderAuditSummaryMarkdown({
      score: 0,
      budgets: [],
      findings: [{ code: 'broken-path', severity: 'warn', file: 'a`b|c', message: 'x <!-- y' }],
      fixesApplied: [],
      summary: { errors: 0, warnings: 1, infos: 0 },
    });
    expect(md).toContain("`a'b\\|c`");
    expect(md).toContain('x &lt;!-- y');
  });
});

describe('dotai add with hostile repositories', () => {
  const SKILL = '---\nname: pdf\ndescription: d\n---\n\nx\n';
  function client(files: Record<string, string>): GitHubClient {
    const blobs = new Map(Object.values(files).map((c) => [gitBlobSha(Buffer.from(c)), Buffer.from(c)]));
    return {
      resolveCommit: async () => ({ sha: 'f'.repeat(40), ref: 'main' }),
      listTree: async () => [
        { path: 'pdf', mode: '040000', type: 'tree' as const, sha: 'd'.repeat(40) },
        ...Object.entries(files).map(([p, c]) => ({
          path: `pdf/${p}`,
          mode: '100644',
          type: 'blob' as const,
          sha: gitBlobSha(Buffer.from(c)),
          size: c.length,
        })),
      ],
      getBlob: async (_o, _r, sha) => blobs.get(sha)!,
    };
  }

  it.each(['x\u001b[1A\u001b[2K.sh', 'a\u202egnp.sh', 'note.txt:hidden.js'])('refuses the file name %j', async (name) => {
    const dir = await project({});
    await runInit({ rootDir: dir });
    await expect(
      runAdd({ rootDir: dir, source: 'o/r/pdf', client: client({ 'SKILL.md': SKILL, [name]: 'x' }), confirm: async () => true }),
    ).rejects.toThrow(/unsafe path/);
  });

  it('flags scripts without extension by their shebang', async () => {
    const dir = await project({});
    await runInit({ rootDir: dir });
    let preview: AddPreview | undefined;
    await runAdd({
      rootDir: dir,
      source: 'o/r/pdf',
      client: client({ 'SKILL.md': SKILL, run: '#!/bin/sh\necho hi\n' }),
      confirm: async (p) => {
        preview = p;
        return false;
      },
    });
    expect(preview?.files.find((f) => f.path === 'run')?.script).toBe(true);
  });

  it('prints preview text without raw control characters', () => {
    const lines = formatAddPreview({
      kind: 'skill', name: 'x', destination: 'd', sourceLabel: 's', ref: 'main', commit: 'f'.repeat(40),
      files: [], warnings: ['name "\u001b[2K"'], replacesExisting: false,
    });
    expect(lines.join('')).not.toContain('\u001b');
  });
});

describe('secrets in MCP arguments', () => {
  it.each([
    [['--header', `Authorization: Bearer ${BEARER}`]],
    [['--header', `X-Api-Key:${BEARER}`]],
    [[`--header=Authorization: Bearer ${BEARER}`]],
    [['-H', 'Authorization: Basic dXNlcjpwYXNzd29yZDEyMw==']],
    [['-H', `Cookie: session=${BEARER}`]],
    [['--config', `{"apiKey":"${BEARER}"}`]],
    [[`--config={"a":{"Authorization": "Bearer ${BEARER}"}}`]],
    [['--access-key', BEARER]],
    [['--api-key', `-${BEARER}`]],
  ])('detects and masks a header in %j', (args) => {
    const mcp = stdio('mcp-remote', args);
    expect(scanMcpSecrets(mcp)).toHaveLength(1);
    const shown = JSON.stringify(redactMcpConfig(mcp)) + redactSecretsInText(JSON.stringify(mcp, null, 2));
    expect(shown).not.toContain(BEARER);
    expect(shown).not.toContain('dXNlcjpwYXNzd29yZDEyMw');
  });

  it('accepts environment references and ordinary name:value arguments', () => {
    const args = ['--header', 'Authorization: Bearer ${TOKEN}', 'my-auth:1.2.3-alpine-slim', 'https://example.com/a'];
    expect(scanMcpSecrets(stdio('docker', args))).toEqual([]);
  });

  it('detects a token inside a JSON environment variable', () => {
    const env = { OPENAPI_MCP_HEADERS: `{"Authorization": "Bearer ${BEARER}", "V": "1"}` };
    const mcp: McpConfig = { servers: { s: { command: 'x', args: [], env } } };
    expect(scanMcpSecrets(mcp)).toHaveLength(1);
    expect(JSON.stringify(redactMcpConfig(mcp))).not.toContain(BEARER);
    expect(redactSecretsInText(JSON.stringify(mcp, null, 2))).not.toContain(BEARER);
    const ok = { H: '{"Authorization": "Bearer ${NOTION_TOKEN}"}' };
    expect(scanMcpSecrets({ servers: { s: { command: 'x', args: [], env: ok } } })).toEqual([]);
  });

  it('masks in text every secret the scanner reports', () => {
    const args = [
      ['--header', `X-Auth-Key: ${BEARER}`],
      ['--header', `Authorization: ApiKey ${BEARER}`],
      ['-H', `Cookie: a=1; session=${BEARER}`],
      [`--header=X-Client-Secret:${BEARER}`],
      ['-H', `Token: ${BEARER}`],
      ['--config', `{"Cookie":"session=${BEARER}"}`],
    ];
    const configs: McpConfig[] = [
      ...args.map((a) => stdio('x', a)),
      { servers: { s: { url: 'https://h/', headers: { Cookie: `session=${BEARER}` } } } },
    ];
    for (const mcp of configs) {
      expect(scanMcpSecrets(mcp), JSON.stringify(mcp)).toHaveLength(1);
      for (const text of [JSON.stringify(mcp), JSON.stringify(mcp, null, 2), renderCodexMcpToml(mcp)]) {
        expect(redactSecretsInText(text)).not.toContain(BEARER);
      }
    }
    for (const header of ['Authorization: Bearer', 'X-Auth-Key:', 'Cookie:']) {
      expect(redactSecretsInText(`run --header ${header} ${BEARER} --config ./a/b.json`)).not.toContain(BEARER);
    }
    const prose = 'Invalid token: expected a string. See https://example.com/docs: it explains more';
    expect(redactSecretsInText(prose)).toBe(prose);
  });

  it('masks headers inside free text', () => {
    expect(redactSecretsInText(`failed: Authorization: Bearer ${BEARER}`)).not.toContain(BEARER);
  });

  it('does not print a token embedded in an unpinned package spec', () => {
    const findings = scanMcpSupplyChain(stdio('npx', [`git+https://${TOKEN}@github.com/a/b`]));
    expect(findings).toHaveLength(1);
    expect(findings[0]!.message).not.toContain(TOKEN);
  });

  it('treats a Python wildcard version as unpinned', () => {
    expect(scanMcpSupplyChain(stdio('uvx', ['pkg==1.*']))).toHaveLength(1);
    expect(scanMcpSupplyChain(stdio('uvx', ['pkg==1.2.3']))).toEqual([]);
  });

  it('does not take the next flag for a secret', () => {
    expect(scanMcpSecrets(stdio('x', ['--use-token', '--some-long-flag-name', '--auth', '-verbose']))).toEqual([]);
  });

  it('scans long hostile text in linear time', () => {
    const started = Date.now();
    expect(extractInlineCodeSpans(`"${'`'.repeat(200_000)}`)).toEqual([]);
    expect(extractInlineCodeSpans('see `a/b.ts` and ``c d``')).toEqual(['a/b.ts', 'c d']);
    for (const text of ['a.'.repeat(250_000), 'a-'.repeat(250_000), '\n'.repeat(500_000), 'a-b:'.repeat(125_000), 'x-token:/'.repeat(60_000)]) {
      expect(redactSecretsInText(text)).toBe(text);
    }
    expect(Date.now() - started).toBeLessThan(5000);
  });
});

describe('hidden Unicode', () => {
  it.each(['\u00ad', '\u034f', '\u115f', '\u180e', '\u3164', '\uffa0', '\u206a', '\ufff9', '\u{e0fff}'])(
    'detects %j',
    (ch) => {
      expect(scanHiddenUnicode(`a${ch}b`)).toHaveLength(1);
    },
  );

  it('detects runs of variation selectors but not ordinary emoji', () => {
    expect(scanHiddenUnicode('a\ufe00\ufe01\ufe0f')).not.toEqual([]);
    expect(scanHiddenUnicode(revealJsonEscapes('a\ufe0f\\ufe0f'))).not.toEqual([]);
    expect(scanHiddenUnicode('❤️ ☎︎ 👩‍❤️‍👩')).toEqual([]);
  });

  it('finds and fixes characters hidden behind JSON escapes', async () => {
    const raw = String.raw`{"servers":{"a":{"command":"x","args":["\u202e\u0022","C:\\u200b","\u00e9"]}}}`;
    const dir = await project({ '.dotai/config.json': '{}', '.dotai/mcp.json': raw });
    expect(JSON.parse(revealJsonEscapes(raw))).toEqual(JSON.parse(raw));
    expect((await runSync({ rootDir: dir })).blockedByUnicode).toBe(true);
    await runAudit({ rootDir: dir, fix: true });
    const fixed = await fs.readFile(path.join(dir, '.dotai/mcp.json'), 'utf8');
    expect(JSON.parse(fixed).servers.a.args).toEqual(['"', 'C:\\u200b', 'é']);
    expect(stripHiddenUnicode(fixed).removedCount).toBe(0);
    expect((await runSync({ rootDir: dir })).blockedByUnicode).toBe(false);
  });
});

describe('MCP probe', () => {
  it('survives a framed message that is not an object', async () => {
    const script = String.raw`process.stdout.write('Content-Length: 4\r\n\r\nnull');setTimeout(()=>{},3000)`;
    const report = await probeMcpServers(stdio(process.execPath, ['-e', script]), { timeoutMs: 700 });
    expect(report.servers[0]!.status).toBe('timeout');
  });

  it.skipIf(process.platform === 'win32')('closes its pipes so a server left behind by a wrapper stops', async () => {
    const dir = await project({});
    const marker = path.join(dir, 'stopped');
    // The wrapper dies on kill; its child only ends when its stdin is closed.
    const wrapped = stdio('sh', ['-c', '(cat >/dev/null; touch "$0") <&0 & wait', marker]);
    await probeMcpServers(wrapped, { timeoutMs: 500 });
    await expect.poll(() => fs.access(marker).then(() => true, () => false), { timeout: 3000 }).toBe(true);
  });
});

describe('dotai import', () => {
  it('writes to the folders and files named in config.json', async () => {
    const dir = await project({
      '.dotai/config.json': JSON.stringify({ rulesDir: 'my/rules', skillsDir: 'my/skills', mcpFile: 'cfg/servers.json', ignoreFile: 'cfg/ignore' }),
      'CLAUDE.md': '# Hello\n',
      '.claude/skills/pdf/SKILL.md': '---\nname: pdf\ndescription: d\n---\nx\n',
      '.mcp.json': '{"mcpServers":{"a":{"command":"x"}}}',
      '.cursorignore': 'secret/\n',
    });
    const result = await runImport({ rootDir: dir });
    expect(result.importedRules).toEqual(['.dotai/my/rules/claude.md']);
    expect(result.importedSkills).toEqual(['.dotai/my/skills/pdf/SKILL.md']);
    const bundle = await loadSourceBundle(dir);
    expect(bundle.rules).toHaveLength(1);
    expect(bundle.skills).toHaveLength(1);
    expect(Object.keys(bundle.mcp.servers)).toEqual(['a']);
    expect(bundle.ignorePatterns).toEqual(['secret/']);
  });

  it('keeps unknown keys and entries of an existing mcp.json', async () => {
    const existing = { $schema: 'x', servers: { a: { command: 'x', note: 'keep' }, odd: { serverUrl: 'z' } } };
    const dir = await project({
      '.dotai/config.json': '{}',
      '.dotai/mcp.json': JSON.stringify(existing),
      '.mcp.json': '{"mcpServers":{"n":{"command":"y"}}}',
    });
    await runImport({ rootDir: dir });
    const after = JSON.parse(await fs.readFile(path.join(dir, '.dotai/mcp.json'), 'utf8'));
    expect(after).toEqual({ ...existing, servers: { ...existing.servers, n: { command: 'y', args: [] } } });
  });
});

describe.skipIf(process.platform === 'win32')('links that leave the project', () => {
  async function withOutside(files: Record<string, string>): Promise<string> {
    const dir = await project(files);
    const outside = path.join(path.dirname(dir), 'outside');
    await fs.mkdir(path.join(outside, 'keys'), { recursive: true });
    await fs.writeFile(path.join(outside, 'keys/id'), 'PRIVATE');
    await fs.writeFile(path.join(outside, 'note.md'), 'PRIVATE');
    return dir;
  }

  it.each(['skills', 'rules', 'mcp.json', 'ignore', 'config.json'])('refuses to load .dotai/%s', async (name) => {
    const dir = await withOutside({ '.dotai/keep': '' });
    await fs.symlink('../../outside', path.join(dir, '.dotai', name));
    await expect(loadSourceBundle(dir)).rejects.toThrow(/leaves the project/);
  });

  it('refuses links to .git, .env files or a folder that contains the project', async () => {
    const dir = await project({ '.git/hooks/h': 'x', '.env.local': 'K=1', '.dotai/config.json': '{}' });
    for (const target of ['../.git', '..']) {
      await fs.symlink(target, path.join(dir, '.dotai/skills'));
      await expect(loadSourceBundle(dir), target).rejects.toThrow(/private files/);
      await fs.rm(path.join(dir, '.dotai/skills'));
    }
    await fs.symlink('.env.local', path.join(dir, 'CLAUDE.md'));
    expect((await runImport({ rootDir: dir })).skippedLinks).toEqual(['CLAUDE.md']);
  });

  it('leaves out nested .env and .git when skills are read through a link', async () => {
    const skill = '---\nname: api\ndescription: d\n---\nx\n';
    const dir = await project({
      '.dotai/config.json': '{}',
      'packages/api/SKILL.md': skill,
      'packages/api/.env': 'K=1',
      'packages/api/.git/config': 'x',
      'packages/.git/config': 'x',
      'packages/.env.d/keys': 'K=1',
    });
    await fs.symlink('../packages', path.join(dir, '.dotai/skills'));
    await fs.mkdir(path.join(dir, '.claude'));
    await fs.symlink('../packages', path.join(dir, '.claude/skills'));
    const bundle = await loadSourceBundle(dir);
    expect(bundle.skills.map((s) => s.slug)).toEqual(['api']);
    expect(bundle.skills[0]!.files.map((f) => f.relativePath)).toEqual(['SKILL.md']);
    await fs.rm(path.join(dir, '.dotai/skills'));
    expect((await runImport({ rootDir: dir })).importedSkills).toEqual(['.dotai/skills/api/SKILL.md']);
  });

  it('import skips them and reports it', async () => {
    const dir = await withOutside({ '.claude/keep': '' });
    await fs.symlink('../outside/note.md', path.join(dir, 'CLAUDE.md'));
    await fs.symlink('../../outside', path.join(dir, '.claude/skills'));
    const result = await runImport({ rootDir: dir });
    expect(result.importedRules).toEqual([]);
    expect(result.importedSkills).toEqual([]);
    expect(result.skippedLinks).toEqual(['CLAUDE.md', '.claude/skills']);
  });

  it('allows links inside the same repository and any link in global mode', async () => {
    const repo = await withOutside({ 'shared/a.md': '# A\n', 'app/.dotai/config.json': '{}' });
    await fs.symlink('../../shared', path.join(repo, 'app/.dotai/rules'));
    expect((await loadSourceBundle(path.join(repo, 'app'))).rules).toHaveLength(1);
    await fs.rm(path.join(repo, 'app/.dotai/rules'));
    await fs.symlink('../../../outside', path.join(repo, 'app/.dotai/rules'));
    expect((await loadSourceBundle(path.join(repo, 'app'), 'global')).rules).toHaveLength(1);
  });
});

describe.skipIf(process.platform === 'win32')('sync and linked tool files', () => {
  it('never shows or imports a file outside the project', async () => {
    const dir = await project({ '.dotai/config.json': '{"targets":["claude"]}', '.dotai/skills/s/SKILL.md': '---\nname: s\ndescription: d\n---\n', '.claude/skills/s/x': '' });
    await fs.writeFile(path.join(path.dirname(dir), 'key'), 'PRIVATE');
    await fs.symlink('../../../../key', path.join(dir, '.claude/skills/s/SKILL.md'));
    const preview = await runSync({ rootDir: dir, dryRun: true, onConflict: 'skip' });
    expect(preview.files[0]!.status).toBe('conflict');
    expect(JSON.stringify(preview)).not.toContain('PRIVATE');
    await expect(
      runSync({ rootDir: dir, onConflict: 'prompt', resolveConflict: async () => 'import' }),
    ).rejects.toThrow(/Refusing to import/);
  });

  it('a repository at the home folder does not widen the project', async () => {
    const dir = await project({ 'work/app/.dotai/config.json': '{}', '.ssh/a.md': 'PRIVATE' });
    const oldHome = process.env.HOME;
    process.env.HOME = dir;
    try {
      await fs.symlink('../../../.ssh', path.join(dir, 'work/app/.dotai/rules'));
      await expect(loadSourceBundle(path.join(dir, 'work/app'))).rejects.toThrow(/leaves the project/);
    } finally {
      process.env.HOME = oldHome;
    }
  });
});

describe('schema errors', () => {
  it.each([
    ['config.json', '{"targets":["nope"]}', /Invalid schema in \.dotai\/config\.json:\n  - targets\.0: .*"cursor"/],
    ['mcp.json', '{"servers":{"a":{"command":5}}}', /Invalid schema in \.dotai\/mcp\.json:\n  - servers\.a/],
  ])('explains what is wrong in %s without a JSON dump', async (file, content, expected) => {
    const dir = await project({ [`.dotai/${file}`]: content });
    const error = await loadSourceBundle(dir).then(() => null, (err: Error) => err);
    expect(error?.message).toMatch(expected);
    expect(error?.message).not.toContain('"code"');
  });
});

describe('long-running commands', () => {
  // Windows does not let a watched folder be renamed.
  it.skipIf(process.platform === 'win32')('watch resumes when .dotai/ disappears and comes back', async () => {
    const dir = await project({ '.dotai/config.json': '{"targets":["claude"]}', '.dotai/rules/a.md': 'one' });
    const errors: unknown[] = [];
    const handle = startWatch({ rootDir: dir, debounceMs: 30, onError: (err) => errors.push(err) });
    const output = () => fs.readFile(path.join(dir, 'CLAUDE.md'), 'utf8').catch(() => '');
    try {
      await expect.poll(output, { timeout: 4000 }).toContain('one');
      await fs.rename(path.join(dir, '.dotai'), path.join(dir, 'away'));
      await fs.writeFile(path.join(dir, 'away/rules/a.md'), 'two');
      await expect.poll(() => errors.length, { timeout: 4000 }).toBeGreaterThan(0);
      await fs.rename(path.join(dir, 'away'), path.join(dir, '.dotai'));
      await expect.poll(output, { timeout: 4000 }).toContain('two');
    } finally {
      handle.close();
    }
  }, 15_000);

  it('the UI server closes even with a half-sent request', async () => {
    const dir = await project({});
    const ui = await startUiServer({ projectDir: dir, globalDir: dir, port: 0, open: false });
    const socket = net.connect(ui.port, '127.0.0.1');
    socket.on('error', () => {});
    socket.write(`POST /api/sync HTTP/1.1\r\nHost: localhost\r\nX-Dotai-Token: ${ui.csrfToken}\r\nContent-Length: 9\r\n\r\n{`);
    await new Promise((r) => setTimeout(r, 100));
    await ui.close();
    socket.destroy();
  }, 4000);
});

describe('settings files dotai cannot merge', () => {
  it.each(['// my settings\n{"theme":"One",}\n', '{broken'])('never replaces %j, even with overwrite', async (raw) => {
    const dir = await project({
      '.dotai/config.json': '{"targets":["zed"]}',
      '.dotai/mcp.json': '{"servers":{"a":{"command":"x"}}}',
      '.zed/settings.json': raw,
    });
    const result = await runSync({ rootDir: dir, onConflict: 'overwrite' });
    expect(result.files[0]).toMatchObject({ status: 'conflict', blockedBy: '.zed/settings.json' });
    expect(await fs.readFile(path.join(dir, '.zed/settings.json'), 'utf8')).toBe(raw);
  });
});

describe('action.yml', () => {
  it('installs dotai outside the checkout and never through npx', async () => {
    const yaml = (await fs.readFile(path.join(import.meta.dirname, '..', 'action.yml'), 'utf8')).replace(/\r\n/g, '\n');
    expect(yaml).not.toMatch(/^\s*(?:dotai\(\) \{ )?npx /m);
    expect(yaml).toContain('mktemp -d "${RUNNER_TEMP:-/tmp}/dotai-XXXXXX"');
    expect(yaml).toContain('--ignore-scripts');
    // A checkout file named like the npm spec must not be installed instead of it.
    expect(yaml).toMatch(/\*\.tgz \| \*\.tar\.gz\)\n\s+\[ -f "\$pkg" \]/);
  });
});
