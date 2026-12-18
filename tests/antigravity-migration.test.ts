import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { generateFilesForTargets } from '../src/adapters/index.js';
import { GENERATED_MD_BANNER } from '../src/adapters/shared.js';
import { runImport } from '../src/commands/import.js';
import { runSync } from '../src/commands/sync.js';
import type { SourceBundle } from '../src/types.js';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dotai-agents-'));
  tempDirs.push(dir);
  return dir;
}

async function writeFile(root: string, rel: string, content: string): Promise<void> {
  const full = path.join(root, ...rel.split('/'));
  await fs.mkdir(path.dirname(full), { recursive: true });
  await fs.writeFile(full, content, 'utf8');
}

async function exists(root: string, rel: string): Promise<boolean> {
  try {
    await fs.access(path.join(root, ...rel.split('/')));
    return true;
  } catch {
    return false;
  }
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

async function makeProject(): Promise<string> {
  const dir = await makeTempDir();
  await writeFile(dir, '.dotai/config.json', JSON.stringify({ targets: ['antigravity'] }));
  await writeFile(dir, '.dotai/rules/general.md', '# General\n');
  await writeFile(dir, '.dotai/skills/review/SKILL.md', '---\nname: review\n---\nReview.\n');
  return dir;
}

async function addLegacyFiles(dir: string): Promise<void> {
  await writeFile(dir, '.agent/rules/old.md', `---\nalwaysApply: true\n---\n\n${GENERATED_MD_BANNER}\n\nOld\n`);
  await writeFile(dir, '.agent/rules/mine.md', '# Mine, hand written\n');
  await writeFile(dir, '.agent/skills/old/SKILL.md', `---\nname: old\n---\n\n${GENERATED_MD_BANNER}\n\nOld skill\n`);
  await writeFile(dir, '.agent/mcp.json', '{"mcpServers":{}}\n');
}

describe('antigravity .agents/ layout', () => {
  it('writes rules and skills under .agents/', async () => {
    const dir = await makeProject();
    await runSync({ rootDir: dir });
    expect(await exists(dir, '.agents/rules/general.md')).toBe(true);
    expect(await exists(dir, '.agents/skills/review/SKILL.md')).toBe(true);
    expect(await exists(dir, '.agent/rules')).toBe(false);
    expect(await exists(dir, '.agent/skills')).toBe(false);
  });

  it('reports legacy generated files without deleting them when not cleaning', async () => {
    const dir = await makeProject();
    await addLegacyFiles(dir);
    const res = await runSync({ rootDir: dir, dryRun: true });
    expect(res.legacyOrphans.sort()).toEqual([
      '.agent/rules/old.md',
      '.agent/skills/old/SKILL.md',
    ]);
    expect(await exists(dir, '.agent/rules/old.md')).toBe(true);

    await runSync({ rootDir: dir });
    expect(await exists(dir, '.agent/rules/old.md')).toBe(true);
    expect(await exists(dir, '.agent/skills/old/SKILL.md')).toBe(true);
  });

  it('removes only banner files from legacy dirs with --clean', async () => {
    const dir = await makeProject();
    await addLegacyFiles(dir);
    const res = await runSync({ rootDir: dir, clean: true });

    const deleted = res.files.filter((f) => f.status === 'deleted').map((f) => f.file.relativePath);
    expect(deleted.sort()).toEqual(['.agent/rules/old.md', '.agent/skills/old/SKILL.md']);
    expect(res.legacyOrphans).toEqual([]);
    expect(await exists(dir, '.agent/rules/old.md')).toBe(false);
    expect(await exists(dir, '.agent/skills/old')).toBe(false);
    expect(await exists(dir, '.agent/skills')).toBe(false);
    expect(await exists(dir, '.agent/rules/mine.md')).toBe(true);
    expect(await exists(dir, '.agent/mcp.json')).toBe(true);
  });

  it('removes an emptied legacy rules dir but keeps .agent/ when it has other files', async () => {
    const dir = await makeProject();
    await writeFile(dir, '.agent/rules/old.md', `${GENERATED_MD_BANNER}\n\nOld\n`);
    await writeFile(dir, '.agent/mcp.json', '{}\n');
    await runSync({ rootDir: dir, clean: true });
    expect(await exists(dir, '.agent/rules')).toBe(false);
    expect(await exists(dir, '.agent/mcp.json')).toBe(true);
  });

  it('never scans legacy dirs in global scope', () => {
    const bundle: SourceBundle = {
      rootDir: '/h',
      dotaiDir: '/h/.dotai',
      config: { targets: ['antigravity'], rulesDir: 'rules', skillsDir: 'skills', mcpFile: 'mcp.json', ignoreFile: 'ignore' },
      ignorePatterns: [],
      rules: [],
      skills: [{ slug: 's', dirPath: '/h/.dotai/skills/s', files: [{ relativePath: 'SKILL.md', content: 'x' }] }],
      mcp: { servers: {} },
    };
    const paths = generateFilesForTargets(bundle, undefined, 'global').map((f) => f.relativePath);
    expect(paths).toEqual(['.gemini/config/skills/s/SKILL.md']);
  });
});

describe('antigravity import from both layouts', () => {
  it('imports legacy .agent/rules and new .agents/skills', async () => {
    const dir = await makeTempDir();
    await writeFile(dir, '.agent/rules/x.md', '# X rule\n');
    await writeFile(dir, '.agents/skills/y/SKILL.md', '---\nname: y\n---\nY skill\n');
    await runImport({ rootDir: dir });
    expect(await fs.readFile(path.join(dir, '.dotai/rules/x.md'), 'utf8')).toContain('X rule');
    expect(await fs.readFile(path.join(dir, '.dotai/skills/y/SKILL.md'), 'utf8')).toContain('Y skill');
  });

  it('imports .agents/rules', async () => {
    const dir = await makeTempDir();
    await writeFile(dir, '.agents/rules/z.md', '# Z rule\n');
    await runImport({ rootDir: dir });
    expect(await fs.readFile(path.join(dir, '.dotai/rules/z.md'), 'utf8')).toContain('Z rule');
  });

  it('imports an identical skill present in both layouts once without conflict', async () => {
    const dir = await makeTempDir();
    await writeFile(dir, '.agent/skills/z/SKILL.md', '# Z\n');
    await writeFile(dir, '.agents/skills/z/SKILL.md', '# Z\n');
    let prompted = 0;
    const res = await runImport({
      rootDir: dir,
      async resolveSkillConflict() {
        prompted += 1;
        return 'keep-existing';
      },
    });
    expect(prompted).toBe(0);
    expect(res.skillConflicts).toEqual([]);
    expect(await fs.readFile(path.join(dir, '.dotai/skills/z/SKILL.md'), 'utf8')).toBe('# Z\n');
  });
});
