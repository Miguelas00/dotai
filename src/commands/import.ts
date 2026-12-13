import fs from 'node:fs/promises';
import path from 'node:path';
import {
  GENERATED_MD_BANNER,
  stripMarkdownBanner,
} from '../adapters/shared.js';
import { formatFrontmatter, parseRuleMarkdown } from '../core/frontmatter.js';
import {
  CONFIG_FILE_NAME,
  DOTAI_DIR_NAME,
  slugifyFilename,
} from '../core/loader.js';
import type {
  ImportConflictDecision,
  ImportSkillConflictInfo,
} from '../core/prompt.js';
import {
  GLOBAL_SUPPORTED_TARGETS,
  McpServerConfigSchema,
  SUPPORTED_TARGETS,
  type McpServerConfig,
  type SyncScope,
} from '../types.js';

export interface ImportOptions {
  rootDir: string;
  force?: boolean;
  scope?: SyncScope;
  resolveSkillConflict?: (
    info: ImportSkillConflictInfo,
  ) => Promise<ImportConflictDecision>;
}

export interface ImportResult {
  importedRules: string[];
  importedSkills: string[];
  importedServers: string[];
  skillConflicts: string[];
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

async function listSkillFilesRecursive(
  baseDir: string,
  currentDir: string,
): Promise<Array<{ rel: string; content: string }>> {
  let entries: Array<{ name: string; isFile(): boolean; isDirectory(): boolean }>;
  try {
    entries = await fs.readdir(currentDir, { withFileTypes: true });
  } catch {
    return [];
  }

  entries.sort((a, b) => a.name.localeCompare(b.name));
  const collected: Array<{ rel: string; content: string }> = [];

  for (const entry of entries) {
    const fullPath = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      collected.push(...(await listSkillFilesRecursive(baseDir, fullPath)));
    } else if (entry.isFile()) {
      const rel = path.relative(baseDir, fullPath).split(path.sep).join('/');
      const raw = await fs.readFile(fullPath, 'utf8');
      collected.push({ rel, content: raw.replace(/\r\n/g, '\n') });
    }
  }

  return collected;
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
  const scope: SyncScope = options.scope ?? 'project';
  const isGlobal = scope === 'global';
  const dotaiDir = path.join(rootDir, DOTAI_DIR_NAME);
  const rulesDir = path.join(dotaiDir, 'rules');
  const skillsDir = path.join(dotaiDir, 'skills');

  await fs.mkdir(rulesDir, { recursive: true });

  const result: ImportResult = {
    importedRules: [],
    importedSkills: [],
    importedServers: [],
    skillConflicts: [],
    createdConfig: false,
  };

  // Ensure config.json exists
  const configPath = path.join(dotaiDir, CONFIG_FILE_NAME);
  if (!(await readIfExists(configPath))) {
    const defaultConfig = `${JSON.stringify(
      {
        targets: isGlobal ? [...GLOBAL_SUPPORTED_TARGETS] : [...SUPPORTED_TARGETS],
        rulesDir: 'rules',
        skillsDir: 'skills',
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

  const multiDirs = isGlobal
    ? [path.join(rootDir, '.cursor', 'rules')]
    : [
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

  const singleFiles: Array<{ rel: string; slug: string; desc: string }> = isGlobal
    ? [
        {
          rel: '.claude/CLAUDE.md',
          slug: 'claude',
          desc: 'Imported from ~/.claude/CLAUDE.md',
        },
        {
          rel: '.gemini/GEMINI.md',
          slug: 'gemini',
          desc: 'Imported from ~/.gemini/GEMINI.md',
        },
        {
          rel: '.codex/AGENTS.md',
          slug: 'codex',
          desc: 'Imported from ~/.codex/AGENTS.md',
        },
      ]
    : [
        { rel: '.cursorrules', slug: 'cursorrules', desc: 'Imported from .cursorrules' },
        { rel: 'CLAUDE.md', slug: 'claude', desc: 'Imported from CLAUDE.md' },
        { rel: 'GEMINI.md', slug: 'gemini', desc: 'Imported from GEMINI.md' },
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

  // 2. Collect skills from tool skill directories with conflict detection
  const skillRoots = isGlobal
    ? [
        '.gemini/config/skills',
        '.claude/skills',
        '.gemini/skills',
        '.cursor/skills',
        '.codex/skills',
      ]
    : [
        '.claude/skills',
        '.cursor/skills',
        '.gemini/skills',
        '.codex/skills',
        '.agent/skills',
      ];

  const chosenSkillFiles = new Map<
    string,
    { slug: string; rel: string; content: string; sourceLabel: string }
  >();

  for (const relRoot of skillRoots) {
    const absRoot = path.join(rootDir, ...relRoot.split('/'));
    let skillEntries: Array<{ name: string; isDirectory(): boolean }>;
    try {
      skillEntries = await fs.readdir(absRoot, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const dirEntry of skillEntries) {
      if (!dirEntry.isDirectory()) continue;
      const slug = slugifyFilename(dirEntry.name);
      const skillPath = path.join(absRoot, dirEntry.name);
      const files = await listSkillFilesRecursive(skillPath, skillPath);

      for (const file of files) {
        if (isGeneratedByDotai(file.content)) continue;
        const cleanContent = /\.(md|mdc)$/i.test(file.rel)
          ? stripMarkdownBanner(file.content)
          : file.content;
        const key = `${slug}/${file.rel}`;
        const incomingSource = `${relRoot}/${dirEntry.name}/${file.rel}`;

        const prev = chosenSkillFiles.get(key);
        if (!prev) {
          chosenSkillFiles.set(key, {
            slug,
            rel: file.rel,
            content: cleanContent,
            sourceLabel: incomingSource,
          });
        } else if (prev.content !== cleanContent) {
          result.skillConflicts.push(key);
          if (options.resolveSkillConflict) {
            const decision = await options.resolveSkillConflict({
              slug,
              fileRelativePath: file.rel,
              existingSource: prev.sourceLabel,
              incomingSource,
            });
            if (decision === 'use-incoming') {
              chosenSkillFiles.set(key, {
                slug,
                rel: file.rel,
                content: cleanContent,
                sourceLabel: incomingSource,
              });
            }
          }
        }
      }
    }
  }

  for (const [key, item] of chosenSkillFiles.entries()) {
    const destPath = path.join(skillsDir, item.slug, ...item.rel.split('/'));
    const existingRaw = await readIfExists(destPath);
    const existingNormalized = existingRaw
      ? existingRaw.replace(/\r\n/g, '\n')
      : null;

    if (existingNormalized !== null && existingNormalized === item.content) {
      continue;
    }

    if (existingNormalized !== null && !force) {
      if (!result.skillConflicts.includes(key)) {
        result.skillConflicts.push(key);
      }
      if (options.resolveSkillConflict) {
        const decision = await options.resolveSkillConflict({
          slug: item.slug,
          fileRelativePath: item.rel,
          existingSource: `${DOTAI_DIR_NAME}/skills/${key}`,
          incomingSource: item.sourceLabel,
        });
        if (decision === 'keep-existing') {
          continue;
        }
      } else {
        continue;
      }
    }

    await fs.mkdir(path.dirname(destPath), { recursive: true });
    await fs.writeFile(destPath, item.content, 'utf8');
    result.importedSkills.push(`${DOTAI_DIR_NAME}/skills/${key}`);
  }

  // 3. Collect MCP servers
  const mcpPath = path.join(dotaiDir, 'mcp.json');
  const existingMcpRaw = await readIfExists(mcpPath);
  const mergedServers: Record<string, McpServerConfig> = existingMcpRaw
    ? extractMcpServers(existingMcpRaw)
    : {};

  const mcpSources = isGlobal
    ? [
        '.gemini/antigravity/mcp_config.json',
        '.claude.json',
        '.gemini/settings.json',
        '.cursor/mcp.json',
      ]
    : [
        '.cursor/mcp.json',
        '.mcp.json',
        '.gemini/settings.json',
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
