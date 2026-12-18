import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseRuleMarkdown } from '../src/core/frontmatter.js';
import { loadSourceBundle } from '../src/core/loader.js';
import { appliesToTarget, resolveTargetFilter } from '../src/types.js';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dotai-filter-'));
  tempDirs.push(dir);
  return dir;
}

async function writeFile(root: string, rel: string, content: string): Promise<void> {
  const full = path.join(root, ...rel.split('/'));
  await fs.mkdir(path.dirname(full), { recursive: true });
  await fs.writeFile(full, content, 'utf8');
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('frontmatter targets/exclude parsing', () => {
  it('parses inline list syntax', () => {
    expect(parseRuleMarkdown('---\ntargets: [claude, cursor]\n---\nx', 's').targets).toEqual([
      'claude',
      'cursor',
    ]);
  });

  it('parses comma-separated syntax', () => {
    expect(parseRuleMarkdown('---\ntargets: claude, cursor\n---\nx', 's').targets).toEqual([
      'claude',
      'cursor',
    ]);
  });

  it('parses YAML dash list syntax', () => {
    const parsed = parseRuleMarkdown(
      '---\ntargets:\n  - claude\n  - cursor\nalwaysApply: false\n---\nx',
      's',
    );
    expect(parsed.targets).toEqual(['claude', 'cursor']);
    expect(parsed.alwaysApply).toBe(false);
  });

  it('normalizes exclude values to lowercase without spaces', () => {
    expect(parseRuleMarkdown('---\nexclude: [ Copilot ]\n---\nx', 's').exclude).toEqual([
      'copilot',
    ]);
  });

  it('leaves targets and exclude undefined when absent', () => {
    const parsed = parseRuleMarkdown('---\ndescription: d\n---\nx', 's');
    expect(parsed.targets).toBeUndefined();
    expect(parsed.exclude).toBeUndefined();
  });

  it('keeps an explicitly empty list as []', () => {
    expect(parseRuleMarkdown('---\ntargets: []\n---\nx', 's').targets).toEqual([]);
  });

  it('does not treat dash items after globs as targets', () => {
    const parsed = parseRuleMarkdown(
      '---\nglobs:\n  - src/**/*.ts\nexclude:\n  - zed\n---\nx',
      's',
    );
    expect(parsed.globs).toEqual(['src/**/*.ts']);
    expect(parsed.exclude).toEqual(['zed']);
  });
});

describe('resolveTargetFilter', () => {
  it('rejects unknown target names naming the file', () => {
    expect(() => resolveTargetFilter({ targets: ['claud'] }, 'rules/x.md')).toThrow(
      /Unknown target "claud".*rules\/x\.md/,
    );
  });

  it('rejects targets and exclude together', () => {
    expect(() =>
      resolveTargetFilter({ targets: ['claude'], exclude: ['cursor'] }, 'rules/x.md'),
    ).toThrow(/both "targets" and "exclude"/);
  });

  it('rejects an empty targets list', () => {
    expect(() => resolveTargetFilter({ targets: [] }, 'rules/x.md')).toThrow(
      /"targets" is empty/,
    );
  });

  it('returns validated names', () => {
    expect(resolveTargetFilter({ exclude: ['copilot'] }, 'rules/x.md')).toEqual({
      exclude: ['copilot'],
    });
    expect(resolveTargetFilter({}, 'rules/x.md')).toEqual({});
  });
});

describe('appliesToTarget', () => {
  it('applies everywhere without a filter', () => {
    expect(appliesToTarget({}, 'zed')).toBe(true);
  });

  it('honours targets', () => {
    expect(appliesToTarget({ targets: ['claude'] }, 'cursor')).toBe(false);
    expect(appliesToTarget({ targets: ['claude'] }, 'claude')).toBe(true);
  });

  it('honours exclude', () => {
    expect(appliesToTarget({ exclude: ['cursor'] }, 'cursor')).toBe(false);
    expect(appliesToTarget({ exclude: ['cursor'] }, 'claude')).toBe(true);
  });
});

describe('loader target filters', () => {
  it('loads targets on rules and exclude on skills', async () => {
    const dir = await makeTempDir();
    await writeFile(dir, '.dotai/rules/only-claude.md', '---\ntargets: [claude]\n---\nBody');
    await writeFile(
      dir,
      '.dotai/skills/review/SKILL.md',
      '---\nname: review\nexclude: [copilot]\n---\nSkill body',
    );

    const bundle = await loadSourceBundle(dir);
    expect(bundle.rules[0]!.targets).toEqual(['claude']);
    expect(bundle.skills[0]!.exclude).toEqual(['copilot']);
  });

  it('rejects a rule with an unknown target', async () => {
    const dir = await makeTempDir();
    await writeFile(dir, '.dotai/rules/typo.md', '---\ntargets: [claud]\n---\nBody');
    await expect(loadSourceBundle(dir)).rejects.toThrow(/Unknown target "claud".*rules\/typo\.md/);
  });

  it('rejects a skill with an unknown exclude target', async () => {
    const dir = await makeTempDir();
    await writeFile(dir, '.dotai/skills/s/SKILL.md', '---\nexclude: [nope]\n---\nBody');
    await expect(loadSourceBundle(dir)).rejects.toThrow(/Unknown target "nope".*skills\/s\/SKILL\.md/);
  });
});
