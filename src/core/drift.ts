import fs from 'node:fs/promises';
import path from 'node:path';
import { stripBom } from './frontmatter.js';

export interface DriftIssue {
  kind: 'broken-path' | 'broken-script';
  reference: string;
  message: string;
}

const IGNORED_PATH_PREFIXES = [
  'path/to/',
  'your/',
  'example/',
  'foo/',
  'bar/',
  'dist/',
  'build/',
  'out/',
  'coverage/',
  'node_modules/',
  '.dotai/',
  '.cursor/',
  '.claude/',
  '.gemini/',
  '.codex/',
  '.agent/',
  '.agents/',
  '.opencode/',
  '.zed/',
  '.windsurf/',
  '.clinerules/',
  '.vscode/',
  '.git/',
];

const KNOWN_FILE_EXT_REGEX =
  /\.(?:ts|tsx|js|jsx|mjs|cjs|json|md|mdc|yml|yaml|toml|sh|ps1|py|go|rs|css|html|sql|txt|svg)$/i;

const SCRIPT_COMMAND_REGEX =
  /^(?:npm|pnpm|yarn)\s+run\s+([a-zA-Z0-9:._-]+)(?:\s|$)/;

export async function loadPackageScripts(
  rootDir: string,
): Promise<Set<string> | null> {
  const pkgPath = path.join(rootDir, 'package.json');
  let raw: string;
  try {
    raw = stripBom(await fs.readFile(pkgPath, 'utf8'));
  } catch {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (
    !parsed ||
    typeof parsed !== 'object' ||
    Array.isArray(parsed) ||
    !('scripts' in parsed)
  ) {
    return null;
  }

  const scripts = (parsed as { scripts?: unknown }).scripts;
  if (!scripts || typeof scripts !== 'object' || Array.isArray(scripts)) {
    return null;
  }

  return new Set(Object.keys(scripts));
}

function stripFencedCodeBlocks(markdown: string): string {
  const normalized = markdown.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  const outsideFence: string[] = [];

  let activeFenceChar: '`' | '~' | null = null;
  let activeFenceLen = 0;

  for (const line of lines) {
    if (activeFenceChar === null) {
      const openMatch = /^[ \t]*(`{3,}|~{3,})/.exec(line);
      if (openMatch && openMatch[1]) {
        const fence = openMatch[1];
        const fenceChar = fence[0] as '`' | '~';
        const rest = line.slice(openMatch[0].length);
        if (fenceChar === '~' || !rest.includes('`')) {
          activeFenceChar = fenceChar;
          activeFenceLen = fence.length;
          continue;
        }
      }
      outsideFence.push(line);
    } else {
      const trimmed = line.trim();
      if (
        trimmed.length >= activeFenceLen &&
        [...trimmed].every((ch) => ch === activeFenceChar)
      ) {
        activeFenceChar = null;
        activeFenceLen = 0;
      }
    }
  }

  return outsideFence.join('\n');
}

export function extractInlineCodeSpans(markdown: string): string[] {
  const plain = stripFencedCodeBlocks(markdown);
  const spans: string[] = [];
  const regex = /(?<!`)(`+)(?!`)([^\n`]+)\1(?!`)/g;

  let match: RegExpExecArray | null;
  while ((match = regex.exec(plain)) !== null) {
    const text = (match[2] ?? '').trim();
    if (text.length > 0) {
      spans.push(text);
    }
  }

  return spans;
}

function normalizeCandidatePath(span: string): string | null {
  if (
    !span ||
    /\s/.test(span) ||
    /[*?<>"{}$|~:@]/.test(span) ||
    span.startsWith('-') ||
    span.startsWith('/') ||
    span.startsWith('\\') ||
    span.startsWith('..') ||
    span.startsWith('http')
  ) {
    return null;
  }

  if (!span.includes('/') && !span.includes('\\')) {
    return null;
  }

  let normalized = span.replace(/\\/g, '/');
  if (normalized.startsWith('./')) {
    normalized = normalized.slice(2);
  }
  if (!normalized || normalized.startsWith('/')) {
    return null;
  }

  for (const prefix of IGNORED_PATH_PREFIXES) {
    const barePrefix = prefix.slice(0, -1);
    if (normalized === barePrefix || normalized.startsWith(prefix)) {
      return null;
    }
  }

  const isDirectory = normalized.endsWith('/');
  if (!isDirectory && !KNOWN_FILE_EXT_REGEX.test(normalized)) {
    return null;
  }

  return normalized;
}

export async function checkMarkdownDrift(
  rootDir: string,
  markdown: string,
  packageScripts: Set<string> | null,
): Promise<DriftIssue[]> {
  const spans = extractInlineCodeSpans(markdown);
  const issues: DriftIssue[] = [];
  const seenScripts = new Set<string>();
  const seenPaths = new Set<string>();

  for (const span of spans) {
    if (packageScripts !== null) {
      const scriptMatch = SCRIPT_COMMAND_REGEX.exec(span);
      if (scriptMatch && scriptMatch[1]) {
        const scriptName = scriptMatch[1];
        if (!packageScripts.has(scriptName) && !seenScripts.has(scriptName)) {
          seenScripts.add(scriptName);
          issues.push({
            kind: 'broken-script',
            reference: span,
            message: `Referenced script "${scriptName}" was not found in package.json scripts.`,
          });
        }
        continue;
      }
    }

    const candidate = normalizeCandidatePath(span);
    if (!candidate || seenPaths.has(candidate)) {
      continue;
    }
    seenPaths.add(candidate);

    const trimmedTarget = candidate.replace(/\/$/, '');
    const targetPath = path.join(rootDir, ...trimmedTarget.split('/'));
    try {
      await fs.access(targetPath);
    } catch {
      issues.push({
        kind: 'broken-path',
        reference: candidate,
        message: `Referenced path "${candidate}" does not exist in ${path.basename(rootDir) || 'project'}.`,
      });
    }
  }

  return issues;
}
