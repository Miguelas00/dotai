import fs from 'node:fs/promises';
import path from 'node:path';
import {
  GENERATED_IGNORE_BANNER,
  GENERATED_MD_BANNER,
  GENERATED_TOML_BANNER,
  hasGeneratedBanner,
  stripMarkdownBanner,
} from '../adapters/shared.js';
import { formatFrontmatter, parseRuleMarkdown, stripBom } from '../core/frontmatter.js';
import {
  CONFIG_FILE_NAME,
  DOTAI_DIR_NAME,
  isBinaryBuffer,
  loadDotaiConfig,
  resolveConfinedDotaiPath,
  slugifyFilename,
  toDotaiLabel,
} from '../core/loader.js';
import type {
  ImportConflictDecision,
  ImportSkillConflictInfo,
} from '../core/prompt.js';
import {
  GLOBAL_SUPPORTED_TARGETS,
  McpServerConfigSchema,
  RESERVED_MCP_SERVER_NAMES,
  SUPPORTED_TARGETS,
  type McpServerConfig,
  type SyncScope,
  type TargetName,
} from '../types.js';
import { guardWrite, isPrivateName, isReadThroughLink, leavesRepository } from '../core/safe-path.js';

export interface ImportOptions {
  rootDir: string;
  force?: boolean;
  scope?: SyncScope;
  sources?: TargetName[];
  resolveSkillConflict?: (
    info: ImportSkillConflictInfo,
  ) => Promise<ImportConflictDecision>;
}

export interface ImportResult {
  importedRules: string[];
  importedSkills: string[];
  importedServers: string[];
  importedIgnorePatterns: number;
  skillConflicts: string[];
  createdConfig: boolean;
  /** Tool files not read because a symbolic link takes them outside the project */
  skippedLinks?: string[];
}

async function readIfExists(filePath: string): Promise<string | null> {
  try {
    return stripBom(await fs.readFile(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function isGeneratedByDotai(content: string): boolean {
  return hasGeneratedBanner(content, GENERATED_MD_BANNER);
}

async function listSkillFilesRecursive(
  baseDir: string,
  currentDir: string,
  skipPrivate: boolean,
): Promise<Array<{ rel: string; content: string; binaryContent?: Buffer }>> {
  let entries: Array<{ name: string; isFile(): boolean; isDirectory(): boolean }>;
  try {
    entries = await fs.readdir(currentDir, { withFileTypes: true });
  } catch {
    return [];
  }

  entries.sort((a, b) => a.name.localeCompare(b.name, 'en'));
  const collected: Array<{ rel: string; content: string; binaryContent?: Buffer }> = [];

  for (const entry of entries) {
    if (skipPrivate && isPrivateName(entry.name)) continue;
    const fullPath = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      collected.push(...(await listSkillFilesRecursive(baseDir, fullPath, skipPrivate)));
    } else if (entry.isFile()) {
      const rel = path.relative(baseDir, fullPath).split(path.sep).join('/');
      const buf = await fs.readFile(fullPath);
      if (isBinaryBuffer(buf)) {
        collected.push({ rel, content: '', binaryContent: buf });
      } else {
        const raw = stripBom(buf.toString('utf8'));
        collected.push({ rel, content: raw.replace(/\r\n/g, '\n') });
      }
    }
  }

  return collected;
}

function normalizeZedServerEntry(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const rec = value as Record<string, unknown>;
  if (
    rec.command &&
    typeof rec.command === 'object' &&
    !Array.isArray(rec.command)
  ) {
    const cmdObj = rec.command as Record<string, unknown>;
    if (typeof cmdObj.path === 'string') {
      return {
        command: cmdObj.path,
        args: Array.isArray(cmdObj.args) ? cmdObj.args : [],
        ...(cmdObj.env && typeof cmdObj.env === 'object' ? { env: cmdObj.env } : {}),
      };
    }
  }
  return value;
}

function extractMcpServers(rawJson: string): Record<string, McpServerConfig> {
  const servers: Record<string, McpServerConfig> = Object.create(null);
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripBom(rawJson));
  } catch {
    return servers;
  }

  if (!parsed || typeof parsed !== 'object') return servers;
  const record = parsed as Record<string, unknown>;
  const isZedFormat =
    !record.mcpServers && !record.servers && Boolean(record.context_servers);
  const container =
    (record.mcpServers as Record<string, unknown> | undefined) ??
    (record.servers as Record<string, unknown> | undefined) ??
    (record.context_servers as Record<string, unknown> | undefined);

  if (!container || typeof container !== 'object') return servers;

  for (const [name, value] of Object.entries(container)) {
    if (RESERVED_MCP_SERVER_NAMES.has(name)) continue;
    const candidate = isZedFormat ? normalizeZedServerEntry(value) : value;
    const validated = McpServerConfigSchema.safeParse(candidate);
    if (validated.success) {
      servers[name] = validated.data;
    }
  }

  return servers;
}

/** Converts OpenCode `{env:VAR}` references back into dotai `${VAR}` syntax. */
function fromOpenCodeEnvRefs(value: string): string {
  return value.replace(/\{env:([A-Za-z0-9_]+)\}/g, '${$1}');
}

function mapStringRecord(
  value: unknown,
): Record<string, string> | undefined | null {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (typeof v !== 'string') return null;
    out[k] = fromOpenCodeEnvRefs(v);
  }
  return out;
}

/**
 * Reads MCP servers from an OpenCode config (`mcp.<name>` entries with
 * `type: "local" | "remote"`). Entries without a valid type are ignored.
 */
export function extractOpenCodeMcpServers(rawJson: string): Record<string, McpServerConfig> {
  const servers: Record<string, McpServerConfig> = Object.create(null);
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripBom(rawJson));
  } catch {
    return servers;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return servers;
  const container = (parsed as Record<string, unknown>).mcp;
  if (!container || typeof container !== 'object' || Array.isArray(container)) return servers;

  for (const [name, value] of Object.entries(container as Record<string, unknown>)) {
    if (RESERVED_MCP_SERVER_NAMES.has(name)) continue;
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    const entry = value as Record<string, unknown>;
    let candidate: Record<string, unknown> | null = null;

    if (entry.type === 'local') {
      const command = entry.command;
      const env = mapStringRecord(entry.environment);
      if (
        !Array.isArray(command) ||
        command.length === 0 ||
        !command.every((part) => typeof part === 'string') ||
        env === null
      ) {
        continue;
      }
      const parts = (command as string[]).map(fromOpenCodeEnvRefs);
      candidate = { command: parts[0], args: parts.slice(1) };
      if (env && Object.keys(env).length > 0) candidate.env = env;
    } else if (entry.type === 'remote') {
      const headers = mapStringRecord(entry.headers);
      if (typeof entry.url !== 'string' || headers === null) continue;
      candidate = { url: fromOpenCodeEnvRefs(entry.url) };
      if (headers && Object.keys(headers).length > 0) candidate.headers = headers;
    } else {
      continue;
    }

    if (entry.enabled === false) candidate.disabled = true;
    const validated = McpServerConfigSchema.safeParse(candidate);
    if (validated.success) servers[name] = validated.data;
  }

  return servers;
}

function stripTomlComment(line: string): string {
  let inDouble = false;
  let inSingle = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (ch === '\\' && inDouble) {
      i += 1;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
    } else if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
    } else if (ch === '#' && !inDouble && !inSingle) {
      return line.slice(0, i);
    }
  }
  return line;
}

function countTomlBracketBalance(text: string): number {
  let inDouble = false;
  let inSingle = false;
  let depth = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (ch === '\\' && inDouble) {
      i += 1;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
    } else if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
    } else if (!inDouble && !inSingle) {
      if (ch === '[') depth += 1;
      else if (ch === ']') depth -= 1;
    }
  }
  return depth;
}

function unescapeTomlBasic(rawInner: string): string {
  let out = '';
  for (let i = 0; i < rawInner.length; i += 1) {
    const ch = rawInner[i]!;
    if (ch === '\\' && i + 1 < rawInner.length) {
      const next = rawInner[i + 1]!;
      if (next === '"' || next === '\\') {
        out += next;
        i += 1;
        continue;
      }
      if (next === 'n') {
        out += '\n';
        i += 1;
        continue;
      }
      if (next === 'r') {
        out += '\r';
        i += 1;
        continue;
      }
      if (next === 't') {
        out += '\t';
        i += 1;
        continue;
      }
    }
    out += ch;
  }
  return out;
}

function unquoteTomlString(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('"""')) {
    return trimmed.length >= 6 && trimmed.endsWith('"""')
      ? unescapeTomlBasic(trimmed.slice(3, -3).replace(/^\r?\n/, ''))
      : trimmed;
  }
  if (trimmed.startsWith("'''")) {
    return trimmed.length >= 6 && trimmed.endsWith("'''")
      ? trimmed.slice(3, -3).replace(/^\r?\n/, '')
      : trimmed;
  }
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    return unescapeTomlBasic(trimmed.slice(1, -1));
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function splitTomlCommaItems(inner: string): string[] {
  const trimmed = inner.trim();
  if (!trimmed) return [];
  const items: string[] = [];
  let inDouble = false;
  let inSingle = false;
  let start = 0;
  for (let i = 0; i <= trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (i === trimmed.length) {
      const part = trimmed.slice(start).trim();
      if (part) items.push(part);
      break;
    }
    if (ch === '\\' && inDouble) {
      i += 1;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
    } else if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
    } else if (ch === ',' && !inDouble && !inSingle) {
      const part = trimmed.slice(start, i).trim();
      if (part) items.push(part);
      start = i + 1;
    }
  }
  return items;
}

function parseTomlStringArray(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) return [];
  try {
    const parsed = JSON.parse(trimmed);
    if (Array.isArray(parsed)) {
      return parsed.map((v) => String(v));
    }
  } catch {
    // fallback for single-quoted TOML arrays or trailing commas
  }
  return splitTomlCommaItems(trimmed.slice(1, -1)).map(unquoteTomlString);
}

function parseTomlInlineTable(raw: string): Record<string, string> {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return {};
  const out: Record<string, string> = {};
  for (const part of splitTomlCommaItems(trimmed.slice(1, -1))) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    const k = unquoteTomlString(part.slice(0, eqIdx));
    const v = unquoteTomlString(part.slice(eqIdx + 1));
    if (k) out[k] = v;
  }
  return out;
}

function extractCodexTomlMcpServers(
  rawToml: string,
): Record<string, McpServerConfig> {
  const cleaned = stripBom(rawToml).replace(/\r\n/g, '\n');
  if (hasGeneratedBanner(cleaned, GENERATED_TOML_BANNER)) return {};

  const drafts = new Map<string, Record<string, unknown>>();
  let currentServer: string | null = null;
  let currentSubtable: 'env' | 'headers' | null = null;
  let pendingArray: { key: string; buffer: string } | null = null;
  let pendingMultiline: { key: string; delim: '"""' | "'''"; buffer: string } | null = null;

  const applyEntry = (key: string, rawVal: string): void => {
    if (!currentServer) return;
    const draft = drafts.get(currentServer)!;

    if (currentSubtable === 'env') {
      const envObj = (draft.env as Record<string, string> | undefined) ?? {};
      envObj[key] = unquoteTomlString(rawVal);
      draft.env = envObj;
    } else if (currentSubtable === 'headers') {
      const headersObj =
        (draft.headers as Record<string, string> | undefined) ?? {};
      headersObj[key] = unquoteTomlString(rawVal);
      draft.headers = headersObj;
    } else if (key === 'command') {
      draft.command = unquoteTomlString(rawVal);
    } else if (key === 'args') {
      draft.args = parseTomlStringArray(rawVal);
    } else if (key === 'url') {
      draft.url = unquoteTomlString(rawVal);
    } else if (key === 'env') {
      draft.env = {
        ...((draft.env as Record<string, string> | undefined) ?? {}),
        ...parseTomlInlineTable(rawVal),
      };
    } else if (key === 'http_headers' || key === 'headers') {
      draft.headers = {
        ...((draft.headers as Record<string, string> | undefined) ?? {}),
        ...parseTomlInlineTable(rawVal),
      };
    } else if (key === 'enabled' && rawVal === 'false') {
      draft.disabled = true;
    }
  };

  for (const rawLine of cleaned.split('\n')) {
    if (pendingMultiline !== null) {
      const cleanRawLine = rawLine.replace(/\r$/, '');
      const closeIdx = cleanRawLine.indexOf(pendingMultiline.delim);
      if (closeIdx !== -1) {
        const tail = cleanRawLine.slice(0, closeIdx);
        pendingMultiline.buffer += '\n' + tail;
        const finished = pendingMultiline;
        pendingMultiline = null;
        applyEntry(finished.key, `${finished.delim}${finished.buffer}${finished.delim}`);
      } else {
        pendingMultiline.buffer += '\n' + cleanRawLine;
      }
      continue;
    }

    const line = stripTomlComment(rawLine).trim();
    if (!line) continue;

    if (pendingArray !== null) {
      pendingArray.buffer += ` ${line}`;
      if (countTomlBracketBalance(pendingArray.buffer) <= 0) {
        const finished = pendingArray;
        pendingArray = null;
        applyEntry(finished.key, finished.buffer);
      }
      continue;
    }

    if (line.startsWith('[') && line.endsWith(']')) {
      const header = line.slice(1, -1).trim();
      const subMatch = /^mcp_servers\.([^\s.]+|"[^"]+"|'[^']+')\.(env|http_headers|headers)$/.exec(
        header,
      );
      if (subMatch && subMatch[1] && subMatch[2]) {
        currentServer = unquoteTomlString(subMatch[1]);
        currentSubtable = subMatch[2] === 'env' ? 'env' : 'headers';
        if (!drafts.has(currentServer)) drafts.set(currentServer, {});
        continue;
      }

      const srvMatch = /^mcp_servers\.([^\s.]+|"[^"]+"|'[^']+')$/.exec(header);
      if (srvMatch && srvMatch[1]) {
        currentServer = unquoteTomlString(srvMatch[1]);
        currentSubtable = null;
        if (!drafts.has(currentServer)) drafts.set(currentServer, {});
        continue;
      }

      currentServer = null;
      currentSubtable = null;
      continue;
    }

    if (!currentServer) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx === -1) continue;
    const key = unquoteTomlString(line.slice(0, eqIdx));
    const rawVal = line.slice(eqIdx + 1).trim();

    if (rawVal.startsWith('"""') && !rawVal.slice(3).includes('"""')) {
      pendingMultiline = { key, delim: '"""', buffer: rawVal.slice(3) };
      continue;
    }
    if (rawVal.startsWith("'''") && !rawVal.slice(3).includes("'''")) {
      pendingMultiline = { key, delim: "'''", buffer: rawVal.slice(3) };
      continue;
    }

    if (rawVal.startsWith('[') && countTomlBracketBalance(rawVal) > 0) {
      pendingArray = { key, buffer: rawVal };
      continue;
    }

    applyEntry(key, rawVal);
  }

  // Drop incomplete server entry if an array or multiline string was left unclosed at EOF
  if ((pendingArray !== null || pendingMultiline !== null) && currentServer) {
    drafts.delete(currentServer);
  }

  const servers: Record<string, McpServerConfig> = Object.create(null);
  for (const [name, candidate] of drafts.entries()) {
    if (RESERVED_MCP_SERVER_NAMES.has(name)) continue;
    const validated = McpServerConfigSchema.safeParse(candidate);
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
  const sourceFilter =
    options.sources && options.sources.length > 0
      ? new Set<TargetName>(options.sources)
      : null;
  const matchesSource = (target: TargetName): boolean =>
    !sourceFilter || sourceFilter.has(target);
  const dotaiDir = path.join(rootDir, DOTAI_DIR_NAME);
  if (await leavesRepository(rootDir, path.join(dotaiDir, CONFIG_FILE_NAME), scope)) {
    throw new Error(`Refusing to read ${DOTAI_DIR_NAME}/${CONFIG_FILE_NAME}: it is a symbolic link that leaves the project or points to private files.`);
  }
  // Import into the folders and files config.json names: sync only reads those.
  const config = await loadDotaiConfig(dotaiDir);
  const rulesDir = resolveConfinedDotaiPath(dotaiDir, config.rulesDir, 'rulesDir');
  const skillsDir = resolveConfinedDotaiPath(dotaiDir, config.skillsDir, 'skillsDir');
  const mcpPath = resolveConfinedDotaiPath(dotaiDir, config.mcpFile, 'mcpFile');
  const ignorePath = resolveConfinedDotaiPath(dotaiDir, config.ignoreFile, 'ignoreFile');
  const label = (target: string): string => `${DOTAI_DIR_NAME}/${toDotaiLabel(dotaiDir, target)}`;

  await guardWrite(rootDir, rulesDir, scope);
  await fs.mkdir(rulesDir, { recursive: true });

  const result: ImportResult = {
    importedRules: [],
    importedSkills: [],
    importedServers: [],
    importedIgnorePatterns: 0,
    skillConflicts: [],
    createdConfig: false,
  };

  const skipLink = async (target: string): Promise<boolean> => {
    if (!(await leavesRepository(rootDir, target, scope))) return false;
    const rel = path.relative(rootDir, target).split(path.sep).join('/');
    result.skippedLinks ??= [];
    if (!result.skippedLinks.includes(rel)) result.skippedLinks.push(rel);
    return true;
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
    await guardWrite(rootDir, configPath, scope);
    await fs.writeFile(configPath, defaultConfig, 'utf8');
    result.createdConfig = true;
  }

  // 1. Collect rule candidates
  const ruleSources: Array<{ slug: string; raw: string; fallbackDesc: string }> =
    [];

  const multiDirEntries: Array<{ target: TargetName; dir: string }> = isGlobal
    ? [{ target: 'cursor', dir: path.join(rootDir, '.cursor', 'rules') }]
    : [
        { target: 'cursor', dir: path.join(rootDir, '.cursor', 'rules') },
        { target: 'antigravity', dir: path.join(rootDir, '.agents', 'rules') },
        { target: 'antigravity', dir: path.join(rootDir, '.agent', 'rules') },
        { target: 'windsurf', dir: path.join(rootDir, '.windsurf', 'rules') },
        { target: 'cline', dir: path.join(rootDir, '.clinerules') },
      ];
  for (const { target, dir } of multiDirEntries) {
    if (!matchesSource(target) || (await skipLink(dir))) continue;
    try {
      const entries = await fs.readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile() || !/\.(md|mdc)$/i.test(entry.name)) continue;
        const raw = stripBom(await fs.readFile(path.join(dir, entry.name), 'utf8'));
        if (isGeneratedByDotai(raw)) continue;
        const slug = slugifyFilename(entry.name);
        ruleSources.push({ slug, raw, fallbackDesc: slug });
      }
    } catch {
      // Directory does not exist
    }
  }

  const singleFiles: Array<{
    target: TargetName;
    rel: string;
    slug: string;
    desc: string;
  }> = isGlobal
    ? [
        {
          target: 'claude',
          rel: '.claude/CLAUDE.md',
          slug: 'claude',
          desc: 'Imported from ~/.claude/CLAUDE.md',
        },
        {
          target: 'gemini',
          rel: '.gemini/GEMINI.md',
          slug: 'gemini',
          desc: 'Imported from ~/.gemini/GEMINI.md',
        },
        {
          target: 'antigravity',
          rel: '.gemini/GEMINI.md',
          slug: 'gemini',
          desc: 'Imported from ~/.gemini/GEMINI.md',
        },
        {
          target: 'codex',
          rel: '.codex/AGENTS.md',
          slug: 'codex',
          desc: 'Imported from ~/.codex/AGENTS.md',
        },
        {
          target: 'opencode',
          rel: '.config/opencode/AGENTS.md',
          slug: 'opencode',
          desc: 'Imported from ~/.config/opencode/AGENTS.md',
        },
      ]
    : [
        {
          target: 'cursor',
          rel: '.cursorrules',
          slug: 'cursorrules',
          desc: 'Imported from .cursorrules',
        },
        {
          target: 'claude',
          rel: 'CLAUDE.md',
          slug: 'claude',
          desc: 'Imported from CLAUDE.md',
        },
        {
          target: 'gemini',
          rel: 'GEMINI.md',
          slug: 'gemini',
          desc: 'Imported from GEMINI.md',
        },
        {
          target: 'codex',
          rel: 'AGENTS.md',
          slug: 'agents',
          desc: 'Imported from AGENTS.md',
        },
        {
          target: 'zed',
          rel: '.rules',
          slug: 'zed',
          desc: 'Imported from .rules',
        },
        {
          target: 'copilot',
          rel: '.github/copilot-instructions.md',
          slug: 'copilot',
          desc: 'Imported from copilot-instructions.md',
        },
        {
          target: 'opencode',
          rel: 'AGENTS.md',
          slug: 'agents',
          desc: 'Imported from AGENTS.md',
        },
      ];

  for (const item of singleFiles) {
    if (!matchesSource(item.target)) continue;
    const sourcePath = path.join(rootDir, ...item.rel.split('/'));
    if (await skipLink(sourcePath)) continue;
    const raw = await readIfExists(sourcePath);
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

    await guardWrite(rootDir, destPath, scope);
    await fs.writeFile(destPath, formatted, 'utf8');
    result.importedRules.push(label(destPath));
  }

  // 2. Collect skills from tool skill directories with conflict detection
  const skillRootEntries: Array<{ target: TargetName; relRoot: string }> = isGlobal
    ? [
        { target: 'antigravity', relRoot: '.gemini/config/skills' },
        { target: 'claude', relRoot: '.claude/skills' },
        { target: 'gemini', relRoot: '.gemini/skills' },
        { target: 'cursor', relRoot: '.cursor/skills' },
        { target: 'codex', relRoot: '.codex/skills' },
        { target: 'opencode', relRoot: '.config/opencode/skills' },
      ]
    : [
        { target: 'claude', relRoot: '.claude/skills' },
        { target: 'cursor', relRoot: '.cursor/skills' },
        { target: 'gemini', relRoot: '.gemini/skills' },
        { target: 'codex', relRoot: '.codex/skills' },
        { target: 'antigravity', relRoot: '.agents/skills' },
        { target: 'antigravity', relRoot: '.agent/skills' },
        { target: 'copilot', relRoot: '.github/skills' },
        { target: 'opencode', relRoot: '.opencode/skills' },
      ];

  const chosenSkillFiles = new Map<
    string,
    { slug: string; rel: string; content: string; binaryContent?: Buffer; sourceLabel: string }
  >();

  for (const { target, relRoot } of skillRootEntries) {
    if (!matchesSource(target)) continue;
    const absRoot = path.join(rootDir, ...relRoot.split('/'));
    if (await skipLink(absRoot)) continue;
    const skipPrivate = !isGlobal && (await isReadThroughLink(rootDir, absRoot));
    let skillEntries: Array<{ name: string; isDirectory(): boolean }>;
    try {
      skillEntries = await fs.readdir(absRoot, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const dirEntry of skillEntries) {
      if (!dirEntry.isDirectory() || (skipPrivate && isPrivateName(dirEntry.name))) continue;
      const slug = slugifyFilename(dirEntry.name);
      const skillPath = path.join(absRoot, dirEntry.name);
      const files = await listSkillFilesRecursive(skillPath, skillPath, skipPrivate);
      // A skill folder whose SKILL.md dotai generated is a copy of .dotai/skills:
      // its scripts and assets carry no banner, so skip the whole folder.
      const generatedSkill = files.some(
        (f) => f.rel === 'SKILL.md' && !f.binaryContent && isGeneratedByDotai(f.content),
      );
      if (generatedSkill) continue;

      for (const file of files) {
        if (!file.binaryContent && isGeneratedByDotai(file.content)) continue;
        const cleanContent = file.binaryContent
          ? ''
          : /\.(md|mdc)$/i.test(file.rel)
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
            binaryContent: file.binaryContent,
            sourceLabel: incomingSource,
          });
        } else if (
          prev.binaryContent || file.binaryContent
            ? !(prev.binaryContent && file.binaryContent && prev.binaryContent.equals(file.binaryContent))
            : prev.content !== cleanContent
        ) {
          if (options.resolveSkillConflict) {
            result.skillConflicts.push(key);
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
                binaryContent: file.binaryContent,
                sourceLabel: incomingSource,
              });
            }
          } else if (force) {
            chosenSkillFiles.set(key, {
              slug,
              rel: file.rel,
              content: cleanContent,
              binaryContent: file.binaryContent,
              sourceLabel: incomingSource,
            });
          } else {
            result.skillConflicts.push(key);
          }
        }
      }
    }
  }

  for (const [key, item] of chosenSkillFiles.entries()) {
    const destPath = path.join(skillsDir, item.slug, ...item.rel.split('/'));
    if (item.binaryContent) {
      let existingBuf: Buffer | null = null;
      try {
        existingBuf = await fs.readFile(destPath);
      } catch {
        existingBuf = null;
      }
      if (existingBuf !== null && existingBuf.equals(item.binaryContent)) {
        continue;
      }
      if (existingBuf !== null && !force) {
        if (!result.skillConflicts.includes(key)) {
          result.skillConflicts.push(key);
        }
        if (options.resolveSkillConflict) {
          const decision = await options.resolveSkillConflict({
            slug: item.slug,
            fileRelativePath: item.rel,
            existingSource: label(destPath),
            incomingSource: item.sourceLabel,
          });
          if (decision === 'keep-existing') {
            continue;
          }
        } else {
          continue;
        }
      }
      await guardWrite(rootDir, destPath, scope);
      await fs.mkdir(path.dirname(destPath), { recursive: true });
      await fs.writeFile(destPath, item.binaryContent);
      result.importedSkills.push(label(destPath));
      continue;
    }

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
          existingSource: label(destPath),
          incomingSource: item.sourceLabel,
        });
        if (decision === 'keep-existing') {
          continue;
        }
      } else {
        continue;
      }
    }

    await guardWrite(rootDir, destPath, scope);
    await fs.mkdir(path.dirname(destPath), { recursive: true });
    await fs.writeFile(destPath, item.content, 'utf8');
    result.importedSkills.push(label(destPath));
  }

  // 3. Collect MCP servers
  const existingMcpRaw = await readIfExists(mcpPath);
  let existingMcp: Record<string, unknown> = {};
  if (existingMcpRaw !== null) {
    try {
      const parsed: unknown = JSON.parse(existingMcpRaw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        existingMcp = parsed as Record<string, unknown>;
      }
    } catch (err) {
      throw new Error(
        `Invalid JSON in ${label(mcpPath)}: ${(err as Error).message}. Fix or remove it before running "dotai import".`,
      );
    }
  }
  // Keep what is already there untouched, including keys and entries dotai does not
  // understand: importing must never drop part of the user's own file.
  const serversKey = !existingMcp.servers && existingMcp.mcpServers ? 'mcpServers' : 'servers';
  const mergedServers: Record<string, unknown> = Object.assign(
    Object.create(null),
    typeof existingMcp[serversKey] === 'object' ? existingMcp[serversKey] : {},
  );

  const mcpSourceEntries: Array<{ target: TargetName; rel: string }> = isGlobal
    ? [
        { target: 'antigravity', rel: '.gemini/antigravity/mcp_config.json' },
        { target: 'claude', rel: '.claude.json' },
        { target: 'gemini', rel: '.gemini/settings.json' },
        { target: 'codex', rel: '.codex/config.toml' },
        { target: 'cursor', rel: '.cursor/mcp.json' },
        { target: 'opencode', rel: '.config/opencode/opencode.json' },
      ]
    : [
        { target: 'cursor', rel: '.cursor/mcp.json' },
        { target: 'claude', rel: '.mcp.json' },
        { target: 'gemini', rel: '.gemini/settings.json' },
        { target: 'copilot', rel: '.vscode/mcp.json' },
        { target: 'codex', rel: '.codex/config.toml' },
        { target: 'antigravity', rel: '.agent/mcp.json' },
        { target: 'windsurf', rel: '.windsurf/mcp.json' },
        { target: 'cline', rel: '.cline/mcp.json' },
        { target: 'zed', rel: '.zed/settings.json' },
        { target: 'opencode', rel: 'opencode.json' },
      ];

  for (const { target, rel } of mcpSourceEntries) {
    if (!matchesSource(target)) continue;
    const sourcePath = path.join(rootDir, ...rel.split('/'));
    if (await skipLink(sourcePath)) continue;
    const raw = await readIfExists(sourcePath);
    if (!raw) continue;
    const found = rel.endsWith('.toml')
      ? extractCodexTomlMcpServers(raw)
      : target === 'opencode'
        ? extractOpenCodeMcpServers(raw)
        : extractMcpServers(raw);
    for (const [name, config] of Object.entries(found)) {
      if (force || !Object.prototype.hasOwnProperty.call(mergedServers, name)) {
        mergedServers[name] = config;
        if (!result.importedServers.includes(name)) {
          result.importedServers.push(name);
        }
      }
    }
  }

  if (result.importedServers.length > 0 || existingMcpRaw === null) {
    const sortedServers = Object.fromEntries(
      Object.entries(mergedServers).sort(([a], [b]) => a.localeCompare(b, 'en')),
    );
    await guardWrite(rootDir, mcpPath, scope);
    await fs.mkdir(path.dirname(mcpPath), { recursive: true });
    await fs.writeFile(
      mcpPath,
      `${JSON.stringify({ ...existingMcp, [serversKey]: sortedServers }, null, 2)}\n`,
      'utf8',
    );
  }

  // 4. Collect ignore patterns from project ignore files
  if (!isGlobal) {
    const existingIgnoreRaw = await readIfExists(ignorePath);
    const existingPatterns = existingIgnoreRaw
      ? existingIgnoreRaw
          .replace(/\r\n/g, '\n')
          .split('\n')
          .map((l) => l.trim())
          .filter((l) => l.length > 0 && !l.startsWith('#'))
      : [];
    const mergedPatterns = [...existingPatterns];
    const seenPatterns = new Set<string>(existingPatterns);

    const ignoreSources: Array<{ target: TargetName; rel: string }> = [
      { target: 'cursor', rel: '.cursorignore' },
      { target: 'cline', rel: '.clineignore' },
      { target: 'windsurf', rel: '.codeiumignore' },
    ];

    for (const src of ignoreSources) {
      if (!matchesSource(src.target)) continue;
      const sourcePath = path.join(rootDir, src.rel);
      if (await skipLink(sourcePath)) continue;
      const raw = await readIfExists(sourcePath);
      if (!raw || hasGeneratedBanner(raw, GENERATED_IGNORE_BANNER)) continue;
      for (const line of raw.replace(/\r\n/g, '\n').split('\n')) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#') || seenPatterns.has(trimmed)) {
          continue;
        }
        seenPatterns.add(trimmed);
        mergedPatterns.push(trimmed);
        result.importedIgnorePatterns += 1;
      }
    }

    if (result.importedIgnorePatterns > 0) {
      await guardWrite(rootDir, ignorePath, scope);
      await fs.mkdir(path.dirname(ignorePath), { recursive: true });
      await fs.writeFile(
        ignorePath,
        `${mergedPatterns.join('\n')}\n`,
        'utf8',
      );
    }
  }

  return result;
}
