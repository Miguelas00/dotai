import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import {
  gitBlobSha,
  parseAddSource,
  type GitHubClient,
  type GitTreeEntry,
} from '../core/github-source.js';
import {
  DOTAI_DIR_NAME,
  isBinaryBuffer,
  isKnownBinaryPath,
  isTextLikePath,
  loadSourceBundle,
  slugifyFilename,
} from '../core/loader.js';
import { readLockfile, verifyLockfile } from '../core/lockfile.js';
import { assertNoSymlinkInPath } from '../core/safe-path.js';
import type { SyncScope } from '../types.js';
import { printable } from '../core/printable.js';
import { redactKnownSecrets } from '../core/secrets.js';
import { scanHiddenUnicode } from '../core/unicode.js';
import { parseSkillFrontmatter } from './audit.js';
import { runLock } from './lock.js';

export const ADD_LIMITS = {
  maxFiles: 100,
  maxFileBytes: 512 * 1024,
  maxTotalBytes: 2 * 1024 * 1024,
} as const;

export const SOURCES_FILE_NAME = 'sources.json';

const SCRIPT_EXTENSIONS = new Set([
  '.sh', '.bash', '.zsh', '.fish', '.py', '.js', '.mjs', '.cjs', '.ts', '.ps1',
  '.psm1', '.rb', '.pl', '.php', '.bat', '.cmd', '.exe', '.lua',
]);

const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export interface AddPreviewFile {
  /** Path relative to the destination skill folder (or the rule file name) */
  path: string;
  size: number;
  script: boolean;
}

export interface AddPreview {
  kind: 'rule' | 'skill';
  name: string;
  /** Destination relative to the project root, POSIX style */
  destination: string;
  sourceLabel: string;
  ref: string;
  commit: string;
  files: AddPreviewFile[];
  warnings: string[];
  replacesExisting: boolean;
}

export interface AddOptions {
  rootDir: string;
  source: string;
  ref?: string;
  as?: string;
  force?: boolean;
  /** 'global' allows symlinked folders inside ~ (dotfile managers); default 'project' */
  scope?: SyncScope;
  client: GitHubClient;
  confirm: (preview: AddPreview) => Promise<boolean>;
}

export interface AddResult {
  added: boolean;
  preview: AddPreview;
  written: string[];
  lockUpdated: boolean;
}

const SourceEntrySchema = z.object({
  source: z.string(),
  path: z.string(),
  ref: z.string(),
  commit: z.string(),
  files: z.record(z.string(), z.string()),
});

const SourcesFileSchema = z.object({
  version: z.literal(1),
  entries: z.record(z.string(), SourceEntrySchema),
});

type SourcesFile = z.infer<typeof SourcesFileSchema>;

function sha256(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

function isSafeRelative(rel: string): boolean {
  // ":" would write to an alternate data stream on Windows; control and hidden
  // characters could disguise a file in the preview.
  if (!rel || rel.startsWith('/') || /[\\:\u0000-\u001f\u007f-\u009f]/.test(rel)) return false;
  if (scanHiddenUnicode(rel).length > 0) return false;
  return rel.split('/').every((seg) => seg !== '' && seg !== '.' && seg !== '..');
}

function validateName(name: string, label: string): string {
  if (!NAME_RE.test(name)) {
    throw new Error(
      `Invalid ${label} "${name}". Use lowercase letters, digits, "-" or "_" (max 64 characters).`,
    );
  }
  return name;
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

async function readSources(file: string): Promise<SourcesFile> {
  let raw: string;
  try {
    raw = await fs.readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { version: 1, entries: {} };
    throw new Error(`Cannot read ${DOTAI_DIR_NAME}/${SOURCES_FILE_NAME}: ${(err as Error).message}`);
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    json = undefined;
  }
  const parsed = SourcesFileSchema.safeParse(json);
  if (!parsed.success) {
    throw new Error(`${DOTAI_DIR_NAME}/${SOURCES_FILE_NAME} is not valid. Fix or remove it before running "dotai add".`);
  }
  return parsed.data;
}

interface DownloadedFile {
  rel: string;
  content: Buffer;
  binary: boolean;
  script: boolean;
}

function checkContent(file: DownloadedFile, label: string): void {
  if (file.binary) {
    if (file.script || isTextLikePath(file.rel)) {
      throw new Error(`${label}: should be text but is not valid UTF-8 text (NUL or invalid bytes). Not added.`);
    }
    if (isKnownBinaryPath(file.rel)) return;
    // Unknown format: it may be a legitimate asset, but one bad byte must not
    // let hidden instructions or keys through, so scan a decoded copy.
  }
  const text = file.content.toString('utf8');
  if (scanHiddenUnicode(text).length > 0) {
    throw new Error(`${label}: contains hidden Unicode characters (possible prompt injection). Not added.`);
  }
  if (redactKnownSecrets(text) !== text) {
    throw new Error(`${label}: contains what looks like a secret or API key. Not added.`);
  }
}

/** Fetches a rule or skill from GitHub, checks it, shows a preview and writes it to .dotai/. */
export async function runAdd(options: AddOptions): Promise<AddResult> {
  const rootDir = path.resolve(options.rootDir);
  const dotaiDir = path.join(rootDir, DOTAI_DIR_NAME);
  if (!(await pathExists(dotaiDir))) {
    throw new Error(`No ${DOTAI_DIR_NAME}/ folder here. Run "dotai init" first.`);
  }
  const bundle = await loadSourceBundle(rootDir, options.scope);
  const { config } = bundle;
  const existingLock = await readLockfile(dotaiDir);
  const lockWasClean = existingLock !== null && verifyLockfile(bundle, existingLock).length === 0;

  const source = parseAddSource(options.source, options.ref);
  const sourceLabel = `github:${source.owner}/${source.repo}`;
  const { sha: commit, ref } = await options.client.resolveCommit(source.owner, source.repo, source.ref);
  const tree = await options.client.listTree(source.owner, source.repo, commit);

  const prefix = source.path;
  const exact = prefix ? tree.find((e) => e.path === prefix) : undefined;
  if (prefix && !exact) {
    throw new Error(`"${prefix}" was not found in ${source.owner}/${source.repo} at ${ref}.`);
  }

  let kind: 'rule' | 'skill';
  let entries: Array<{ entry: GitTreeEntry; rel: string }>;
  let name: string;

  if (exact && exact.type === 'blob') {
    if (!/\.(md|mdc)$/i.test(prefix)) {
      throw new Error(`"${prefix}" is not a Markdown rule (.md or .mdc) or a skill folder.`);
    }
    if (exact.mode === '120000') throw new Error(`Refusing "${prefix}": symbolic links are not allowed.`);
    kind = 'rule';
    entries = [{ entry: exact, rel: path.posix.basename(prefix) }];
    name = validateName(options.as ?? slugifyFilename(path.posix.basename(prefix)), 'rule name');
  } else {
    const base = prefix ? `${prefix}/` : '';
    const inside = tree.filter((e) => e.path.startsWith(base));
    if (!inside.some((e) => e.path === `${base}SKILL.md` && e.type === 'blob')) {
      const nested = inside
        .filter((e) => e.type === 'blob' && e.path.endsWith('/SKILL.md'))
        .map((e) => e.path.slice(0, -'/SKILL.md'.length))
        .sort();
      if (nested.length === 0) {
        throw new Error(`No SKILL.md found in ${source.owner}/${source.repo}${prefix ? `/${prefix}` : ''}.`);
      }
      // These are commands to copy: leave out names a shell would interpret.
      const shown = nested.filter((d) => /^[\w./+@-]+$/.test(d)).slice(0, 25).map((d) => `  dotai add ${source.owner}/${source.repo}/${d}`);
      if (nested.length > shown.length) shown.push(`  ... and ${nested.length - shown.length} more`);
      throw new Error(
        `${source.owner}/${source.repo}${prefix ? `/${prefix}` : ''} contains ${nested.length} skills. Add them one at a time:\n${shown.join('\n')}`,
      );
    }
    kind = 'skill';
    entries = [];
    for (const entry of inside) {
      const rel = entry.path.slice(base.length);
      if (entry.type === 'tree') continue;
      if (!isSafeRelative(rel)) throw new Error(`Refusing unsafe path "${entry.path}" in the source tree.`);
      if (entry.type === 'commit') throw new Error(`Refusing "${entry.path}": git submodules are not supported.`);
      if (entry.mode === '120000') throw new Error(`Refusing "${entry.path}": symbolic links are not allowed.`);
      entries.push({ entry, rel });
    }
    name = validateName(
      options.as ?? slugifyFilename(prefix ? path.posix.basename(prefix) : source.repo),
      'skill name',
    );
  }

  if (entries.length > ADD_LIMITS.maxFiles) {
    throw new Error(`The source has too many files (${entries.length}, limit ${ADD_LIMITS.maxFiles}).`);
  }
  let declaredTotal = 0;
  for (const { entry } of entries) {
    const size = entry.size ?? 0;
    if (size > ADD_LIMITS.maxFileBytes) {
      throw new Error(`"${entry.path}" is larger than ${ADD_LIMITS.maxFileBytes / 1024} KiB.`);
    }
    declaredTotal += size;
  }
  if (declaredTotal > ADD_LIMITS.maxTotalBytes) {
    throw new Error(`The source is larger than ${ADD_LIMITS.maxTotalBytes / 1024 / 1024} MiB in total.`);
  }

  const destRel =
    kind === 'rule'
      ? `${DOTAI_DIR_NAME}/${config.rulesDir}/${name}${path.posix.extname(prefix).toLowerCase()}`
      : `${DOTAI_DIR_NAME}/${config.skillsDir}/${name}`;
  const destAbs = path.join(rootDir, ...destRel.split('/'));
  const confinedRoot = path.join(dotaiDir, kind === 'rule' ? config.rulesDir : config.skillsDir);
  if (path.relative(confinedRoot, destAbs).startsWith('..')) {
    throw new Error(`Refusing to write outside ${DOTAI_DIR_NAME}/.`);
  }
  let destStat: Awaited<ReturnType<typeof fs.lstat>> | null = null;
  try {
    destStat = await fs.lstat(destAbs);
  } catch {
    destStat = null;
  }
  if (options.scope !== 'global') {
    await assertNoSymlinkInPath(rootDir, destAbs);
    await assertNoSymlinkInPath(rootDir, path.join(dotaiDir, SOURCES_FILE_NAME));
  }
  if (destStat?.isSymbolicLink()) {
    throw new Error(`${destRel} is a symbolic link. dotai add never writes through links; remove it first.`);
  }
  const exists = destStat !== null;
  if (exists && !options.force) {
    throw new Error(`${destRel} already exists. Re-run with --force to replace it.`);
  }

  // Download and verify every file before showing anything.
  const files: DownloadedFile[] = [];
  let total = 0;
  for (const { entry, rel } of entries) {
    const content = await options.client.getBlob(source.owner, source.repo, entry.sha);
    if (gitBlobSha(content) !== entry.sha) {
      throw new Error(`"${entry.path}" failed the integrity check (content does not match its git hash).`);
    }
    if (content.length > ADD_LIMITS.maxFileBytes) {
      throw new Error(`"${entry.path}" is larger than ${ADD_LIMITS.maxFileBytes / 1024} KiB.`);
    }
    total += content.length;
    if (total > ADD_LIMITS.maxTotalBytes) {
      throw new Error(`The source is larger than ${ADD_LIMITS.maxTotalBytes / 1024 / 1024} MiB in total.`);
    }
    const binary = isBinaryBuffer(content);
    const script =
      SCRIPT_EXTENSIONS.has(path.posix.extname(rel).toLowerCase()) ||
      entry.mode === '100755' ||
      content.subarray(0, 2).toString('latin1') === '#!';
    const file = { rel, content, binary, script };
    checkContent(file, entry.path);
    files.push(file);
  }

  const warnings: string[] = [];
  if (existingLock !== null && !lockWasClean) {
    warnings.push(
      `${DOTAI_DIR_NAME}/lock.json already has unapproved changes, so it will not be updated. Review them with "dotai audit" and run "dotai lock".`,
    );
  }
  if (kind === 'skill') {
    const skillMd = files.find((f) => f.rel === 'SKILL.md');
    const fm = parseSkillFrontmatter(skillMd?.content.toString('utf8') ?? '');
    if (!fm.valid) {
      throw new Error('SKILL.md must start with frontmatter that has a name and a description.');
    }
    if (fm.name && fm.name !== name) {
      warnings.push(
        `SKILL.md has name "${fm.name}", which differs from its folder "${name}". Cursor and other Agent Skills tools need them to match; consider --as ${fm.name}.`,
      );
    }
    const scripts = files.filter((f) => f.script).length;
    if (scripts > 0) {
      warnings.push(
        `This skill includes ${scripts} script file(s). Agents may run them when they use the skill: read them before you trust it.`,
      );
    }
  } else if (files[0]?.binary) {
    throw new Error(`"${prefix}" is not a text file.`);
  }

  // Validate the registry now, so a broken file can't fail the command after writing.
  const sourcesPath = path.join(dotaiDir, SOURCES_FILE_NAME);
  const sources = await readSources(sourcesPath);

  const preview: AddPreview = {
    kind,
    name,
    destination: destRel,
    sourceLabel: `${sourceLabel}${prefix ? `/${prefix}` : ''}`,
    ref,
    commit,
    files: files.map((f) => ({ path: f.rel, size: f.content.length, script: f.script })),
    warnings,
    replacesExisting: exists,
  };

  if (!(await options.confirm(preview))) {
    return { added: false, preview, written: [], lockUpdated: false };
  }

  // Move any previous version aside, so a failure half-way can put it back.
  const backup = exists ? `${destAbs}.dotai-add-backup-${process.pid}-${Date.now()}` : null;
  if (backup) await fs.rename(destAbs, backup);
  const written: string[] = [];
  const hashes: Record<string, string> = {};
  try {
    for (const file of files) {
      const data = file.binary
        ? file.content
        : Buffer.from(file.content.toString('utf8').replace(/\r\n/g, '\n'), 'utf8');
      const target = kind === 'rule' ? destAbs : path.join(destAbs, ...file.rel.split('/'));
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, data);
      hashes[file.rel] = sha256(data);
      written.push(kind === 'rule' ? destRel : `${destRel}/${file.rel}`);
    }

    sources.entries[destRel.slice(DOTAI_DIR_NAME.length + 1)] = {
      source: sourceLabel,
      path: prefix,
      ref,
      commit,
      files: hashes,
    };
    const sorted = Object.fromEntries(
      Object.entries(sources.entries).sort(([a], [b]) => a.localeCompare(b, 'en')),
    );
    await fs.writeFile(sourcesPath, `${JSON.stringify({ version: 1, entries: sorted }, null, 2)}\n`, 'utf8');
  } catch (err) {
    await fs.rm(destAbs, { recursive: true, force: true });
    if (backup) await fs.rename(backup, destAbs);
    throw err;
  }
  if (backup) await fs.rm(backup, { recursive: true, force: true });

  // Refresh lock.json only when it was clean: re-signing it would silently
  // approve changes nobody reviewed.
  let lockUpdated = false;
  if (lockWasClean) {
    await runLock({ rootDir, scope: options.scope ?? 'project' });
    lockUpdated = true;
  }

  return { added: true, preview, written, lockUpdated };
}

function formatSize(bytes: number): string {
  return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KiB`;
}

/** Plain-text preview shown before anything is written (no colours, so it is testable). */
export function formatAddPreview(preview: AddPreview): string[] {
  const width = Math.max(...preview.files.map((f) => f.path.length), 4);
  const lines = [
    `Source:      ${preview.sourceLabel}`,
    `Version:     ${preview.ref} @ ${preview.commit.slice(0, 12)}`,
    `Adds ${preview.kind}:  ${preview.destination}${preview.replacesExisting ? ' (replaces the existing one)' : ''}`,
    '',
    ...preview.files.map(
      (f) => `  ${f.path.padEnd(width)}  ${formatSize(f.size).padStart(9)}${f.script ? '  script' : ''}`,
    ),
  ];
  if (preview.warnings.length > 0) {
    lines.push('', ...preview.warnings.map((w) => `! ${w}`));
  }
  return lines.map(printable);
}
