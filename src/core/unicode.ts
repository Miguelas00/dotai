export type HiddenUnicodeCategory = 'bidi' | 'unicode-tag' | 'zero-width' | 'invisible';

export interface HiddenUnicodeFinding {
  category: HiddenUnicodeCategory;
  codePoint: string;
  line: number;
  count: number;
}

const EXTENDED_PICTOGRAPHIC_REGEX = /\p{Extended_Pictographic}/u;

function isEmojiJoinContext(chars: string[], index: number): boolean {
  if (index <= 0 || index >= chars.length - 1) return false;
  const next = chars[index + 1] ?? '';
  if (!EXTENDED_PICTOGRAPHIC_REGEX.test(next)) return false;

  const prev = chars[index - 1] ?? '';
  if (EXTENDED_PICTOGRAPHIC_REGEX.test(prev)) return true;

  const prevCp = prev.codePointAt(0);
  // Handle Variation Selector-16 (U+FE0F) or Fitzpatrick skin-tone modifiers (U+1F3FB..U+1F3FF) before ZWJ
  if (
    prevCp !== undefined &&
    (prevCp === 0xfe0f || (prevCp >= 0x1f3fb && prevCp <= 0x1f3ff)) &&
    index >= 2
  ) {
    const beforeModifier = chars[index - 2] ?? '';
    return EXTENDED_PICTOGRAPHIC_REGEX.test(beforeModifier);
  }
  return false;
}

function classifyCodePoint(
  chars: string[],
  index: number,
): HiddenUnicodeCategory | null {
  const ch = chars[index];
  if (!ch) return null;
  const cp = ch.codePointAt(0);
  if (cp === undefined) return null;

  if (
    (cp >= 0x202a && cp <= 0x202e) ||
    (cp >= 0x2066 && cp <= 0x2069) ||
    cp === 0x200e ||
    cp === 0x200f ||
    cp === 0x061c
  ) {
    return 'bidi';
  }

  if (cp >= 0xe0000 && cp <= 0xe007f) {
    return 'unicode-tag';
  }

  // Variation Selectors Supplement (used to smuggle invisible data) and the
  // invisible math operators. Ordinary emoji selectors (U+FE0E/FE0F) stay allowed.
  if ((cp >= 0xe0100 && cp <= 0xe01ef) || (cp >= 0x2061 && cp <= 0x2064)) {
    return 'invisible';
  }

  if (cp === 0x200b || cp === 0x200c || cp === 0x2060) {
    return 'zero-width';
  }

  if (cp === 0xfeff && index > 0) {
    return 'zero-width';
  }

  if (cp === 0x200d && !isEmojiJoinContext(chars, index)) {
    return 'zero-width';
  }

  return null;
}

function formatCodePoint(cp: number): string {
  return `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`;
}

export function scanHiddenUnicode(text: string): HiddenUnicodeFinding[] {
  const chars = [...text];
  const map = new Map<string, HiddenUnicodeFinding>();
  let line = 1;

  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i]!;
    if (ch === '\n') {
      line += 1;
      continue;
    }

    const category = classifyCodePoint(chars, i);
    if (!category) continue;

    const cp = ch.codePointAt(0)!;
    const codePoint = formatCodePoint(cp);
    const key = `${category}:${codePoint}`;
    const existing = map.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      map.set(key, { category, codePoint, line, count: 1 });
    }
  }

  return Array.from(map.values());
}

export function stripHiddenUnicode(text: string): {
  cleaned: string;
  removedCount: number;
} {
  const chars = [...text];
  const kept: string[] = [];
  let removedCount = 0;

  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i]!;
    if (classifyCodePoint(chars, i) !== null) {
      removedCount += 1;
    } else {
      kept.push(ch);
    }
  }

  return { cleaned: kept.join(''), removedCount };
}
