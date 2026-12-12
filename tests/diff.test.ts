import { describe, expect, it } from 'vitest';
import { compactDiffLines, computeLineDiff } from '../src/core/diff.js';

describe('computeLineDiff', () => {
  it('detects added, removed, and unchanged lines', () => {
    const before = 'line 1\nline 2\nline 3\n';
    const after = 'line 1\nline 2 edited\nline 3\nline 4\n';

    const diff = computeLineDiff(before, after);
    expect(diff).toEqual([
      { type: 'context', text: 'line 1' },
      { type: 'remove', text: 'line 2' },
      { type: 'add', text: 'line 2 edited' },
      { type: 'context', text: 'line 3' },
      { type: 'add', text: 'line 4' },
    ]);
  });

  it('compacts long unchanged stretches with ellipsis', () => {
    const before = Array.from({ length: 12 }, (_, i) => `row ${i + 1}`).join('\n');
    const after = before.replace('row 1', 'row 1 changed');

    const compacted = compactDiffLines(computeLineDiff(before, after), 1);
    expect(compacted.some((l) => l.type === 'ellipsis')).toBe(true);
    expect(compacted.length).toBeLessThan(12);
  });
});
