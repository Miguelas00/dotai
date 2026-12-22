/** Control characters, plus the bidi controls that reorder what a terminal shows. */
const UNSAFE_CHARS = /[\u0000-\u0008\u000a-\u001f\u007f-\u009f\u200e\u200f\u061c\u202a-\u202e\u2066-\u2069]/g;

function escapeChar(ch: string): string {
  if (ch === '\n') return '\\n';
  if (ch === '\r') return '\\r';
  return `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`;
}

/**
 * Makes untrusted text (file names, server names, remote errors) safe to print on
 * one line: escape sequences could hide or rewrite what the user reads, and a line
 * break could start a GitHub Actions workflow command (`::stop-commands::`).
 */
export function printable(text: string): string {
  // `##[command]` is the older workflow command syntax, valid anywhere in a line.
  return text.replace(UNSAFE_CHARS, escapeChar).replace(/##\[/g, '# #[');
}

/** Same as `printable`, for messages that legitimately span several lines. */
export function printableLines(text: string): string {
  return text
    .split(/\r?\n/)
    .map((line, i) => (i > 0 && /^\s*::/.test(line) ? printable(line).replace('::', ': :') : printable(line)))
    .join('\n');
}
