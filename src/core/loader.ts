import fs from 'node:fs/promises';
import path from 'node:path';
import {
  DotaiConfigSchema,
  McpConfigSchema,
  resolveTargetFilter,
  type DotaiConfig,
  type McpConfig,
  type RuleDocument,
  type SkillDocument,
  type SkillFile,
  type SourceBundle,
  type SyncScope,
} from '../types.js';
import { parseRuleMarkdown, stripBom } from './frontmatter.js';
import { parseWithSchema } from './schema-error.js';
import { isPrivateName, isReadThroughLink, leavesRepository } from './safe-path.js';

export const DOTAI_DIR_NAME = '.dotai';
export const CONFIG_FILE_NAME = 'config.json';

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

/** Extensions that should always hold text: instructions, configs and scripts. */
export const TEXT_LIKE_EXTENSIONS = new Set([
  '.md', '.mdc', '.markdown', '.txt', '.json', '.jsonc', '.yaml', '.yml', '.toml',
  '.sh', '.bash', '.zsh', '.fish', '.py', '.js', '.mjs', '.cjs', '.ts', '.ps1',
  '.psm1', '.rb', '.pl', '.php', '.bat', '.cmd', '.lua',
]);

export function isTextLikePath(filePath: string): boolean {
  return TEXT_LIKE_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

/**
 * Formats that are binary by design. Every other skill file (no extension,
 * .mdx, .go, .sql...) is decoded and scanned even if it has a stray bad byte.
 */
export const KNOWN_BINARY_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico', '.tif', '.tiff', '.avif', '.heic', '.psd',
  '.pdf', '.zip', '.gz', '.tgz', '.bz2', '.xz', '.7z', '.rar', '.tar', '.jar',
  '.woff', '.woff2', '.ttf', '.otf', '.eot',
  '.mp3', '.wav', '.ogg', '.flac', '.m4a', '.mp4', '.webm', '.mov', '.avi', '.mkv',
  '.wasm', '.exe', '.dll', '.so', '.dylib', '.node', '.class', '.pyc', '.o', '.a',
  '.docx', '.xlsx', '.pptx', '.odt', '.ods', '.odp', '.sqlite', '.db',
]);

export function isKnownBinaryPath(filePath: string): boolean {
  return KNOWN_BINARY_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

export function isBinaryBuffer(buf: Buffer): boolean {
  const sampleLen = Math.min(buf.length, 8192);
  for (let i = 0; i < sampleLen; i += 1) {
    if (buf[i] === 0) return true;
  }
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buf);
    return false;
  } catch {
    return true;
  }
}

export function resolveConfinedDotaiPath(dotaiDir: string, configuredPath: string, label: string): string {
  const resolved = path.resolve(dotaiDir, configuredPath);
  const rel = path.relative(dotaiDir, resolved);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(
      `Invalid ${label} path "${configuredPath}": must stay inside ${DOTAI_DIR_NAME}/.`,
    );
  }
  return resolved;
}

export function toDotaiLabel(dotaiDir: string, fullPath: string): string {
  return path.relative(dotaiDir, fullPath).split(path.sep).join('/');
}

export function slugifyFilename(fileName: string): string {
  const base = path.basename(fileName, path.extname(fileName));
  return (
    base
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9-_]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'rule'
  );
}

function disambiguateSlug(baseSlug: string, usedSlugs: Set<string>): string {
  if (!usedSlugs.has(baseSlug)) {
    usedSlugs.add(baseSlug);
    return baseSlug;
  }
  let counter = 2;
  while (usedSlugs.has(`${baseSlug}-${counter}`)) {
    counter += 1;
  }
  const unique = `${baseSlug}-${counter}`;
  usedSlugs.add(unique);
  return unique;
}

async function readSkillFilesRecursive(
  baseDir: string,
  currentDir: string,
  skipPrivate: boolean,
): Promise<SkillFile[]> {
  const entries = await fs.readdir(currentDir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name, 'en'));
  const collected: SkillFile[] = [];

  for (const entry of entries) {
    if (skipPrivate && isPrivateName(entry.name)) continue;
    const fullPath = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      collected.push(...(await readSkillFilesRecursive(baseDir, fullPath, skipPrivate)));
    } else if (entry.isFile()) {
      const rel = path.relative(baseDir, fullPath).split(path.sep).join('/');
      const buf = await fs.readFile(fullPath);
      if (isBinaryBuffer(buf)) {
        collected.push({
          relativePath: rel,
          // A text file with a stray NUL or invalid UTF-8 byte is still copied
          // byte for byte, but keeps a decoded copy so the Unicode and secret
          // scanners cannot be skipped with a single bad byte.
          content: isKnownBinaryPath(rel) ? '' : buf.toString('utf8'),
          binaryContent: buf,
        });
      } else {
        const raw = stripBom(buf.toString('utf8'));
        collected.push({
          relativePath: rel,
          content: raw.replace(/\r\n/g, '\n'),
        });
      }
    }
  }

  return collected;
}

/** Reads `.dotai/config.json`, or the defaults when it does not exist. */
export async function loadDotaiConfig(dotaiDir: string): Promise<DotaiConfig> {
  const configPath = path.join(dotaiDir, CONFIG_FILE_NAME);
  if (!(await fileExists(configPath))) return DotaiConfigSchema.parse({});
  const rawConfig = stripBom(await fs.readFile(configPath, 'utf8'));
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawConfig);
  } catch (err) {
    throw new Error(`Invalid JSON in ${DOTAI_DIR_NAME}/${CONFIG_FILE_NAME}: ${(err as Error).message}`);
  }
  return parseWithSchema(DotaiConfigSchema, parsedJson, `${DOTAI_DIR_NAME}/${CONFIG_FILE_NAME}`);
}

export async function loadSourceBundle(
  rootDir: string,
  scope: SyncScope = 'project',
): Promise<SourceBundle> {
  const resolvedRoot = path.resolve(rootDir);
  const dotaiDir = path.join(resolvedRoot, DOTAI_DIR_NAME);

  if (!(await fileExists(dotaiDir))) {
    throw new Error(
      `No "${DOTAI_DIR_NAME}/" directory found in ${resolvedRoot}. Run "dotai init" or "dotai import" first.`,
    );
  }

  const assertInside = async (target: string): Promise<void> => {
    if (await leavesRepository(resolvedRoot, target, scope)) {
      throw new Error(
        `Refusing to read "${path.relative(resolvedRoot, target).split(path.sep).join('/')}": it is a symbolic link that leaves the project or points to private files. Replace it with a real file or folder.`,
      );
    }
  };
  await assertInside(dotaiDir);
  await assertInside(path.join(dotaiDir, CONFIG_FILE_NAME));
  const config = await loadDotaiConfig(dotaiDir);
  const rulesPath = resolveConfinedDotaiPath(dotaiDir, config.rulesDir, 'rulesDir');
  await assertInside(rulesPath);
  const rules: RuleDocument[] = [];
  const usedRuleSlugs = new Set<string>();
  if (await fileExists(rulesPath)) {
    const entries = await fs.readdir(rulesPath, { withFileTypes: true });
    const markdownFiles = entries
      .filter((entry) => entry.isFile() && /\.(md|mdc)$/i.test(entry.name))
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b, 'en'));

    for (const fileName of markdownFiles) {
      const fullPath = path.join(rulesPath, fileName);
      const raw = stripBom(await fs.readFile(fullPath, 'utf8'));
      const slug = disambiguateSlug(slugifyFilename(fileName), usedRuleSlugs);
      const parsed = parseRuleMarkdown(raw, slug);
      const filter = resolveTargetFilter(
        parsed,
        toDotaiLabel(dotaiDir, fullPath),
      );
      rules.push({
        slug,
        filePath: fullPath,
        description: parsed.description,
        globs: parsed.globs,
        alwaysApply: parsed.alwaysApply,
        content: parsed.body,
        ...filter,
      });
    }
  }

  const skillsPath = resolveConfinedDotaiPath(dotaiDir, config.skillsDir, 'skillsDir');
  await assertInside(skillsPath);
  const skipPrivate = scope === 'project' && (await isReadThroughLink(resolvedRoot, skillsPath));
  const skills: SkillDocument[] = [];
  const usedSkillSlugs = new Set<string>();
  if (await fileExists(skillsPath)) {
    const entries = await fs.readdir(skillsPath, { withFileTypes: true });
    const skillDirs = entries
      .filter((entry) => entry.isDirectory() && !(skipPrivate && isPrivateName(entry.name)))
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b, 'en'));

    for (const dirName of skillDirs) {
      const dirPath = path.join(skillsPath, dirName);
      const files = await readSkillFilesRecursive(dirPath, dirPath, skipPrivate);
      if (files.length === 0) continue;
      const skillMd = files.find((f) => f.relativePath === 'SKILL.md' && !f.binaryContent);
      const filter = skillMd
        ? resolveTargetFilter(
            parseRuleMarkdown(skillMd.content, dirName),
            toDotaiLabel(dotaiDir, path.join(dirPath, 'SKILL.md')),
          )
        : {};
      skills.push({
        slug: disambiguateSlug(slugifyFilename(dirName), usedSkillSlugs),
        dirPath,
        files,
        ...filter,
      });
    }
  }

  const mcpPath = resolveConfinedDotaiPath(dotaiDir, config.mcpFile, 'mcpFile');
  await assertInside(mcpPath);
  let mcp: McpConfig = { servers: {} };
  if (await fileExists(mcpPath)) {
    const rawMcp = stripBom(await fs.readFile(mcpPath, 'utf8'));
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawMcp);
    } catch (err) {
      throw new Error(
        `Invalid JSON in ${path.relative(resolvedRoot, mcpPath)}: ${(err as Error).message}`,
      );
    }
    mcp = parseWithSchema(McpConfigSchema, parsedJson, `${DOTAI_DIR_NAME}/${toDotaiLabel(dotaiDir, mcpPath)}`);
  }

  const ignorePath = resolveConfinedDotaiPath(dotaiDir, config.ignoreFile, 'ignoreFile');
  await assertInside(ignorePath);
  let ignorePatterns: string[] = [];
  if (await fileExists(ignorePath)) {
    const rawIgnore = stripBom(await fs.readFile(ignorePath, 'utf8'));
    ignorePatterns = rawIgnore
      .replace(/\r\n/g, '\n')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith('#'));
  }

  return {
    rootDir: resolvedRoot,
    dotaiDir,
    config,
    rules,
    skills,
    mcp,
    ignorePatterns,
  };
}
