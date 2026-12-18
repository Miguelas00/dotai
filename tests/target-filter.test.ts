import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseRuleMarkdown } from '../src/core/frontmatter.js';
import { loadSourceBundle } from '../src/core/loader.js';
import { generateFilesForTargets } from '../src/adapters/index.js';
import { appliesToTarget, resolveTargetFilter } from '../src/types.js';
import type { RuleDocument, SkillDocument, SourceBundle, TargetName } from '../src/types.js';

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


function makeBundle(
  rules: RuleDocument[],
  skills: SkillDocument[] = [],
  targets: TargetName[] = ['cursor', 'claude', 'gemini', 'codex', 'windsurf'],
): SourceBundle {
  return {
    rootDir: '/repo',
    dotaiDir: '/repo/.dotai',
    config: {
      targets,
      rulesDir: 'rules',
      skillsDir: 'skills',
      mcpFile: 'mcp.json',
      ignoreFile: 'ignore',
    },
    ignorePatterns: [],
    rules,
    skills,
    mcp: { servers: {} },
  };
}

function rule(slug: string, extra: Partial<RuleDocument> = {}): RuleDocument {
  return {
    slug,
    filePath: `/repo/.dotai/rules/${slug}.md`,
    description: `Rule ${slug}`,
    globs: [],
    alwaysApply: true,
    content: `Body ${slug}`,
    ...extra,
  };
}

describe('generateFilesForTargets with filters', () => {
  it('includes a targeted rule only in its targets', () => {
    const files = generateFilesForTargets(
      makeBundle([rule('a'), rule('b', { targets: ['claude'] })]),
    );
    const byPath = new Map(files.map((f) => [f.relativePath, f.content]));
    expect(byPath.get('CLAUDE.md')).toContain('Rule a');
    expect(byPath.get('CLAUDE.md')).toContain('Rule b');
    expect(byPath.get('GEMINI.md')).toContain('Rule a');
    expect(byPath.get('GEMINI.md')).not.toContain('Rule b');
    expect(byPath.get('AGENTS.md')).not.toContain('Rule b');
  });

  it('skips excluded targets for per-file rules', () => {
    const paths = generateFilesForTargets(
      makeBundle([rule('x', { exclude: ['cursor'] })]),
    ).map((f) => f.relativePath);
    expect(paths).not.toContain('.cursor/rules/x.mdc');
    expect(paths).toContain('.windsurf/rules/x.md');
  });

  it('generates a targeted skill only for its targets', () => {
    const skill: SkillDocument = {
      slug: 'review',
      dirPath: '/repo/.dotai/skills/review',
      files: [{ relativePath: 'SKILL.md', content: '---\nname: review\n---\nDo it' }],
      targets: ['claude'],
    };
    const skillPaths = generateFilesForTargets(makeBundle([], [skill]))
      .filter((f) => f.kind === 'skill')
      .map((f) => f.relativePath);
    expect(skillPaths).toEqual(['.claude/skills/review/SKILL.md']);
  });

  it('does not fail when the selected target is filtered out', () => {
    const files = generateFilesForTargets(
      makeBundle([rule('only-cursor', { targets: ['cursor'] })]),
      ['claude'],
    );
    expect(files.map((f) => f.relativePath)).not.toContain('CLAUDE.md');
  });

  it('throws when a shared global file would get different content', () => {
    const bundle = makeBundle([rule('g', { targets: ['gemini'] }), rule('all')], [], [
      'gemini',
      'antigravity',
    ]);
    expect(() => generateFilesForTargets(bundle, undefined, 'global')).toThrow(
      /gemini.*antigravity.*\.gemini\/GEMINI\.md|\.gemini\/GEMINI\.md.*gemini.*antigravity/,
    );
  });

  it('shares a global file when content is identical', () => {
    const files = generateFilesForTargets(
      makeBundle([rule('all')], [], ['gemini', 'antigravity']),
      undefined,
      'global',
    );
    const shared = files.find((f) => f.relativePath === '.gemini/GEMINI.md');
    expect(shared?.sharedTargets).toEqual(['antigravity']);
  });
});

describe('agy review regressions', () => {
  it('ignores whitespace-only list items', () => {
    expect(parseRuleMarkdown('---\ntargets:\n  - "   "\n  - claude\n---\nx', 's').targets).toEqual([
      'claude',
    ]);
  });

  it('ignores indented targets lines inside a multi-line description', () => {
    const parsed = parseRuleMarkdown(
      '---\ndescription: |\n  Notes\n  targets: nonsense\n---\nx',
      's',
    );
    expect(parsed.targets).toBeUndefined();
  });

  it('detects shared-path conflicts even when only one target is selected', () => {
    const bundle = makeBundle([rule('g', { targets: ['gemini'] }), rule('all')], [], [
      'gemini',
      'antigravity',
    ]);
    expect(() => generateFilesForTargets(bundle, ['antigravity'], 'global')).toThrow(
      /\.gemini\/GEMINI\.md/,
    );
  });
});

