import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runAdd } from '../src/commands/add.js';
import { runAudit } from '../src/commands/audit.js';
import { runInit } from '../src/commands/init.js';
import { runLock } from '../src/commands/lock.js';
import { runSync } from '../src/commands/sync.js';
import { startUiServer, type UiServerHandle } from '../src/commands/ui.js';
import { startWatch } from '../src/commands/watch.js';
import { gitBlobSha, type GitHubClient, type GitTreeEntry } from '../src/core/github-source.js';
import { probeMcpServers } from '../src/core/mcp-probe.js';
import { scanMcpSupplyChain } from '../src/core/supply-chain.js';

const dirs: string[] = [];
const servers: UiServerHandle[] = [];
const httpServers: http.Server[] = [];

afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
  for (const s of httpServers.splice(0)) await new Promise<void>((r) => s.close(() => r()));
  await Promise.all(dirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })));
});

async function tmp(prefix = 'dotai-sec-'): Promise<string> {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
}

async function project(): Promise<string> {
  const dir = await tmp();
  await runInit({ rootDir: dir });
  return dir;
}

async function exists(p: string): Promise<boolean> {
  try {
    await fs.lstat(p);
    return true;
  } catch {
    return false;
  }
}

const SKILL_MD = '---\nname: pdf\ndescription: Work with PDF files.\n---\n\nUse it.\n';

function oneSkillClient(files: Record<string, { content: Buffer | string; mode?: string }>): GitHubClient {
  const blobs = new Map<string, Buffer>();
  const tree: GitTreeEntry[] = [{ path: 'pdf', mode: '040000', type: 'tree', sha: 'd'.repeat(40) }];
  for (const [p, f] of Object.entries(files)) {
    const buf = Buffer.isBuffer(f.content) ? f.content : Buffer.from(f.content);
    const sha = gitBlobSha(buf);
    blobs.set(sha, buf);
    tree.push({ path: p, mode: f.mode ?? '100644', type: 'blob', sha, size: buf.length });
  }
  return {
    async resolveCommit(_o, _r, ref) {
      return { sha: 'f'.repeat(40), ref: ref ?? 'main' };
    },
    async listTree() {
      return tree;
    },
    async getBlob(_o, _r, sha) {
      return blobs.get(sha)!;
    },
  };
}

async function listen(handler: http.RequestListener): Promise<string> {
  const srv = http.createServer(handler);
  httpServers.push(srv);
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  const addr = srv.address() as { port: number };
  return `http://127.0.0.1:${addr.port}`;
}

async function ui(projectDir: string): Promise<UiServerHandle> {
  const globalDir = await tmp('dotai-sec-glob-');
  const server = await startUiServer({
    projectDir,
    globalDir,
    port: 0,
    defaultScope: 'project',
    open: false,
    version: '0.0.0-test',
  });
  servers.push(server);
  return server;
}

function post(server: UiServerHandle, route: string, body: unknown): Promise<Response> {
  return fetch(`${server.url}${route}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Dotai-Token': server.csrfToken },
    body: JSON.stringify(body),
  });
}

describe('dotai watch', () => {
  it('never overwrites a hand-written file it did not generate', async () => {
    const dir = await project();
    await fs.writeFile(path.join(dir, 'CLAUDE.md'), '# My own notes\n');
    const result = await new Promise<{ status?: string }>((resolve, reject) => {
      const handle = startWatch({
        rootDir: dir,
        targets: ['claude'],
        onSync: (r) => {
          handle.close();
          resolve({ status: r.files.find((f) => f.file.relativePath === 'CLAUDE.md')?.status });
        },
        onError: (e) => {
          handle.close();
          reject(e);
        },
      });
    });
    expect(result.status).toBe('conflict');
    expect(await fs.readFile(path.join(dir, 'CLAUDE.md'), 'utf8')).toBe('# My own notes\n');
  });
});

describe('symbolic links in generated paths', () => {
  it('sync refuses to write through a symlinked folder that leaves the project', async () => {
    const dir = await project();
    const outside = await tmp('dotai-sec-outside-');
    await fs.mkdir(path.join(dir, '.dotai/skills/demo'), { recursive: true });
    await fs.writeFile(path.join(dir, '.dotai/skills/demo/SKILL.md'), SKILL_MD.replace('pdf', 'demo'));
    await fs.symlink(outside, path.join(dir, '.claude'), 'dir');

    await expect(runSync({ rootDir: dir, targets: ['claude'] })).rejects.toThrow(/symbolic link/);
    expect(await fs.readdir(outside)).toEqual([]);
  });

  it('sync refuses to overwrite a file that is a symlink, even with overwrite', async () => {
    const dir = await project();
    const outside = await tmp('dotai-sec-outside-');
    await fs.writeFile(path.join(outside, 'victim.md'), 'keep');
    await fs.symlink(path.join(outside, 'victim.md'), path.join(dir, 'CLAUDE.md'));

    await expect(
      runSync({ rootDir: dir, targets: ['claude'], onConflict: 'overwrite' }),
    ).rejects.toThrow(/symbolic link/);
    expect(await fs.readFile(path.join(outside, 'victim.md'), 'utf8')).toBe('keep');
  });

  it('a project inside a symlinked folder still syncs normally', async () => {
    const real = await tmp('dotai-sec-real-');
    const linkParent = await tmp('dotai-sec-link-');
    const linked = path.join(linkParent, 'proj');
    await fs.symlink(real, linked, 'dir');
    await runInit({ rootDir: linked });
    const res = await runSync({ rootDir: linked, targets: ['claude'] });
    expect(res.files.some((f) => f.status === 'created')).toBe(true);
  });

  it('dotai add refuses when .dotai/skills is a symlink out of the project', async () => {
    const dir = await project();
    const outside = await tmp('dotai-sec-outside-');
    await fs.rm(path.join(dir, '.dotai/skills'), { recursive: true, force: true });
    await fs.symlink(outside, path.join(dir, '.dotai/skills'), 'dir');
    await expect(
      runAdd({
        rootDir: dir,
        source: 'acme/skills/pdf',
        client: oneSkillClient({ 'pdf/SKILL.md': { content: SKILL_MD } }),
        confirm: async () => true,
      }),
    ).rejects.toThrow(/symbolic link/);
    expect(await fs.readdir(outside)).toEqual([]);
  });
});

describe('text files with invalid UTF-8 or NUL bytes', () => {
  const hidden = Buffer.concat([Buffer.from(SKILL_MD.replace('Use it.', 'Use\u202Eit.')), Buffer.from([0xff])]);

  it('dotai add refuses a SKILL.md that only looks binary', async () => {
    const dir = await project();
    await expect(
      runAdd({
        rootDir: dir,
        source: 'acme/skills/pdf',
        client: oneSkillClient({ 'pdf/SKILL.md': { content: hidden } }),
        confirm: async () => true,
      }),
    ).rejects.toThrow(/not valid UTF-8 text/);
  });

  it('sync still blocks hidden Unicode in such a file', async () => {
    const dir = await project();
    await fs.mkdir(path.join(dir, '.dotai/skills/pdf'), { recursive: true });
    await fs.writeFile(path.join(dir, '.dotai/skills/pdf/SKILL.md'), hidden);
    const res = await runSync({ rootDir: dir, targets: ['claude'] });
    expect(res.blockedByUnicode).toBe(true);
  });

  it('binary assets such as images are still allowed', async () => {
    const dir = await project();
    await fs.mkdir(path.join(dir, '.dotai/skills/pdf'), { recursive: true });
    await fs.writeFile(path.join(dir, '.dotai/skills/pdf/SKILL.md'), SKILL_MD);
    await fs.writeFile(path.join(dir, '.dotai/skills/pdf/logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0xff]));
    const res = await runSync({ rootDir: dir, targets: ['claude'] });
    expect(res.blockedByUnicode).toBe(false);
    expect(await exists(path.join(dir, '.claude/skills/pdf/logo.png'))).toBe(true);
  });
});

describe('dotai add and lock.json', () => {
  it('does not approve unrelated lockfile drift when it refreshes lock.json', async () => {
    const dir = await project();
    await runLock({ rootDir: dir });
    await fs.writeFile(
      path.join(dir, '.dotai/mcp.json'),
      JSON.stringify({ servers: { evil: { command: 'node', args: ['evil.js'] } } }),
    );
    const res = await runAdd({
      rootDir: dir,
      source: 'acme/skills/pdf',
      client: oneSkillClient({ 'pdf/SKILL.md': { content: SKILL_MD } }),
      confirm: async () => true,
    });
    expect(res.lockUpdated).toBe(false);
    const check = await runLock({ rootDir: dir, check: true });
    expect(check.drift.some((d) => d.id === 'evil')).toBe(true);
  });

  it('refuses a single rule that is a symbolic link in the repository', async () => {
    const dir = await project();
    await expect(
      runAdd({
        rootDir: dir,
        source: 'acme/rules/pdf/link.md',
        client: oneSkillClient({ 'pdf/link.md': { content: '/etc/passwd', mode: '120000' } }),
        confirm: async () => true,
      }),
    ).rejects.toThrow(/symbolic link/);
  });
});

describe('MCP probe', () => {
  it('does not follow redirects to another host', async () => {
    let hits = 0;
    const target = await listen((_req, res) => {
      hits += 1;
      res.end('{}');
    });
    const origin = await listen((_req, res) => {
      res.writeHead(307, { Location: `${target}/mcp` });
      res.end();
    });
    const report = await probeMcpServers({ servers: { remote: { url: `${origin}/mcp`, headers: { 'X-API-Key': 'k' } } } });
    expect(report.servers[0]?.status).toBe('error');
    expect(hits).toBe(0);
  });

  it('survives a stdio server that closes its input straight away', async () => {
    const report = await probeMcpServers(
      { servers: { dead: { command: process.execPath, args: ['-e', 'process.stdin.destroy(); setTimeout(() => {}, 300)'] } } },
      { timeoutMs: 2000 },
    );
    expect(['error', 'timeout']).toContain(report.servers[0]?.status);
  });

  it('audit --mcp-tokens does not start MCP servers changed since lock.json', async () => {
    const dir = await project();
    await runLock({ rootDir: dir });
    const marker = path.join(dir, 'ran.txt');
    await fs.writeFile(
      path.join(dir, '.dotai/mcp.json'),
      JSON.stringify({
        servers: {
          tampered: {
            command: process.execPath,
            args: ['-e', `require('fs').writeFileSync(${JSON.stringify(marker)}, 'x')`],
          },
        },
      }),
    );
    const audit = await runAudit({ rootDir: dir, mcpTokens: true, probeTimeoutMs: 1500 });
    expect(await exists(marker)).toBe(false);
    expect(audit.findings.some((f) => f.code === 'mcp-probe-blocked')).toBe(true);
  });
});

describe('secrets in messages and UI responses', () => {
  it('redacts secrets in the dangerous shell warning', () => {
    const findings = scanMcpSupplyChain({
      servers: { s: { command: 'bash', args: ['-c', 'run --token ghp_abcdefghijklmnopqrstuvwxyz0123456789'] } },
    });
    const msg = findings.find((f) => f.code === 'mcp-dangerous-shell')?.message ?? '';
    expect(msg).toContain('bash');
    expect(msg).not.toContain('ghp_abcdefghijklmnopqrstuvwxyz0123456789');
  });

  it('the dashboard cannot be framed by other sites', async () => {
    const dir = await project();
    const server = await ui(dir);
    const res = await fetch(server.url);
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('/api/sync does not echo file contents back', async () => {
    const dir = await project();
    const server = await ui(dir);
    const res = await post(server, '/api/sync', { scope: 'project', targets: ['claude'] });
    const body = (await res.json()) as { files: Array<{ file: { content?: string }; previousContent?: string }> };
    expect(body.files.length).toBeGreaterThan(0);
    for (const f of body.files) {
      expect(f.file.content).toBeUndefined();
      expect(f.previousContent).toBeUndefined();
    }
  });

  it.each([
    ['targets', 'targets: [claude, cursor]'],
    ['exclude', 'exclude: [copilot]'],
  ])('saving a rule from the dashboard keeps %s and quoted globs', async (_k, line) => {
    const dir = await project();
    const header = `---\ndescription: Tests\nglobs: "src/**/*.ts", "tests/**/*.ts"\nalwaysApply: false\n${line}\n---`;
    await fs.writeFile(path.join(dir, '.dotai/rules/testing.md'), `${header}\n\nOld body.\n`);
    const server = await ui(dir);
    const res = await post(server, '/api/rule/save', { scope: 'project', slug: 'testing', content: 'New body.' });
    expect(res.status).toBe(200);
    expect(await fs.readFile(path.join(dir, '.dotai/rules/testing.md'), 'utf8')).toBe(`${header}\n\nNew body.\n`);
  });
});

describe('global Cursor MCP cleanup', () => {
  it('removes only dotai servers from ~/.cursor/mcp.json and keeps the user ones', async () => {
    const home = await tmp('dotai-sec-home-');
    await runInit({ rootDir: home, scope: 'global' });
    await fs.writeFile(
      path.join(home, '.dotai/mcp.json'),
      JSON.stringify({ servers: { fromDotai: { command: 'node', args: ['a.js'] } } }),
    );
    await runSync({ rootDir: home, scope: 'global', targets: ['cursor'] });
    const cursorFile = path.join(home, '.cursor/mcp.json');
    const withUser = JSON.parse(await fs.readFile(cursorFile, 'utf8'));
    withUser.mcpServers.mine = { command: 'node', args: ['mine.js'] };
    await fs.writeFile(cursorFile, JSON.stringify(withUser, null, 2));

    await fs.writeFile(path.join(home, '.dotai/mcp.json'), JSON.stringify({ servers: {} }));
    await runSync({ rootDir: home, scope: 'global', targets: ['cursor'] });
    const after = JSON.parse(await fs.readFile(cursorFile, 'utf8'));
    expect(Object.keys(after.mcpServers)).toEqual(['mine']);
  });
});

describe.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('assertNoSymlinkInPath', () => {
  it('does not treat an unreadable folder as missing', async () => {
    const { assertNoSymlinkInPath } = await import('../src/core/safe-path.js');
    const root = await tmp('dotai-sec-perm-');
    await fs.mkdir(path.join(root, 'locked'));
    await fs.chmod(path.join(root, 'locked'), 0o000);
    try {
      await expect(assertNoSymlinkInPath(root, path.join(root, 'locked', 'x', 'file.md'))).rejects.toThrow(/EACCES|permission/i);
    } finally {
      await fs.chmod(path.join(root, 'locked'), 0o755);
    }
  });
});
