export interface DiffLine {
  type: 'context' | 'add' | 'remove';
  text: string;
}

/**
 * Computes a line-level diff using a classic LCS dynamic programming table.
 * Suitable for config and Markdown rule files.
 */
export function computeLineDiff(before: string, after: string): DiffLine[] {
  const a = before ? before.replace(/\r\n/g, '\n').split('\n') : [];
  const b = after ? after.replace(/\r\n/g, '\n').split('\n') : [];

  // Trim single trailing empty line produced by trailing LF for cleaner diffs
  if (a.length > 0 && a[a.length - 1] === '') a.pop();
  if (b.length > 0 && b[b.length - 1] === '') b.pop();

  const m = a.length;
  const n = b.length;

  const dp: Uint32Array[] = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));

  for (let i = m - 1; i >= 0; i--) {
    const row = dp[i]!;
    const nextRow = dp[i + 1]!;
    for (let j = n - 1; j >= 0; j--) {
      if (a[i] === b[j]) {
        row[j] = nextRow[j + 1]! + 1;
      } else {
        const down = nextRow[j]!;
        const right = row[j + 1]!;
        row[j] = down >= right ? down : right;
      }
    }
  }

  const result: DiffLine[] = [];
  let i = 0;
  let j = 0;

  while (i < m && j < n) {
    if (a[i] === b[j]) {
      result.push({ type: 'context', text: a[i]! });
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      result.push({ type: 'remove', text: a[i]! });
      i++;
    } else {
      result.push({ type: 'add', text: b[j]! });
      j++;
    }
  }

  while (i < m) {
    result.push({ type: 'remove', text: a[i]! });
    i++;
  }

  while (j < n) {
    result.push({ type: 'add', text: b[j]! });
    j++;
  }

  return result;
}

/**
 * Collapses long stretches of unchanged context lines around edits.
 */
export function compactDiffLines(
  lines: DiffLine[],
  contextRadius = 2,
): Array<DiffLine | { type: 'ellipsis' }> {
  const keep = new Array<boolean>(lines.length).fill(false);

  for (let idx = 0; idx < lines.length; idx++) {
    if (lines[idx]!.type !== 'context') {
      const start = Math.max(0, idx - contextRadius);
      const end = Math.min(lines.length - 1, idx + contextRadius);
      for (let k = start; k <= end; k++) {
        keep[k] = true;
      }
    }
  }

  const output: Array<DiffLine | { type: 'ellipsis' }> = [];
  let skipping = false;

  for (let idx = 0; idx < lines.length; idx++) {
    if (keep[idx]) {
      output.push(lines[idx]!);
      skipping = false;
    } else if (!skipping) {
      output.push({ type: 'ellipsis' });
      skipping = true;
    }
  }

  return output;
}
