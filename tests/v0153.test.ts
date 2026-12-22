import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runAdd } from '../src/commands/add.js';
import { runInit } from '../src/commands/init.js';
import { runLock } from '../src/commands/lock.js';
import { startUiServer, type UiServerHandle } from '../src/commands/ui.js';
import { renderAuditSummaryMarkdown } from '../src/core/github.js';
import { gitBlobSha, type GitHubClient, type GitTreeEntry } from '../src/core/github-source.js';
import { quoteCmdToken } from '../src/core/mcp-probe.js';
import type { AuditResult } from '../src/commands/audit.js';

const dirs: string[] = [];
const servers: UiServerHandle[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
  await Promise.all(dirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })));
});

async function tmp(prefix: string): Promise<string> {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
}

/** A home whose ~/.dotai is a link into a dotfiles folder, with a clean lock. */
async function linkedHome(): Promise<string> {
  const base = await tmp('dotai-153-');
  await runInit({ rootDir: path.join(base, 'seed'), scope: 'global' });
  await fs.mkdir(path.join(base, 'home'));
  await fs.rename(path.join(base, 'seed/.dotai'), path.join(base, 'dotfiles'));
  await fs.symlink(path.join(base, 'dotfiles'), path.join(base, 'home/.dotai'));
  const home = path.join(base, 'home');
  await runLock({ rootDir: home, scope: 'global' });
  return home;
}

describe('global mode with a linked ~/.dotai', () => {
  it('dotai add --global refreshes the lock', async () => {
    const home = await linkedHome();
    const buf = Buffer.from('---\nname: pdf\ndescription: PDFs.\n---\n\nHi.\n');
    const sha = gitBlobSha(buf);
    const tree: GitTreeEntry[] = [
      { path: 'pdf', mode: '040000', type: 'tree', sha: 'd'.repeat(40) },
      { path: 'pdf/SKILL.md', mode: '100644', type: 'blob', sha, size: buf.length },
    ];
    const client: GitHubClient = {
      resolveCommit: async () => ({ sha: 'f'.repeat(40), ref: 'main' }),
      listTree: async () => tree,
      getBlob: async () => buf,
    };
    const res = await runAdd({ rootDir: home, scope: 'global', source: 'acme/skills/pdf', client, confirm: async () => true });
    expect(res.lockUpdated).toBe(true);
  });

  it('the dashboard lock button works in global scope', async () => {
    const home = await linkedHome();
    const projectDir = await tmp('dotai-153-proj-');
    const server = await startUiServer({ projectDir, globalDir: home, port: 0, defaultScope: 'global', open: false });
    servers.push(server);
    const res = await fetch(`${server.url}/api/lock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Dotai-Token': server.csrfToken },
      body: JSON.stringify({ scope: 'global' }),
    });
    expect(res.status).toBe(200);
  });
});

describe('Windows command-line quoting', () => {
  it('doubles backslashes before a quote and at the end', () => {
    expect(quoteCmdToken('C:\\My Dir\\')).toBe('"C:\\My Dir\\\\"');
    expect(quoteCmdToken('say \\"hi\\"')).toBe('"say \\\\\\"hi\\\\\\""');
    expect(quoteCmdToken('a b')).toBe('"a b"');
    expect(quoteCmdToken('C:\\path\\x')).toBe('C:\\path\\x');
  });
});

describe('GitHub job summary table', () => {
  it('escapes backslashes so \\| cannot break out of a cell', () => {
    const result = {
      score: 90,
      budgets: [],
      findings: [{ code: 'x', severity: 'warn', file: 'a', message: 'ends with \\| injected | col' }],
      fixesApplied: [],
      summary: { errors: 0, warnings: 1, infos: 0 },
    } as unknown as AuditResult;
    const row = renderAuditSummaryMarkdown(result).split('\n').find((l) => l.includes('injected'))!;
    // Unescaped pipes (not preceded by an odd run of backslashes) delimit cells: 5 of them.
    const cells = row.split(/(?<!\\)(?:\\\\)*\|/).length - 1;
    expect(row).toContain('\\\\\\|');
    expect(cells).toBe(5);
  });
});
