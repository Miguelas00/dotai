import fs from 'node:fs/promises';
import path from 'node:path';
import { GENERATED_MD_BANNER } from '../adapters/shared.js';
import { formatFrontmatter, parseRuleMarkdown } from '../core/frontmatter.js';
import {
  CONFIG_FILE_NAME,
  DOTAI_DIR_NAME,
  slugifyFilename,
} from '../core/loader.js';
import {
  McpServerConfigSchema,
  SUPPORTED_TARGETS,
  type McpServerConfig,
} from '../types.js';

export interface ImportOptions {
  rootDir: string;
  force?: boolean;
}

export interface ImportResult {
  importedRules: string[];
  importedServers: string[];
  createdConfig: boolean;
}

async function readIfExists(filePath: string): Promise<string | null> {
  try {
    return await fs.readFile(filePath, 'utf8');
  } catch {
    return null;
  }
}

function isGeneratedByDotai(content: string): boolean {
  return content.includes(GENERATED_MD_BANNER);
}

function extractMcpServers(rawJson: string): Record<string, McpServerConfig> {
  const servers: Record<string, McpServerConfig> = {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return servers;
  }

  if (!parsed || typeof parsed !== 'object') return servers;
  const record = parsed as Record<string, unknown>;
  const container =
    (record.mcpServers as Record<string, unknown> | undefined) ??
    (record.servers as Record<string, unknown> | undefined);

  if (!container || typeof container !== 'object') return servers;

  for (const [name, value] of Object.entries(container)) {
    const validated = McpServerConfigSchema.safeParse(value);
    if (validated.success) {
      servers[name] = validated.data;
    }
  }

  return servers;
}

export async function runImport(options: ImportOptions): Promise<ImportResult> {
  const rootDir = path.resolve(options.rootDir);
  const force = Boolean(options.force);
  const dotaiDir = path.join(rootDir, DOTAI_DIR_NAME);
  const rulesDir = path.join(dotaiDir, 'rules');

  await fs.mkdir(rulesDir, { recursive: true });

  const result: ImportResult = {
    importedRules: [],
    importedServers: [],
    createdConfig: false,
  };

  // Ensure config.json exists
  const configPath = path.join(dotaiDir, CONFIG_FILE_NAME);
  if (!(await readIfExists(configPath))) {
    const defaultConfig = `${JSON.stringify(
      {
        targets: [...SUPPORTED_TARGETS],
        rulesDir: 'rules',
        mcpFile: 'mcp.json',
      },
      null,
      2,
    )}\n`;
    await fs.writeFile(configPath, defaultConfig, 'utf8');
    result.createdConfig = true;
  }

  // 1. Collect rule candidates
  const ruleSources: Array<{ slug: string; raw: string; fallbackDesc: string }> =
    [];

  // Multi-file rule directories
  const multiDirs = [
    path.join(rootDir, '.cursor', 'rules'),
    path.join(rootDir, '.agent', 'rules'),
    path.join(rootDir, '.windsurf', 'rules'),
    path.join(rootDir, '.clinerules'),
  ];
  for (const dir of multiDirs) {
    try {
      const entries = await fs.readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile() || !/\.(md|mdc)$/i.test(entry.name)) continue;
        const raw = await fs.readFile(path.join(dir, entry.name), 'utf8');
        if (isGeneratedByDotai(raw)) continue;
        const slug = slugifyFilename(entry.name);
        ruleSources.push({ slug, raw, fallbackDesc: slug });
      }
    } catch {
      // Directory does not exist
    }
  }

  // Single-file rule sources
  const singleFiles: Array<{ rel: string; slug: string; desc: string }> = [
    { rel: '.cursorrules', slug: 'cursorrules', desc: 'Imported from .cursorrules' },
    { rel: 'CLAUDE.md', slug: 'claude', desc: 'Imported from CLAUDE.md' },
    { rel: 'AGENTS.md', slug: 'agents', desc: 'Imported from AGENTS.md' },
    { rel: '.rules', slug: 'zed', desc: 'Imported from .rules' },
    {
      rel: '.github/copilot-instructions.md',
      slug: 'copilot',
      desc: 'Imported from copilot-instructions.md',
    },
  ];

  for (const item of singleFiles) {
    const raw = await readIfExists(path.join(rootDir, ...item.rel.split('/')));
    if (!raw || !raw.trim() || isGeneratedByDotai(raw)) continue;
    ruleSources.push({ slug: item.slug, raw, fallbackDesc: item.desc });
  }

  const seenSlugs = new Set<string>();
  for (const source of ruleSources) {
    if (seenSlugs.has(source.slug)) continue;
    seenSlugs.add(source.slug);

    const destPath = path.join(rulesDir, `${source.slug}.md`);
    if (!force && (await readIfExists(destPath)) !== null) {
      continue;
    }

    const parsed = parseRuleMarkdown(source.raw, source.fallbackDesc);
    const formatted = `${formatFrontmatter({
      description: parsed.description,
      globs: parsed.globs,
      alwaysApply: parsed.alwaysApply,
    })}\n\n${parsed.body}\n`;

    await fs.writeFile(destPath, formatted, 'utf8');
    result.importedRules.push(`${DOTAI_DIR_NAME}/rules/${source.slug}.md`);
  }

  // 2. Collect MCP servers
  const mcpPath = path.join(dotaiDir, 'mcp.json');
  const existingMcpRaw = await readIfExists(mcpPath);
  const mergedServers: Record<string, McpServerConfig> = existingMcpRaw
    ? extractMcpServers(existingMcpRaw)
    : {};

  const mcpSources = [
    '.cursor/mcp.json',
    '.mcp.json',
    '.vscode/mcp.json',
    '.agent/mcp.json',
    '.windsurf/mcp.json',
    '.cline/mcp.json',
  ];

  for (const rel of mcpSources) {
    const raw = await readIfExists(path.join(rootDir, ...rel.split('/')));
    if (!raw) continue;
    const found = extractMcpServers(raw);
    for (const [name, config] of Object.entries(found)) {
      if (force || !(name in mergedServers)) {
        mergedServers[name] = config;
        if (!result.importedServers.includes(name)) {
          result.importedServers.push(name);
        }
      }
    }
  }

  if (result.importedServers.length > 0 || existingMcpRaw === null) {
    const sortedServers = Object.fromEntries(
      Object.entries(mergedServers).sort(([a], [b]) => a.localeCompare(b)),
    );
    await fs.writeFile(
      mcpPath,
      `${JSON.stringify({ servers: sortedServers }, null, 2)}\n`,
      'utf8',
    );
  }

  return result;
}
