import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AuditFinding, AuditResult } from '../src/commands/audit.js';
import { runAudit } from '../src/commands/audit.js';
import { runInit } from '../src/commands/init.js';
import {
  emitGithubAuditOutput,
  escapeAnnotationData,
  escapeAnnotationProperty,
  formatGithubAnnotations,
  renderAuditSummaryMarkdown,
} from '../src/core/github.js';

const finding = (overrides: Partial<AuditFinding> = {}): AuditFinding => ({
  code: 'mcp-hardcoded-secret',
  severity: 'error',
  file: '.dotai/mcp.json',
  message: 'Hardcoded secret',
  ...overrides,
});

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })));
});

async function tmp(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dotai-gh-'));
  dirs.push(dir);
  return dir;
}

describe('GitHub annotations', () => {
  it('escapes workflow command data and properties', () => {
    expect(escapeAnnotationData('50% done\r\nnext')).toBe('50%25 done%0D%0Anext');
    expect(escapeAnnotationProperty('a:b,c%\n')).toBe('a%3Ab%2Cc%25%0A');
  });

  it('maps severities to error, warning and notice', () => {
    const lines = formatGithubAnnotations(
      [
        finding(),
        finding({ severity: 'warn', code: 'broken-path', message: 'w' }),
        finding({ severity: 'info', code: 'always-apply-tax', message: 'i' }),
      ],
      { rootDir: '/ws', workspace: '/ws' },
    );
    expect(lines[0]).toBe(
      '::error file=.dotai/mcp.json,title=dotai audit (mcp-hardcoded-secret)::Hardcoded secret',
    );
    expect(lines[1]?.startsWith('::warning ')).toBe(true);
    expect(lines[2]?.startsWith('::notice ')).toBe(true);
  });

  it('makes paths relative to the workspace when the project is in a subfolder', () => {
    const [line] = formatGithubAnnotations([finding()], {
      rootDir: path.join('/ws', 'packages', 'app'),
      workspace: '/ws',
    });
    expect(line).toContain('file=packages/app/.dotai/mcp.json,');
  });
});

describe('audit step summary', () => {
  it('renders score, counts and one row per finding without breaking the table', () => {
    const result: AuditResult = {
      score: 72,
      budgets: [],
      findings: [finding({ message: 'a | b' })],
      fixesApplied: [],
      summary: { errors: 1, warnings: 0, infos: 0 },
    };
    const md = renderAuditSummaryMarkdown(result);
    expect(md).toContain('72/100');
    expect(md).toContain('1 error(s), 0 warning(s), 0 info(s)');
    expect(md).toContain('a \\| b');
    expect(md).toContain('`.dotai/mcp.json`');
  });

  it('writes annotations and appends the summary for a real audit', async () => {
    const dir = await tmp();
    await runInit({ rootDir: dir });
    await fs.writeFile(
      path.join(dir, '.dotai', 'mcp.json'),
      JSON.stringify({
        servers: { gh: { command: 'npx', args: [], env: { GITHUB_TOKEN: 'ghp_1234567890abcdefghij123456' } } },
      }),
    );
    const result = await runAudit({ rootDir: dir });
    const summaryPath = path.join(dir, 'summary.md');
    await fs.writeFile(summaryPath, '# earlier step\n');
    const logged: string[] = [];

    await emitGithubAuditOutput(result, {
      rootDir: dir,
      env: { GITHUB_WORKSPACE: dir, GITHUB_STEP_SUMMARY: summaryPath },
      log: (line) => logged.push(line),
    });

    expect(logged.some((l) => l.startsWith('::error file=.dotai/mcp.json,'))).toBe(true);
    const summary = await fs.readFile(summaryPath, 'utf8');
    expect(summary.startsWith('# earlier step\n')).toBe(true);
    expect(summary).toContain('mcp-hardcoded-secret');
  });

  it('skips the summary when GITHUB_STEP_SUMMARY is not set', async () => {
    const logged: string[] = [];
    await emitGithubAuditOutput(
      { score: 100, budgets: [], findings: [], fixesApplied: [], summary: { errors: 0, warnings: 0, infos: 0 } },
      { rootDir: '/ws', env: {}, log: (line) => logged.push(line) },
    );
    expect(logged).toEqual([]);
  });
});

describe('action.yml', () => {
  const actionPath = path.join(import.meta.dirname, '..', 'action.yml');

  /** Lines inside `run: |` blocks of the composite action. */
  function runBlockLines(yaml: string): string[] {
    const lines = yaml.replace(/\r\n/g, '\n').split('\n');
    const inside: string[] = [];
    let blockIndent: number | null = null;
    for (const line of lines) {
      const indent = line.length - line.trimStart().length;
      if (blockIndent !== null) {
        if (line.trim() === '' || indent > blockIndent) {
          inside.push(line);
          continue;
        }
        blockIndent = null;
      }
      const match = /^(\s*)(?:- )?run: \|/.exec(line);
      if (match) blockIndent = indent;
    }
    return inside;
  }

  it('has the Marketplace metadata: a distinct name, description and branding', async () => {
    const yaml = await fs.readFile(actionPath, 'utf8').then((t) => t.replace(/\r\n/g, '\n'));
    expect(yaml).toMatch(/^name: dotai Sync & Audit$/m);
    expect(yaml).toMatch(/^description: .{20,125}$/m);
    expect(yaml).toMatch(/^branding:\n  icon: [a-z-]+\n  color: [a-z]+$/m);
  });

  it('declares the documented inputs', async () => {
    const yaml = await fs.readFile(actionPath, 'utf8');
    for (const input of ['version', 'package', 'check-sync', 'audit', 'strict', 'targets', 'working-directory']) {
      expect(yaml).toMatch(new RegExp(`^  ${input}:$`, 'm'));
    }
    expect(yaml).toMatch(/^\s+using: composite$/m);
  });

  it('pins every third-party action to a full commit SHA', async () => {
    const files = [
      actionPath,
      path.join(import.meta.dirname, '..', '.github', 'workflows', 'ci.yml'),
      path.join(import.meta.dirname, '..', '.github', 'workflows', 'publish.yml'),
      path.join(import.meta.dirname, '..', '.github', 'workflows', 'codeql.yml'),
    ];
    for (const file of files) {
      const yaml = await fs.readFile(file, 'utf8');
      const uses = [...yaml.matchAll(/uses:\s*([^\s#]+)/g)].map((m) => m[1]!).filter((u) => !u.startsWith('./'));
      expect(uses.length, file).toBeGreaterThan(0);
      for (const ref of uses) expect(ref, file).toMatch(/@[0-9a-f]{40}$/);
    }
  });

  it('gives CI workflows read-only repository permissions by default', async () => {
    for (const name of ['ci.yml', 'codeql.yml']) {
      const yaml = await fs.readFile(path.join(import.meta.dirname, '..', '.github', 'workflows', name), 'utf8');
      expect(yaml.replace(/\r\n/g, '\n'), name).toMatch(/^permissions:\n  contents: read$/m);
    }
  });

  it('never expands ${{ }} expressions inside shell scripts', async () => {
    const yaml = await fs.readFile(actionPath, 'utf8');
    const scriptLines = runBlockLines(yaml);
    expect(scriptLines.length).toBeGreaterThan(10);
    expect(scriptLines.filter((l) => l.includes('${{'))).toEqual([]);
  });
});

describe.skipIf(process.platform === 'win32')('action.yml input validation', () => {
  async function prepare(workdir: string, cwd: string, extra: Record<string, string> = {}): Promise<number> {
    const yaml = await fs.readFile(path.join(import.meta.dirname, '..', 'action.yml'), 'utf8');
    const start = yaml.indexOf('      run: |\n') + '      run: |\n'.length;
    const end = yaml.indexOf('\n    - name:', start);
    const script = yaml
      .slice(start, end)
      .split('\n')
      .map((l) => l.slice(8))
      .join('\n');
    const { spawnSync } = await import('node:child_process');
    const res = spawnSync('bash', ['-c', script], {
      cwd,
      env: {
        PATH: process.env.PATH,
        GITHUB_OUTPUT: path.join(cwd, 'out.txt'),
        INPUT_VERSION: '',
        INPUT_PACKAGE: '',
        INPUT_CHECK_SYNC: 'true',
        INPUT_AUDIT: 'true',
        INPUT_STRICT: 'false',
        INPUT_TARGETS: '',
        INPUT_WORKDIR: workdir,
        ACTION_REF: 'main',
        ...extra,
      },
    });
    return res.status ?? -1;
  }

  async function outputs(cwd: string): Promise<string> {
    return fs.readFile(path.join(cwd, 'out.txt'), 'utf8').catch(() => '');
  }

  it('uses the version in package.json when the action is pinned by commit SHA', async () => {
    const dir = await tmp();
    const actionDir = path.join(dir, 'action');
    await fs.mkdir(actionDir);
    await fs.writeFile(path.join(actionDir, 'package.json'), JSON.stringify({ version: '9.8.7' }));
    const status = await prepare('.', dir, { ACTION_REF: 'a'.repeat(40), ACTION_PATH: actionDir });
    expect(status).toBe(0);
    expect(await outputs(dir)).toContain('package=@miguelass/dotai@9.8.7\n');
  });

  it('still uses latest for branch refs', async () => {
    const dir = await tmp();
    expect(await prepare('.', dir, { ACTION_REF: 'main', ACTION_PATH: dir })).toBe(0);
    expect(await outputs(dir)).toContain('package=@miguelass/dotai@latest\n');
  });

  it('rejects a package input with line breaks (no injection into GITHUB_OUTPUT)', async () => {
    const dir = await tmp();
    expect(await prepare('.', dir, { INPUT_PACKAGE: 'x\nneeds-node=false' })).toBe(1);
    expect(await outputs(dir)).not.toContain('needs-node=false\nneeds-node');
  });

  it('rejects Windows-style absolute or backslash working directories', async () => {
    const dir = await tmp();
    await fs.mkdir(path.join(dir, 'a'), { recursive: true });
    expect(await prepare('C:\\Windows', dir)).toBe(1);
    expect(await prepare('a\\..\\..', dir)).toBe(1);
  });

  it('accepts folder names containing two dots and rejects parent-directory segments', async () => {
    const dir = await tmp();
    await fs.mkdir(path.join(dir, 'packages', 'foo..bar'), { recursive: true });
    await fs.mkdir(path.join(dir, 'a', 'b'), { recursive: true });
    expect(await prepare('packages/foo..bar', dir)).toBe(0);
    expect(await prepare('a/../a/b', dir)).toBe(1);
    expect(await prepare('..', path.join(dir, 'a'))).toBe(1);
    expect(await prepare(dir, dir)).toBe(1);
  });
});
