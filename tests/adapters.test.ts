import { describe, expect, it } from 'vitest';
import { generateFilesForTargets } from '../src/adapters/index.js';
import type { SourceBundle } from '../src/types.js';

const mockBundle: SourceBundle = {
  rootDir: '/repo',
  dotaiDir: '/repo/.dotai',
  config: {
    targets: [
      'cursor',
      'claude',
      'gemini',
      'copilot',
      'codex',
      'antigravity',
      'windsurf',
      'cline',
      'zed',
    ],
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
      globs: ['src/**/*.ts'],
      alwaysApply: true,
      content: '- Prefer strict TypeScript.',
    },
  ],
  skills: [],
  mcp: {
    servers: {
      filesystem: {
        command: 'npx',
        args: ['-y', '@modelcontextprotocol/server-filesystem', '.'],
        env: { NODE_ENV: 'development' },
      },
      remote: {
        url: 'https://mcp.example.com/sse',
        headers: { Authorization: 'Bearer token' },
      },
      disabledServer: {
        command: 'echo',
        args: ['ignored'],
        disabled: true,
      },
    },
  },
};

describe('target adapters', () => {
  it('generates rules and MCP configs for all 9 targets', () => {
    const files = generateFilesForTargets(mockBundle);
    const paths = files.map((f) => f.relativePath);

    expect(paths).toEqual([
      '.cursor/rules/general.mdc',
      '.cursor/mcp.json',
      'CLAUDE.md',
      '.mcp.json',
      'GEMINI.md',
      '.gemini/settings.json',
      '.github/copilot-instructions.md',
      '.vscode/mcp.json',
      'AGENTS.md',
      '.codex/config.toml',
      '.agents/rules/general.md',
      '.agent/mcp.json',
      '.windsurf/rules/general.md',
      '.windsurf/mcp.json',
      '.clinerules/general.md',
      '.cline/mcp.json',
      '.rules',
      '.zed/settings.json',
    ]);
  });

  it('formats Gemini CLI MCP in .gemini/settings.json with mcpServers', () => {
    const files = generateFilesForTargets(mockBundle, ['gemini']);
    const geminiSettings = files.find(
      (f) => f.relativePath === '.gemini/settings.json',
    );
    expect(geminiSettings).toBeDefined();
    const parsed = JSON.parse(geminiSettings!.content);
    expect(parsed.mcpServers.filesystem.command).toBe('npx');
    expect(parsed.mcpServers.remote.url).toBe('https://mcp.example.com/sse');
  });

  it('formats Zed context_servers properly', () => {
    const files = generateFilesForTargets(mockBundle, ['zed']);
    const zedSettings = files.find((f) => f.relativePath === '.zed/settings.json');
    expect(zedSettings).toBeDefined();
    const parsed = JSON.parse(zedSettings!.content);
    expect(parsed.context_servers.filesystem.command.path).toBe('npx');
    expect(parsed.context_servers.remote.url).toBe('https://mcp.example.com/sse');
  });

  it('excludes disabled MCP servers from all generated MCP files', () => {
    const files = generateFilesForTargets(mockBundle);
    const mcpFiles = files.filter((f) => f.kind === 'mcp');

    for (const file of mcpFiles) {
      expect(file.content).not.toContain('disabledServer');
      expect(file.content).toContain('filesystem');
      expect(file.content).toContain('remote');
    }
  });

  it('formats VS Code/Copilot MCP with explicit server types', () => {
    const files = generateFilesForTargets(mockBundle, ['copilot']);
    const vscodeMcp = files.find((f) => f.relativePath === '.vscode/mcp.json');
    expect(vscodeMcp).toBeDefined();

    const parsed = JSON.parse(vscodeMcp!.content);
    expect(parsed.servers.filesystem.type).toBe('stdio');
    expect(parsed.servers.remote.type).toBe('http');
  });

  it('formats Codex MCP as valid TOML blocks', () => {
    const files = generateFilesForTargets(mockBundle, ['codex']);
    const toml = files.find((f) => f.relativePath === '.codex/config.toml');
    expect(toml).toBeDefined();
    expect(toml!.content).toContain('[mcp_servers.filesystem]');
    expect(toml!.content).toContain('command = "npx"');
    expect(toml!.content).toContain('[mcp_servers.filesystem.env]');
    expect(toml!.content).toContain('NODE_ENV = "development"');
    expect(toml!.content).toContain('[mcp_servers.remote]');
    expect(toml!.content).toContain('url = "https://mcp.example.com/sse"');
    expect(toml!.content).toContain('[mcp_servers.remote.http_headers]');
  });
});
