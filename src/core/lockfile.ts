import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { stripBom } from './frontmatter.js';
import type { SourceBundle } from '../types.js';
import { guardWrite } from './safe-path.js';
import type { SyncScope } from '../types.js';

export const LOCKFILE_NAME = 'lock.json';

export const DotaiLockfileSchema = z.object({
  lockVersion: z.literal(1),
  updatedAt: z.string(),
  mcpServers: z.record(z.string(), z.string()).default({}),
  skills: z.record(z.string(), z.string()).default({}),
});

export type DotaiLockfile = z.infer<typeof DotaiLockfileSchema>;

export interface LockDriftItem {
  kind: 'mcp' | 'skill';
  id: string;
  change: 'added' | 'modified' | 'removed';
  expectedHash?: string;
  actualHash?: string;
}

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeValue);
  }
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort((a, b) => a.localeCompare(b, 'en'))) {
      const val = record[key];
      if (val !== undefined) {
        sorted[key] = canonicalizeValue(val);
      }
    }
    return sorted;
  }
  return value;
}

export function computeCanonicalHash(value: unknown): string {
  const normalized = JSON.stringify(canonicalizeValue(value));
  const hex = crypto.createHash('sha256').update(normalized, 'utf8').digest('hex');
  return `sha256:${hex}`;
}

export function computeTextHash(content: string): string {
  const normalized = content.replace(/\r\n/g, '\n');
  const hex = crypto.createHash('sha256').update(normalized, 'utf8').digest('hex');
  return `sha256:${hex}`;
}

export function buildLockfile(bundle: SourceBundle): DotaiLockfile {
  const mcpEntries = Object.entries(bundle.mcp.servers)
    .sort(([a], [b]) => a.localeCompare(b, 'en'))
    .map(([name, cfg]) => [name, computeCanonicalHash(cfg)] as const);

  const skillEntries: Array<[string, string]> = [];
  for (const skill of bundle.skills) {
    for (const file of skill.files) {
      const hash = file.binaryContent
        ? `sha256:${crypto.createHash('sha256').update(file.binaryContent).digest('hex')}`
        : computeTextHash(file.content);
      skillEntries.push([`${skill.slug}/${file.relativePath}`, hash]);
    }
  }
  skillEntries.sort(([a], [b]) => a.localeCompare(b, 'en'));

  return {
    lockVersion: 1,
    updatedAt: new Date().toISOString(),
    mcpServers: Object.fromEntries(mcpEntries),
    skills: Object.fromEntries(skillEntries),
  };
}

export async function readLockfile(
  dotaiDir: string,
): Promise<DotaiLockfile | null> {
  const lockPath = path.join(dotaiDir, LOCKFILE_NAME);
  let raw: string;
  try {
    raw = stripBom(await fs.readFile(lockPath, 'utf8'));
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') {
      return null;
    }
    throw err;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(
      `Invalid JSON in ${path.basename(dotaiDir)}/${LOCKFILE_NAME}: ${(err as Error).message}`,
    );
  }
  try {
    return DotaiLockfileSchema.parse(parsed);
  } catch (err) {
    throw new Error(
      `Invalid schema in ${path.basename(dotaiDir)}/${LOCKFILE_NAME}: ${(err as Error).message}`,
    );
  }
}

export async function writeLockfile(
  dotaiDir: string,
  bundle: SourceBundle,
  scope: SyncScope = 'project',
): Promise<DotaiLockfile> {
  const lockfile = buildLockfile(bundle);
  const lockPath = path.join(dotaiDir, LOCKFILE_NAME);
  await guardWrite(bundle.rootDir, lockPath, scope);
  await fs.writeFile(lockPath, `${JSON.stringify(lockfile, null, 2)}\n`, 'utf8');
  return lockfile;
}

function diffHashMaps(
  kind: 'mcp' | 'skill',
  expected: Record<string, string>,
  actual: Record<string, string>,
): LockDriftItem[] {
  const allKeys = Array.from(
    new Set([...Object.keys(expected), ...Object.keys(actual)]),
  ).sort((a, b) => a.localeCompare(b, 'en'));

  const drift: LockDriftItem[] = [];
  for (const id of allKeys) {
    const expHash = Object.prototype.hasOwnProperty.call(expected, id)
      ? expected[id]
      : undefined;
    const actHash = Object.prototype.hasOwnProperty.call(actual, id)
      ? actual[id]
      : undefined;
    if (expHash === undefined && actHash !== undefined) {
      drift.push({ kind, id, change: 'added', actualHash: actHash });
    } else if (expHash !== undefined && actHash === undefined) {
      drift.push({ kind, id, change: 'removed', expectedHash: expHash });
    } else if (expHash !== actHash) {
      drift.push({
        kind,
        id,
        change: 'modified',
        expectedHash: expHash,
        actualHash: actHash,
      });
    }
  }
  return drift;
}

/** MCP servers that were added or changed since lock.json was approved. */
export function unapprovedMcpServers(drift: LockDriftItem[]): string[] {
  return drift.filter((d) => d.kind === 'mcp' && d.change !== 'removed').map((d) => d.id);
}

export function verifyLockfile(
  bundle: SourceBundle,
  lockfile: DotaiLockfile,
): LockDriftItem[] {
  const current = buildLockfile(bundle);
  return [
    ...diffHashMaps('mcp', lockfile.mcpServers, current.mcpServers),
    ...diffHashMaps('skill', lockfile.skills, current.skills),
  ];
}
