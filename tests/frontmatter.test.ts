import { describe, expect, it } from 'vitest';
import {
  formatFrontmatter,
  parseRuleMarkdown,
} from '../src/core/frontmatter.js';

describe('parseRuleMarkdown', () => {
  it('parses frontmatter with description, inline globs, and alwaysApply', () => {
    const raw = [
      '---',
      'description: "TypeScript conventions"',
      'globs: "*.ts, *.tsx"',
      'alwaysApply: false',
      '---',
      '',
      '# TS Rules',
      '- Use strict mode.',
    ].join('\r\n');

    const parsed = parseRuleMarkdown(raw, 'fallback');
    expect(parsed.description).toBe('TypeScript conventions');
    expect(parsed.globs).toEqual(['*.ts', '*.tsx']);
    expect(parsed.alwaysApply).toBe(false);
    expect(parsed.body).toBe('# TS Rules\n- Use strict mode.');
  });

  it('parses YAML list globs', () => {
    const raw = `---
description: Backend rules
globs:
  - src/api/**/*.ts
  - src/db/**/*.ts
---

Validate all inputs.`;

    const parsed = parseRuleMarkdown(raw, 'backend');
    expect(parsed.description).toBe('Backend rules');
    expect(parsed.globs).toEqual(['src/api/**/*.ts', 'src/db/**/*.ts']);
    expect(parsed.alwaysApply).toBe(true);
    expect(parsed.body).toBe('Validate all inputs.');
  });

  it('falls back gracefully when no frontmatter exists', () => {
    const parsed = parseRuleMarkdown('# Plain rule\nDo good work.', 'plain');
    expect(parsed.description).toBe('plain');
    expect(parsed.globs).toEqual([]);
    expect(parsed.alwaysApply).toBe(true);
    expect(parsed.body).toBe('# Plain rule\nDo good work.');
  });

  it('formats frontmatter cleanly', () => {
    const out = formatFrontmatter({
      description: 'API rules',
      globs: ['src/*.ts'],
      alwaysApply: false,
    });
    expect(out).toBe(
      '---\ndescription: "API rules"\nglobs: src/*.ts\nalwaysApply: false\n---',
    );
  });
});
