import { describe, expect, it } from 'vitest';
import { generateFilesForTargets } from '../src/adapters/index.js';
import { renderOpenCodeMcpJson } from '../src/adapters/shared.js';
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
