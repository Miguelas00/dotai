import fs from 'node:fs/promises';
import path from 'node:path';
import {
  DotaiConfigSchema,
  McpConfigSchema,
  type DotaiConfig,
  type McpConfig,
  type RuleDocument,
  type SkillDocument,
  type SkillFile,
  type SourceBundle,
} from '../types.js';
import { parseRuleMarkdown, stripBom } from './frontmatter.js';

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
): Promise<SkillFile[]> {
  const entries = await fs.readdir(currentDir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  const collected: SkillFile[] = [];

  for (const entry of entries) {
    const fullPath = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      collected.push(...(await readSkillFilesRecursive(baseDir, fullPath)));
    } else if (entry.isFile()) {
      const rel = path.relative(baseDir, fullPath).split(path.sep).join('/');
      const raw = stripBom(await fs.readFile(fullPath, 'utf8'));
      collected.push({
        relativePath: rel,
        content: raw.replace(/\r\n/g, '\n'),
      });
    }
  }

  return collected;
}

export async function loadSourceBundle(rootDir: string): Promise<SourceBundle> {
  const resolvedRoot = path.resolve(rootDir);
  const dotaiDir = path.join(resolvedRoot, DOTAI_DIR_NAME);

  if (!(await fileExists(dotaiDir))) {
    throw new Error(
      `No "${DOTAI_DIR_NAME}/" directory found in ${resolvedRoot}. Run "dotai init" or "dotai import" first.`,
    );
  }

  const configPath = path.join(dotaiDir, CONFIG_FILE_NAME);
  let config: DotaiConfig;
  if (await fileExists(configPath)) {
    const rawConfig = stripBom(await fs.readFile(configPath, 'utf8'));
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawConfig);
    } catch (err) {
      throw new Error(
        `Invalid JSON in ${path.relative(resolvedRoot, configPath)}: ${(err as Error).message}`,
      );
    }
    config = DotaiConfigSchema.parse(parsedJson);
  } else {
    config = DotaiConfigSchema.parse({});
  }

  const rulesPath = path.join(dotaiDir, config.rulesDir);
  const rules: RuleDocument[] = [];
  const usedRuleSlugs = new Set<string>();
  if (await fileExists(rulesPath)) {
    const entries = await fs.readdir(rulesPath, { withFileTypes: true });
    const markdownFiles = entries
      .filter((entry) => entry.isFile() && /\.(md|mdc)$/i.test(entry.name))
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b));

    for (const fileName of markdownFiles) {
      const fullPath = path.join(rulesPath, fileName);
      const raw = stripBom(await fs.readFile(fullPath, 'utf8'));
      const slug = disambiguateSlug(slugifyFilename(fileName), usedRuleSlugs);
      const parsed = parseRuleMarkdown(raw, slug);
      rules.push({
        slug,
        filePath: fullPath,
        description: parsed.description,
        globs: parsed.globs,
        alwaysApply: parsed.alwaysApply,
        content: parsed.body,
      });
    }
  }

  const skillsPath = path.join(dotaiDir, config.skillsDir);
  const skills: SkillDocument[] = [];
  const usedSkillSlugs = new Set<string>();
  if (await fileExists(skillsPath)) {
    const entries = await fs.readdir(skillsPath, { withFileTypes: true });
    const skillDirs = entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b));

    for (const dirName of skillDirs) {
      const dirPath = path.join(skillsPath, dirName);
      const files = await readSkillFilesRecursive(dirPath, dirPath);
      if (files.length === 0) continue;
      skills.push({
        slug: disambiguateSlug(slugifyFilename(dirName), usedSkillSlugs),
        dirPath,
        files,
      });
    }
  }

  const mcpPath = path.join(dotaiDir, config.mcpFile);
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
    mcp = McpConfigSchema.parse(parsedJson);
  }

  const ignorePath = path.join(dotaiDir, config.ignoreFile);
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
