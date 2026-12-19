import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runAdd, type AddPreview } from '../src/commands/add.js';
import { runInit } from '../src/commands/init.js';
import { runLock } from '../src/commands/lock.js';
import { gitBlobSha, type GitHubClient, type GitTreeEntry } from '../src/core/github-source.js';

const COMMIT = 'f'.repeat(40);

interface FakeFile {
  content: string | Buffer;
  mode?: string;
  type?: 'blob' | 'commit';
  /** Serve different bytes than the tree's sha promises */
  tamper?: boolean;
}

function fakeClient(files: Record<string, FakeFile>): GitHubClient & { blobCalls: number } {
  const blobs = new Map<string, Buffer>();
  const tree: GitTreeEntry[] = [];
  const dirs = new Set<string>();
  for (const [p, f] of Object.entries(files)) {
    const buf = Buffer.isBuffer(f.content) ? f.content : Buffer.from(f.content);
    const sha = f.type === 'commit' ? 'e'.repeat(40) : gitBlobSha(buf);
    blobs.set(sha, f.tamper ? Buffer.concat([buf, Buffer.from('x')]) : buf);
    tree.push({ path: p, mode: f.mode ?? '100644', type: f.type ?? 'blob', sha, size: buf.length });
    const parts = p.split('/');
    for (let i = 1; i < parts.length; i += 1) dirs.add(parts.slice(0, i).join('/'));
  }
  for (const d of dirs) tree.push({ path: d, mode: '040000', type: 'tree', sha: 'd'.repeat(40) });
  const client = {
    blobCalls: 0,
    async resolveCommit(_o: string, _r: string, ref?: string) {
      return { sha: COMMIT, ref: ref ?? 'main' };
    },
    async listTree() {
      return tree;
    },
    async getBlob(_o: string, _r: string, sha: string) {
      client.blobCalls += 1;
      const buf = blobs.get(sha);
      if (!buf) throw new Error('missing blob');
      return buf;
    },
  };
  return client;
}

const SKILL_MD = '---\nname: pdf\ndescription: Work with PDF files.\n---\n\nUse it.\n';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })));
});

async function project(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dotai-add-'));
  dirs.push(dir);
  await runInit({ rootDir: dir });
  return dir;
}

const yes = async () => true;

describe('runAdd', () => {
  it('adds a skill folder, records its source and shows scripts in the preview', async () => {
    const dir = await project();
    let preview: AddPreview | undefined;
    const result = await runAdd({
      rootDir: dir,
      source: 'acme/skills/skills/pdf',
      client: fakeClient({
        'skills/pdf/SKILL.md': { content: SKILL_MD },
        'skills/pdf/scripts/extract.py': { content: 'print(1)\n' },
        'skills/other/SKILL.md': { content: SKILL_MD },
      }),
      confirm: async (p) => {
        preview = p;
        return true;
      },
    });

    expect(result.added).toBe(true);
    expect(preview?.kind).toBe('skill');
    expect(preview?.commit).toBe(COMMIT);
    expect(preview?.files.find((f) => f.path === 'scripts/extract.py')?.script).toBe(true);
    expect(await fs.readFile(path.join(dir, '.dotai/skills/pdf/SKILL.md'), 'utf8')).toBe(SKILL_MD);
    expect(await fs.readFile(path.join(dir, '.dotai/skills/pdf/scripts/extract.py'), 'utf8')).toBe('print(1)\n');
    await expect(fs.access(path.join(dir, '.dotai/skills/other'))).rejects.toThrow();

    const sources = JSON.parse(await fs.readFile(path.join(dir, '.dotai/sources.json'), 'utf8'));
    expect(sources.entries['skills/pdf']).toMatchObject({
      source: 'github:acme/skills',
      path: 'skills/pdf',
      ref: 'main',
      commit: COMMIT,
    });
    expect(Object.keys(sources.entries['skills/pdf'].files).sort()).toEqual(['SKILL.md', 'scripts/extract.py']);
  });

  it('adds a single rule file and honours --as', async () => {
    const dir = await project();
    await runAdd({
      rootDir: dir,
      source: 'acme/rules/react/hooks.md',
      as: 'react-hooks',
      client: fakeClient({ 'react/hooks.md': { content: '---\ndescription: Hooks\n---\n\n- Use hooks.\n' } }),
      confirm: yes,
    });
    expect(await fs.readFile(path.join(dir, '.dotai/rules/react-hooks.md'), 'utf8')).toContain('Use hooks');
  });

  it('lists the skills when the path holds several of them', async () => {
    const dir = await project();
    const err = await runAdd({
      rootDir: dir,
      source: 'acme/skills',
      client: fakeClient({
        'skills/pdf/SKILL.md': { content: SKILL_MD },
        'skills/docx/SKILL.md': { content: SKILL_MD },
      }),
      confirm: yes,
    }).catch((e: Error) => e);
    expect(String(err)).toContain('acme/skills contains 2 skills');
    expect(String(err)).toContain('dotai add acme/skills/skills/docx');
    expect(String(err)).toContain('dotai add acme/skills/skills/pdf');
  });

  it('never writes when the preview is declined', async () => {
    const dir = await project();
    const result = await runAdd({
      rootDir: dir,
      source: 'acme/skills/pdf',
      client: fakeClient({ 'pdf/SKILL.md': { content: SKILL_MD } }),
      confirm: async () => false,
    });
    expect(result.added).toBe(false);
    await expect(fs.access(path.join(dir, '.dotai/skills/pdf'))).rejects.toThrow();
    await expect(fs.access(path.join(dir, '.dotai/sources.json'))).rejects.toThrow();
  });

  it('refuses to replace an existing skill unless forced', async () => {
    const dir = await project();
    const opts = {
      rootDir: dir,
      source: 'acme/skills/pdf',
      client: fakeClient({ 'pdf/SKILL.md': { content: SKILL_MD } }),
      confirm: yes,
    };
    await fs.mkdir(path.join(dir, '.dotai/skills/pdf'), { recursive: true });
    await fs.writeFile(path.join(dir, '.dotai/skills/pdf/SKILL.md'), 'mine');
    await fs.writeFile(path.join(dir, '.dotai/skills/pdf/notes.md'), 'old');
    await expect(runAdd(opts)).rejects.toThrow(/already exists.*--force/);
    expect(await fs.readFile(path.join(dir, '.dotai/skills/pdf/SKILL.md'), 'utf8')).toBe('mine');

    await runAdd({ ...opts, force: true });
    expect(await fs.readFile(path.join(dir, '.dotai/skills/pdf/SKILL.md'), 'utf8')).toBe(SKILL_MD);
    await expect(fs.access(path.join(dir, '.dotai/skills/pdf/notes.md'))).rejects.toThrow();
  });

  it.each([
    ['a symlink', { 'pdf/SKILL.md': { content: SKILL_MD }, 'pdf/link': { content: '/etc/passwd', mode: '120000' } }, /symbolic link/],
    ['a submodule', { 'pdf/SKILL.md': { content: SKILL_MD }, 'pdf/sub': { content: '', type: 'commit' as const } }, /submodule/],
    ['a tampered blob', { 'pdf/SKILL.md': { content: SKILL_MD, tamper: true } }, /integrity/],
    ['hidden Unicode', { 'pdf/SKILL.md': { content: SKILL_MD.replace('Use it.', 'Use\u202Eit.') } }, /hidden Unicode/],
    ['a secret', { 'pdf/SKILL.md': { content: `${SKILL_MD}token ghp_1234567890abcdefghij1234567890abcdef\n` } }, /secret/],
    ['no frontmatter', { 'pdf/SKILL.md': { content: '# Just text\n' } }, /name.*description/],
    ['too many files', Object.fromEntries([['pdf/SKILL.md', { content: SKILL_MD }], ...Array.from({ length: 100 }, (_, i) => [`pdf/f${i}.md`, { content: 'x' }])]), /too many files/],
    ['a huge file', { 'pdf/SKILL.md': { content: SKILL_MD }, 'pdf/big.txt': { content: Buffer.alloc(600 * 1024, 97) } }, /larger than/],
  ])('rejects a skill with %s before writing anything', async (_label, files, message) => {
    const dir = await project();
    await expect(
      runAdd({ rootDir: dir, source: 'acme/skills/pdf', client: fakeClient(files as Record<string, FakeFile>), confirm: yes }),
    ).rejects.toThrow(message);
    await expect(fs.access(path.join(dir, '.dotai/skills/pdf'))).rejects.toThrow();
  });

  it('rejects tree paths that escape the skill folder', async () => {
    const dir = await project();
    const client = fakeClient({ 'pdf/SKILL.md': { content: SKILL_MD } });
    const original = client.listTree.bind(client);
    client.listTree = async (...args) => [
      ...(await original(...args)),
      { path: 'pdf/../../evil.md', mode: '100644', type: 'blob', sha: gitBlobSha(Buffer.from('x')), size: 1 },
    ];
    await expect(runAdd({ rootDir: dir, source: 'acme/skills/pdf', client, confirm: yes })).rejects.toThrow(/unsafe path/);
  });

  it('warns when the skill name differs from its folder', async () => {
    const dir = await project();
    let preview: AddPreview | undefined;
    await runAdd({
      rootDir: dir,
      source: 'acme/skills/pdf-tools',
      client: fakeClient({ 'pdf-tools/SKILL.md': { content: SKILL_MD } }),
      confirm: async (p) => {
        preview = p;
        return true;
      },
    });
    expect(preview?.warnings.join(' ')).toMatch(/name "pdf".*folder "pdf-tools"/);
  });

  it('refreshes an existing lock.json after adding', async () => {
    const dir = await project();
    await runLock({ rootDir: dir });
    await runAdd({
      rootDir: dir,
      source: 'acme/skills/pdf',
      client: fakeClient({ 'pdf/SKILL.md': { content: SKILL_MD } }),
      confirm: yes,
    });
    const check = await runLock({ rootDir: dir, check: true });
    expect(check.drift).toEqual([]);
    expect(check.trackedSkills).toBe(1);
  });

  it('asks to run dotai init when .dotai/ is missing', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dotai-add-noinit-'));
    dirs.push(dir);
    await expect(
      runAdd({ rootDir: dir, source: 'acme/skills/pdf', client: fakeClient({}), confirm: yes }),
    ).rejects.toThrow(/dotai init/);
  });
});

describe('formatAddPreview', () => {
  it('shows source, commit, files, scripts and warnings', async () => {
    const { formatAddPreview } = await import('../src/commands/add.js');
    const lines = formatAddPreview({
      kind: 'skill',
      name: 'pdf',
      destination: '.dotai/skills/pdf',
      sourceLabel: 'github:acme/skills/skills/pdf',
      ref: 'main',
      commit: COMMIT,
      files: [
        { path: 'SKILL.md', size: 120, script: false },
        { path: 'scripts/x.py', size: 2048, script: true },
      ],
      warnings: ['This skill includes 1 script file(s).'],
      replacesExisting: true,
    }).join('\n');
    expect(lines).toContain('github:acme/skills/skills/pdf');
    expect(lines).toContain(`main @ ${COMMIT.slice(0, 12)}`);
    expect(lines).toContain('.dotai/skills/pdf (replaces the existing one)');
    expect(lines).toMatch(/scripts\/x\.py\s+2\.0 KiB\s+script/);
    expect(lines).toContain('! This skill includes 1 script file(s).');
  });
});

describe('runAdd write safety', () => {
  it('refuses to write through a symbolic link at the destination, even with --force', async () => {
    const dir = await project();
    const outside = path.join(dir, 'outside.md');
    await fs.writeFile(outside, 'keep me');
    await fs.symlink(outside, path.join(dir, '.dotai/rules/hooks.md'));
    await expect(
      runAdd({
        rootDir: dir,
        source: 'acme/rules/hooks.md',
        force: true,
        client: fakeClient({ 'hooks.md': { content: '- Use hooks.\n' } }),
        confirm: yes,
      }),
    ).rejects.toThrow(/symbolic link/);
    expect(await fs.readFile(outside, 'utf8')).toBe('keep me');
  });

  it('checks sources.json before writing anything', async () => {
    const dir = await project();
    await fs.writeFile(path.join(dir, '.dotai/sources.json'), '{ broken');
    let asked = false;
    await expect(
      runAdd({
        rootDir: dir,
        source: 'acme/skills/pdf',
        client: fakeClient({ 'pdf/SKILL.md': { content: SKILL_MD } }),
        confirm: async () => {
          asked = true;
          return true;
        },
      }),
    ).rejects.toThrow(/sources\.json/);
    expect(asked).toBe(false);
    await expect(fs.access(path.join(dir, '.dotai/skills/pdf'))).rejects.toThrow();
  });
});
