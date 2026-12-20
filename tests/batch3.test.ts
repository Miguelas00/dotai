import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { GENERATED_MD_BANNER } from '../src/adapters/shared.js';
import { runAdd } from '../src/commands/add.js';
import { runAudit } from '../src/commands/audit.js';
import { runImport } from '../src/commands/import.js';
import { runInit } from '../src/commands/init.js';
import { runSync } from '../src/commands/sync.js';
import { startWatch } from '../src/commands/watch.js';
import { checkMarkdownDrift } from '../src/core/drift.js';
import { parseRuleMarkdown } from '../src/core/frontmatter.js';
import { gitBlobSha, parseAddSource, type GitHubClient, type GitTreeEntry } from '../src/core/github-source.js';
import { probeMcpServers } from '../src/core/mcp-probe.js';
import { isEnvReference, maskSecretValue, redactSecretsInText } from '../src/core/secrets.js';
import { scanMcpSupplyChain } from '../src/core/supply-chain.js';

const dirs: string[] = [];
const httpServers: http.Server[] = [];
afterEach(async () => {
  for (const s of httpServers.splice(0)) await new Promise<void>((r) => s.close(() => r()));
  await Promise.all(dirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })));
});

async function project(config?: Record<string, unknown>): Promise<string> {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'dotai-b3-')));
  dirs.push(dir);
  await runInit({ rootDir: dir });
  await fs.rm(path.join(dir, '.dotai/rules'), { recursive: true, force: true });
  await fs.mkdir(path.join(dir, '.dotai/rules'));
  if (config) {
    const file = path.join(dir, '.dotai/config.json');
    const current = JSON.parse(await fs.readFile(file, 'utf8'));
    await fs.writeFile(file, JSON.stringify({ ...current, ...config }, null, 2));
  }
  return dir;
}

async function exists(p: string): Promise<boolean> {
  return fs.lstat(p).then(() => true, () => false);
}

describe('secret masking and env references', () => {
  it('hides short secrets completely', () => {
    expect(maskSecretValue('MyPa55word')).toBe('****');
    expect(maskSecretValue('abcd1234efgh5678ijkl')).toBe('abcd****ijkl');
  });

  it('treats OpenCode {env:VAR} references as references, not secrets', () => {
    expect(isEnvReference('{env:GITHUB_TOKEN}')).toBe(true);
    expect(isEnvReference('Bearer {env:API_KEY}')).toBe(true);
    const text = '{\n  "environment": { "GITHUB_TOKEN": "{env:GITHUB_TOKEN}" }\n}';
    expect(redactSecretsInText(text)).toBe(text);
  });
});

describe('generated-file banner', () => {
  it('does not treat a hand-written file that merely quotes the banner as generated', async () => {
    const dir = await project();
    await fs.writeFile(path.join(dir, '.dotai/rules/a.md'), '---\ndescription: A\n---\n\n- Rule.\n');
    const mine = `# Notes\n\nDotai files start with:\n\n${GENERATED_MD_BANNER}\n`;
    await fs.writeFile(path.join(dir, 'CLAUDE.md'), mine);
    const res = await runSync({ rootDir: dir, targets: ['claude'], onConflict: 'skip' });
    expect(res.files.find((f) => f.file.relativePath === 'CLAUDE.md')?.status).toBe('conflict');
    expect(await fs.readFile(path.join(dir, 'CLAUDE.md'), 'utf8')).toBe(mine);
  });

  it('--clean keeps a hand-written rule that quotes the banner', async () => {
    const dir = await project();
    await fs.mkdir(path.join(dir, '.cursor/rules'), { recursive: true });
    const mine = `---\ndescription: mine\n---\n\nThe banner is: ${GENERATED_MD_BANNER}\n`;
    await fs.writeFile(path.join(dir, '.cursor/rules/mine.mdc'), mine);
    await runSync({ rootDir: dir, targets: ['cursor'], clean: true });
    expect(await fs.readFile(path.join(dir, '.cursor/rules/mine.mdc'), 'utf8')).toBe(mine);
  });
});

describe('shared files and --clean', () => {
  it('sync --target codex --clean keeps AGENTS.md when OpenCode still needs it', async () => {
    const dir = await project({ targets: ['codex', 'opencode'] });
    await fs.writeFile(path.join(dir, '.dotai/rules/a.md'), '---\ndescription: A\nexclude: [codex]\n---\n\n- Rule.\n');
    await runSync({ rootDir: dir });
    expect(await exists(path.join(dir, 'AGENTS.md'))).toBe(true);
    await runSync({ rootDir: dir, targets: ['codex'], clean: true });
    expect(await exists(path.join(dir, 'AGENTS.md'))).toBe(true);
  });
});

describe('dotai import', () => {
  it('does not import scripts back from a skill folder that dotai generated', async () => {
    const dir = await project({ targets: ['claude'] });
    await fs.mkdir(path.join(dir, '.dotai/skills/demo/scripts'), { recursive: true });
    await fs.writeFile(path.join(dir, '.dotai/skills/demo/SKILL.md'), '---\nname: demo\ndescription: Demo.\n---\n\nHi.\n');
    await fs.writeFile(path.join(dir, '.dotai/skills/demo/scripts/old.sh'), 'echo old\n');
    await runSync({ rootDir: dir });
    await fs.rm(path.join(dir, '.dotai/skills/demo/scripts/old.sh'));
    await runImport({ rootDir: dir, sources: ['claude'] });
    expect(await exists(path.join(dir, '.dotai/skills/demo/scripts/old.sh'))).toBe(false);
  });
});

describe('audit', () => {
  it('checks the Codex size limit even when OpenCode generates AGENTS.md first', async () => {
    const dir = await project({ targets: ['opencode', 'codex'] });
    await fs.writeFile(path.join(dir, '.dotai/rules/big.md'), `---\ndescription: Big\n---\n\n${'- line of text\n'.repeat(3000)}`);
    const audit = await runAudit({ rootDir: dir });
    expect(audit.findings.some((f) => f.code === 'codex-byte-limit')).toBe(true);
  });

  it('suggests a clean exact version for an unpinned range', () => {
    const msg = scanMcpSupplyChain({ servers: { a: { command: 'npx', args: ['-y', '@acme/srv@^1.2.3'] } } })[0]?.message ?? '';
    expect(msg).toContain('"@acme/srv@1.2.3"');
    expect(msg).not.toContain('^1.2.3@');
  });

  it('does not report paths of generated tool folders as broken', async () => {
    const dir = await project();
    const issues = await checkMarkdownDrift(dir, 'See `.opencode/skills/x/SKILL.md`, `.agents/rules/y.md` and `.zed/settings.json`.', null);
    expect(issues).toEqual([]);
  });
});

describe('rule globs', () => {
  it('splits quoted globs without brackets', () => {
    expect(parseRuleMarkdown('---\nglobs: "src/**/*.ts", "tests/**/*.ts"\n---\nx', 's').globs).toEqual(['src/**/*.ts', 'tests/**/*.ts']);
  });
  it('keeps a quoted glob with braces as one glob', () => {
    expect(parseRuleMarkdown('---\nglobs: "src/**/*.{ts,tsx}"\n---\nx', 's').globs).toEqual(['src/**/*.{ts,tsx}']);
  });
});

describe('MCP HTTP probe', () => {
  it('resolves ${VAR} in the URL and sends notifications/initialized before tools/list', async () => {
    const methods: string[] = [];
    const srv = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const msg = JSON.parse(body);
        methods.push(msg.method);
        if (msg.method === 'notifications/initialized') {
          res.writeHead(202).end();
          return;
        }
        res.setHeader('Content-Type', 'application/json');
        if (msg.method === 'initialize') {
          res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2024-11-05', capabilities: {} } }));
        } else {
          res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 't', inputSchema: {} }] } }));
        }
      });
    });
    httpServers.push(srv);
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
    process.env.DOTAI_B3_PORT = String((srv.address() as { port: number }).port);
    try {
      const report = await probeMcpServers({ servers: { s: { url: 'http://127.0.0.1:${DOTAI_B3_PORT}/mcp' } } });
      expect(report.servers[0]?.status).toBe('ok');
      expect(methods).toEqual(['initialize', 'notifications/initialized', 'tools/list']);
    } finally {
      delete process.env.DOTAI_B3_PORT;
    }
  });

  it('redacts secrets in error messages returned by a server', async () => {
    const srv = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const msg = JSON.parse(body);
        if (!('id' in msg)) {
          res.writeHead(202).end();
          return;
        }
        res.setHeader('Content-Type', 'application/json');
        res.end(
          msg.method === 'initialize'
            ? JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} })
            : JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: 1, message: 'bad token ghp_abcdefghijklmnopqrstuvwxyz0123456789' } }),
        );
      });
    });
    httpServers.push(srv);
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
    const port = (srv.address() as { port: number }).port;
    const report = await probeMcpServers({ servers: { s: { url: `http://127.0.0.1:${port}/mcp` } } });
    expect(report.servers[0]?.error).toBeDefined();
    expect(report.servers[0]?.error).not.toContain('ghp_abcdefghijklmnopqrstuvwxyz0123456789');
  });
});

describe('GitHub URLs', () => {
  it('decodes percent-encoded paths and still rejects traversal', () => {
    expect(parseAddSource('https://github.com/acme/skills/tree/main/my%20skill').path).toBe('my skill');
    // The URL parser normalizes dot segments like a browser does: it stays inside the repo.
    expect(parseAddSource('https://github.com/acme/skills/tree/main/a/%2e%2e/b').path).toBe('b');
    expect(() => parseAddSource('https://github.com/acme/skills/tree/main/%2e%2e/%2e%2e/other/x')).toThrow();
    expect(() => parseAddSource('https://github.com/acme/skills/tree/main/a%2Fb')).toThrow();
  });
});

describe('dotai add rollback', () => {
  function client(files: Record<string, string>): GitHubClient {
    const blobs = new Map<string, Buffer>();
    const tree: GitTreeEntry[] = [{ path: 'pdf', mode: '040000', type: 'tree', sha: 'd'.repeat(40) }];
    for (const [p, c] of Object.entries(files)) {
      const buf = Buffer.from(c);
      const sha = gitBlobSha(buf);
      blobs.set(sha, buf);
      tree.push({ path: p, mode: '100644', type: 'blob', sha, size: buf.length });
    }
    return {
      resolveCommit: async () => ({ sha: 'f'.repeat(40), ref: 'main' }),
      listTree: async () => tree,
      getBlob: async (_o, _r, sha) => blobs.get(sha)!,
    };
  }
  const SKILL = '---\nname: pdf\ndescription: PDFs.\n---\n\nNew.\n';

  it('restores the previous skill when writing the new one fails', async () => {
    const dir = await project();
    await fs.mkdir(path.join(dir, '.dotai/skills/pdf'), { recursive: true });
    await fs.writeFile(path.join(dir, '.dotai/skills/pdf/SKILL.md'), 'old');
    await expect(
      runAdd({
        rootDir: dir,
        source: 'acme/skills/pdf',
        force: true,
        client: client({ 'pdf/SKILL.md': SKILL, [`pdf/${'a'.repeat(300)}.md`]: 'x' }),
        confirm: async () => true,
      }),
    ).rejects.toThrow();
    expect(await fs.readFile(path.join(dir, '.dotai/skills/pdf/SKILL.md'), 'utf8')).toBe('old');
    expect((await fs.readdir(path.join(dir, '.dotai/skills'))).sort()).toEqual(['pdf']);
  });

  it('fails before writing when sources.json cannot be read', async () => {
    const dir = await project();
    await fs.mkdir(path.join(dir, '.dotai/sources.json'));
    let asked = false;
    await expect(
      runAdd({
        rootDir: dir,
        source: 'acme/skills/pdf',
        client: client({ 'pdf/SKILL.md': SKILL }),
        confirm: async () => (asked = true),
      }),
    ).rejects.toThrow(/sources\.json/);
    expect(asked).toBe(false);
    expect(await exists(path.join(dir, '.dotai/skills/pdf'))).toBe(false);
  });
});

describe('dotai watch', () => {
  it('does not start another sync after close()', async () => {
    const dir = await project({ targets: ['claude'] });
    await fs.writeFile(path.join(dir, '.dotai/rules/a.md'), '---\ndescription: A\n---\n\n- Rule.\n');
    let syncs = 0;
    const handle = startWatch({ rootDir: dir, debounceMs: 0, onSync: () => (syncs += 1) });
    await new Promise((r) => setTimeout(r, 20));
    await fs.writeFile(path.join(dir, '.dotai/rules/a.md'), '---\ndescription: A\n---\n\n- Changed.\n');
    await new Promise((r) => setTimeout(r, 5));
    handle.close();
    const atClose = syncs;
    await new Promise((r) => setTimeout(r, 400));
    // At most the sync already running when close() was called may still report.
    // (How many ran before close() depends on the OS: Windows fires extra events.)
    expect(syncs - atClose).toBeLessThanOrEqual(1);
  });
});

describe('masking is stable', () => {
  it('redacting twice gives the same result', () => {
    const once = redactSecretsInText('--token=myCustomRawSecretToken9988');
    expect(redactSecretsInText(once)).toBe(once);
    expect(once).toContain('myCu****9988');
  });
});
