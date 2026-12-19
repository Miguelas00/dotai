import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { generateFilesForTargets } from '../src/adapters/index.js';
import { renderOpenCodeMcpJson } from '../src/adapters/shared.js';
import { runImport } from '../src/commands/import.js';
import { runInit } from '../src/commands/init.js';
import { detectInstalledTools } from '../src/core/detect.js';
import { runSync } from '../src/commands/sync.js';
import { parseTargetsOption, type SourceBundle } from '../src/types.js';

function makeBundle(overrides: Partial<SourceBundle> = {}): SourceBundle {
  return {
    rootDir: '/repo',
    dotaiDir: '/repo/.dotai',
    config: {
      targets: ['opencode'],
      rulesDir: 'rules',
      skillsDir: 'skills',
      mcpFile: 'mcp.json',
      ignoreFile: 'ignore',
    },
    ignorePatterns: [],
    rules: [
      {
        slug: 'general',
        filePath: '/repo/.dotai/rules/general.md',
        description: 'General standards',
        globs: [],
        alwaysApply: true,
        content: '- Prefer strict TypeScript.',
      },
    ],
    skills: [
      {
        slug: 'review',
        dirPath: '/repo/.dotai/skills/review',
        files: [{ relativePath: 'SKILL.md', content: '---\nname: review\ndescription: Review\n---\nBody\n' }],
      },
    ] as SourceBundle['skills'],
    mcp: {
      servers: {
        local: { command: 'npx', args: ['-y', 'srv'], env: { K: '${TOKEN}' } },
        remote: { url: 'https://x.example/${P}', headers: { A: 'Bearer ${T}' } },
        off: { command: 'echo', args: [], disabled: true },
      },
    },
    ...overrides,
  };
}

describe('opencode target', () => {
  it('renders MCP servers in the OpenCode format with {env:VAR} references', () => {
    const parsed = JSON.parse(renderOpenCodeMcpJson(makeBundle().mcp));
    expect(parsed).toEqual({
      mcp: {
        local: {
          type: 'local',
          command: ['npx', '-y', 'srv'],
          environment: { K: '{env:TOKEN}' },
          enabled: true,
        },
        remote: {
          type: 'remote',
          url: 'https://x.example/{env:P}',
          headers: { A: 'Bearer {env:T}' },
          enabled: true,
        },
      },
    });
  });

  it('writes project files to AGENTS.md, .opencode/skills and opencode.json', () => {
    const files = generateFilesForTargets(makeBundle(), ['opencode']);
    const paths = files.map((f) => f.relativePath).sort();
    expect(paths).toContain('AGENTS.md');
    expect(paths).toContain('.opencode/skills/review/SKILL.md');
    const mcp = files.find((f) => f.relativePath === 'opencode.json');
    expect(mcp?.kind).toBe('mcp');
    expect(mcp?.mergeJsonKey).toBe('mcp');
  });

  it('writes global files under .config/opencode', () => {
    const files = generateFilesForTargets(makeBundle(), ['opencode'], 'global');
    const paths = files.map((f) => f.relativePath).sort();
    expect(paths).toContain('.config/opencode/AGENTS.md');
    expect(paths).toContain('.config/opencode/skills/review/SKILL.md');
    expect(paths).toContain('.config/opencode/opencode.json');
  });

  it('shares AGENTS.md with codex without a conflict', () => {
    const bundle = makeBundle();
    bundle.config.targets = ['codex', 'opencode'];
    const files = generateFilesForTargets(bundle, ['codex', 'opencode']);
    const agents = files.filter((f) => f.relativePath === 'AGENTS.md');
    expect(agents).toHaveLength(1);
    expect(agents[0]?.sharedTargets).toEqual(['opencode']);
  });

  it('is accepted as a project and global target', () => {
    expect(parseTargetsOption('opencode')).toEqual(['opencode']);
    expect(parseTargetsOption('opencode', 'global')).toEqual(['opencode']);
  });
});

describe('opencode config safety', () => {
  const dirs: string[] = [];
  afterEach(async () => {
    await Promise.all(dirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })));
  });

  async function makeProject(): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dotai-opencode-'));
    dirs.push(dir);
    await runInit({ rootDir: dir });
    await fs.writeFile(
      path.join(dir, '.dotai', 'config.json'),
      `${JSON.stringify({ targets: ['opencode'] }, null, 2)}\n`,
    );
    await fs.writeFile(
      path.join(dir, '.dotai', 'mcp.json'),
      `${JSON.stringify({ servers: { fs: { command: 'npx', args: ['-y', 'srv'] } } }, null, 2)}\n`,
    );
    return dir;
  }

  function statusOf(result: Awaited<ReturnType<typeof runSync>>, rel: string) {
    return result.files.find((f) => f.file.relativePath === rel)?.status;
  }

  it('keeps other settings in an existing opencode.json', async () => {
    const dir = await makeProject();
    const configPath = path.join(dir, 'opencode.json');
    await fs.writeFile(configPath, `${JSON.stringify({ model: 'x', theme: 'y' }, null, 2)}\n`);
    await runSync({ rootDir: dir, onConflict: 'skip' });
    const parsed = JSON.parse(await fs.readFile(configPath, 'utf8'));
    expect(parsed.model).toBe('x');
    expect(parsed.theme).toBe('y');
    expect(parsed.mcp.fs).toEqual({ type: 'local', command: ['npx', '-y', 'srv'], enabled: true });
  });

  it('does not touch an opencode.json with comments', async () => {
    const dir = await makeProject();
    const configPath = path.join(dir, 'opencode.json');
    const original = '{\n  // my model\n  "model": "x"\n}\n';
    await fs.writeFile(configPath, original);
    const result = await runSync({ rootDir: dir, onConflict: 'skip' });
    expect(await fs.readFile(configPath, 'utf8')).toBe(original);
    expect(statusOf(result, 'opencode.json')).toBe('conflict');
  });

  it('does not create opencode.json next to an existing opencode.jsonc', async () => {
    const dir = await makeProject();
    await fs.writeFile(path.join(dir, 'opencode.jsonc'), '{\n  // mine\n}\n');
    const result = await runSync({ rootDir: dir, onConflict: 'overwrite' });
    await expect(fs.access(path.join(dir, 'opencode.json'))).rejects.toThrow();
    expect(statusOf(result, 'opencode.json')).toBe('conflict');
    expect(result.files.find((f) => f.file.relativePath === 'opencode.json')?.blockedBy).toBe(
      'opencode.jsonc',
    );
  });
});

describe('opencode import and detection', () => {
  const dirs: string[] = [];
  afterEach(async () => {
    await Promise.all(dirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })));
  });

  async function tmp(): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dotai-opencode-import-'));
    dirs.push(dir);
    return dir;
  }

  it('imports MCP servers from opencode.json into the canonical format', async () => {
    const dir = await tmp();
    await fs.writeFile(
      path.join(dir, 'opencode.json'),
      JSON.stringify({
        model: 'x',
        mcp: {
          local: {
            type: 'local',
            command: ['npx', '-y', 'srv'],
            environment: { K: '{env:TOKEN}' },
            enabled: true,
          },
          remote: {
            type: 'remote',
            url: 'https://x.example/{env:P}',
            headers: { A: 'Bearer {env:T}' },
          },
          off: { type: 'local', command: ['echo'], enabled: false },
          broken: { enabled: true },
        },
      }),
    );
    const result = await runImport({ rootDir: dir, sources: ['opencode'] });
    expect(result.importedServers.sort()).toEqual(['local', 'off', 'remote']);
    const mcp = JSON.parse(await fs.readFile(path.join(dir, '.dotai', 'mcp.json'), 'utf8'));
    expect(mcp.servers).toEqual({
      local: { command: 'npx', args: ['-y', 'srv'], env: { K: '${TOKEN}' } },
      off: { command: 'echo', args: [], disabled: true },
      remote: { url: 'https://x.example/${P}', headers: { A: 'Bearer ${T}' } },
    });
  });

  it('imports skills from .opencode/skills and rules from AGENTS.md', async () => {
    const dir = await tmp();
    await fs.mkdir(path.join(dir, '.opencode', 'skills', 'foo'), { recursive: true });
    await fs.writeFile(
      path.join(dir, '.opencode', 'skills', 'foo', 'SKILL.md'),
      '---\nname: foo\ndescription: Foo skill\n---\nDo foo.\n',
    );
    await fs.writeFile(path.join(dir, 'AGENTS.md'), '# Rules\n\n- Be nice.\n');
    const result = await runImport({ rootDir: dir, sources: ['opencode'] });
    expect(result.importedSkills).toContain('.dotai/skills/foo/SKILL.md');
    expect(result.importedRules).toContain('.dotai/rules/agents.md');
  });

  it('detects OpenCode only when opencode.json has MCP servers', async () => {
    const withMcp = await tmp();
    await fs.writeFile(
      path.join(withMcp, 'opencode.json'),
      JSON.stringify({ mcp: { a: { type: 'local', command: ['x'] } } }),
    );
    const without = await tmp();
    await fs.writeFile(path.join(without, 'opencode.json'), JSON.stringify({ model: 'x' }));

    const found = (await detectInstalledTools(withMcp)).find((t) => t.target === 'opencode');
    expect(found?.detected).toBe(true);
    expect(found?.mcpCount).toBe(1);
    const notFound = (await detectInstalledTools(without)).find((t) => t.target === 'opencode');
    expect(notFound?.detected).toBe(false);
  });
});
