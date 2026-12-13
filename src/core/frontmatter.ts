export interface ParsedRuleFrontmatter {
  description: string;
  globs: string[];
  alwaysApply: boolean;
  body: string;
  hasUnclosedFrontmatter?: boolean;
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
      return inner
        .split(',')
        .map((item) => stripQuotes(item))
        .filter(Boolean);
    }
  }

  return stripQuotes(trimmed)
    .split(',')
    .map((item) => stripQuotes(item))
    .filter(Boolean);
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

  if (!normalized.startsWith('---\n')) {
    return {
      description: fallbackDescription,
      globs: [],
      alwaysApply: true,
      body: normalized.trim(),
    };
  }

  const endIndex = normalized.indexOf('\n---', 4);
  if (endIndex === -1) {
    return {
      description: fallbackDescription,
      globs: [],
      alwaysApply: true,
      body: normalized.trim(),
      hasUnclosedFrontmatter: true,
    };
  }

  const frontmatterBlock = normalized.slice(4, endIndex);
  const body = normalized.slice(endIndex + 4).replace(/^\n+/, '').trim();

  let description = fallbackDescription;
  let globs: string[] = [];
  let alwaysApply = true;

  const lines = frontmatterBlock.split('\n');
  let readingGlobList = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }

    if (readingGlobList && trimmed.startsWith('- ')) {
      const globVal = stripQuotes(trimmed.slice(2));
      if (globVal) globs.push(globVal);
      continue;
    }

    readingGlobList = false;

    const colonIndex = trimmed.indexOf(':');
    if (colonIndex === -1) continue;

    const key = trimmed.slice(0, colonIndex).trim();
    const rawValue = trimmed.slice(colonIndex + 1).trim();

    if (key === 'description' && rawValue) {
      description = stripQuotes(rawValue);
    } else if (key === 'alwaysApply') {
      alwaysApply = rawValue.toLowerCase() !== 'false';
    } else if (key === 'globs') {
      if (!rawValue) {
        readingGlobList = true;
      } else {
        globs = parseInlineGlobs(rawValue);
      }
    }
  }

  return {
    description,
    globs,
    alwaysApply,
    body,
  };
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
