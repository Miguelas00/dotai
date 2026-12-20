export interface ParsedRuleFrontmatter {
  description: string;
  globs: string[];
  alwaysApply: boolean;
  body: string;
  hasUnclosedFrontmatter?: boolean;
  /** Raw target names (lowercased, trimmed) when the `targets` key is present */
  targets?: string[];
  /** Raw target names (lowercased, trimmed) when the `exclude` key is present */
  exclude?: string[];
}

export function stripBom(raw: string): string {
  return raw.replace(/^\uFEFF/, '');
}

function unescapeDoubleQuoted(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i]!;
    if (ch === '\\' && i + 1 < value.length) {
      const next = value[i + 1]!;
      if (next === '"' || next === '\\') {
        out += next;
        i += 1;
        continue;
      }
      if (next === 'r') {
        out += '\r';
        i += 1;
        continue;
      }
      if (next === 'n') {
        out += '\n';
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

function stripQuotes(value: string): string {
  const trimmed = value.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    return unescapeDoubleQuoted(trimmed.slice(1, -1));
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  return trimmed;
}

function stripYamlInlineComment(line: string): string {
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
      if (i === 0 || /\s/.test(line[i - 1]!)) {
        return line.slice(0, i).trimEnd();
      }
    }
  }
  return line;
}

function splitCommaRespectingQuotes(raw: string): string[] {
  const items: string[] = [];
  let inDouble = false;
  let inSingle = false;
  let braceDepth = 0;
  let start = 0;
  for (let i = 0; i <= raw.length; i += 1) {
    const ch = raw[i];
    if (i === raw.length) {
      items.push(raw.slice(start));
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
    } else if (!inDouble && !inSingle) {
      if (ch === '{') braceDepth += 1;
      else if (ch === '}' && braceDepth > 0) braceDepth -= 1;
      else if (ch === ',' && braceDepth === 0) {
        items.push(raw.slice(start, i));
        start = i + 1;
      }
    }
  }
  return items;
}

function parseInlineGlobs(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];

  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed.map((item) => String(item).trim()).filter(Boolean);
      }
    } catch {
      const inner = trimmed.slice(1, -1);
      return splitCommaRespectingQuotes(inner)
        .map((item) => stripQuotes(item))
        .filter(Boolean);
    }
  }

  // Split first, then unquote each item: stripping the outer quotes of
  // `"a", "b"` first would leave `a", "b` and glue both globs together.
  const items = splitCommaRespectingQuotes(trimmed).map((item) => item.trim()).filter(Boolean);
  if (items.length === 1) {
    // A single quoted string is a comma-separated list too: "src/**/*.ts, tests/**/*.ts"
    return splitCommaRespectingQuotes(stripQuotes(items[0]!))
      .map((item) => stripQuotes(item.trim()))
      .filter(Boolean);
  }
  return items.map((item) => stripQuotes(item)).filter(Boolean);
}

/**
 * Parses optional YAML-like frontmatter from a Markdown/MDC rule file.
 * Normalizes line endings to LF for deterministic cross-platform output.
 */
export function parseRuleMarkdown(
  raw: string,
  fallbackDescription: string,
): ParsedRuleFrontmatter {
  const normalized = stripBom(raw).replace(/\r\n/g, '\n');

  const openMatch = /^---[ \t]*\n/.exec(normalized);
  if (!openMatch) {
    return {
      description: fallbackDescription,
      globs: [],
      alwaysApply: true,
      body: normalized.trim(),
    };
  }

  const openEnd = openMatch[0].length;
  const closingMatch = /(?:^|\n)---[ \t]*(?=\n|$)/.exec(normalized.slice(openEnd));
  if (!closingMatch || closingMatch.index === undefined) {
    return {
      description: fallbackDescription,
      globs: [],
      alwaysApply: true,
      body: normalized.trim(),
      hasUnclosedFrontmatter: true,
    };
  }

  const closingStart =
    openEnd + closingMatch.index + (closingMatch[0].startsWith('\n') ? 1 : 0);
  const frontmatterBlock = normalized.slice(openEnd, closingStart).replace(/\n$/, '');
  const body = normalized
    .slice(closingStart + closingMatch[0].replace(/^\n/, '').length)
    .replace(/^\n+/, '')
    .trim();

  let description = fallbackDescription;
  let globs: string[] = [];
  let alwaysApply = true;
  let targets: string[] | undefined;
  let exclude: string[] | undefined;

  const lines = frontmatterBlock.split('\n');
  let readingList: 'globs' | 'targets' | 'exclude' | null = null;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }

    if (readingList && trimmed.startsWith('- ')) {
      const item = stripQuotes(stripYamlInlineComment(trimmed.slice(2)).trim());
      if (readingList === 'globs') {
        if (item) globs.push(item);
      } else {
        const name = normalizeTargetName(item);
        if (name) (readingList === 'targets' ? targets! : exclude!).push(name);
      }
      continue;
    }

    readingList = null;

    const colonIndex = trimmed.indexOf(':');
    if (colonIndex === -1) continue;

    const key = trimmed.slice(0, colonIndex).trim();
    const rawValue = stripYamlInlineComment(trimmed.slice(colonIndex + 1)).trim();

    if (key === 'description' && rawValue) {
      description = stripQuotes(rawValue);
    } else if (key === 'alwaysApply') {
      alwaysApply = stripQuotes(rawValue).toLowerCase() !== 'false';
    } else if (key === 'globs') {
      if (!rawValue) {
        readingList = 'globs';
      } else {
        globs = parseInlineGlobs(rawValue);
      }
    } else if ((key === 'targets' || key === 'exclude') && !/^\s/.test(line)) {
      // Only top-level keys: an indented "targets:" belongs to a multi-line value
      const values = rawValue
        ? parseInlineGlobs(rawValue).map(normalizeTargetName).filter(Boolean)
        : [];
      if (key === 'targets') targets = values;
      else exclude = values;
      if (!rawValue) readingList = key;
    }
  }

  return {
    description,
    globs,
    alwaysApply,
    body,
    ...(targets !== undefined ? { targets } : {}),
    ...(exclude !== undefined ? { exclude } : {}),
  };
}

function normalizeTargetName(value: string): string {
  return value.trim().toLowerCase();
}

export function formatFrontmatter(meta: {
  description: string;
  globs: string[];
  alwaysApply: boolean;
}): string {
  const lines = ['---'];
  const escapedDesc = meta.description
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')
    .replace(/\t/g, '\\t');
  lines.push(`description: "${escapedDesc}"`);
  if (meta.globs.length > 0) {
    lines.push(`globs: ${meta.globs.join(', ')}`);
  }
  lines.push(`alwaysApply: ${meta.alwaysApply ? 'true' : 'false'}`);
  lines.push('---');
  return lines.join('\n');
}
