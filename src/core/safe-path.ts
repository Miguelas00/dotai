import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { SyncScope } from '../types.js';

/**
 * Throws if `target` is outside `rootDir`, or if any existing path segment
 * between them (including `target` itself) is a symbolic link.
 *
 * `rootDir` and its parents are never inspected: a project that lives inside a
 * symlinked folder (macOS /tmp, mounted volumes) keeps working. Only links that
 * sit inside the project, where a cloned repository could plant them, are refused.
 */
export async function assertNoSymlinkInPath(rootDir: string, target: string): Promise<void> {
  const root = path.resolve(rootDir);
  const rel = path.relative(root, path.resolve(target));
  if (rel === '') return;
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new Error(`Refusing to write outside ${root}: ${target}`);
  }
  let current = root;
  for (const segment of rel.split(path.sep)) {
    current = path.join(current, segment);
    let stat;
    try {
      stat = await fs.lstat(current);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      // Only "does not exist" ends the walk; anything else (EACCES...) must not pass silently.
      if (code === 'ENOENT' || code === 'ENOTDIR') return;
      throw err;
    }
    if (stat.isSymbolicLink()) {
      const shown = path.relative(root, current).split(path.sep).join('/');
      throw new Error(
        `Refusing to write through "${shown}": it is a symbolic link. dotai never follows links inside the project; remove it or replace it with a real folder or file.`,
      );
    }
  }
}

/**
 * Guard for every write dotai makes in a project. Global mode writes to the
 * user's own home, where dotfile managers legitimately symlink these paths.
 */
export async function guardWrite(rootDir: string, target: string, scope: SyncScope = 'project'): Promise<void> {
  if (scope === 'global') return;
  await assertNoSymlinkInPath(rootDir, target);
}

/**
 * Nearest folder at or above `realRoot` that holds a `.git`, or `realRoot` itself.
 * A repository at the home folder or above (dotfiles) does not count: it would
 * make `~/.ssh` part of every project.
 */
async function repositoryRoot(realRoot: string): Promise<string> {
  const home = await fs.realpath(os.homedir()).catch(() => os.homedir());
  let current = realRoot;
  for (;;) {
    const homeFromHere = path.relative(current, home);
    if (!homeFromHere.startsWith('..') && !path.isAbsolute(homeFromHere)) return realRoot;
    try {
      await fs.lstat(path.join(current, '.git'));
      return current;
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return realRoot;
      current = parent;
    }
  }
}

/** `.git` and `.env*`: never read through a link, at any depth. */
export function isPrivateName(name: string): boolean {
  return /^\.(?:git|env(?:\..*)?)$/i.test(name);
}

/** True when a symbolic link takes part in `target`, between the project root and it. */
export async function isReadThroughLink(rootDir: string, target: string): Promise<boolean> {
  try {
    const [realRoot, realTarget] = await Promise.all([fs.realpath(rootDir), fs.realpath(target)]);
    return realTarget !== path.join(realRoot, path.relative(path.resolve(rootDir), path.resolve(target)));
  } catch {
    return false; // missing or dangling: there is nothing to read
  }
}

function isInside(folder: string, target: string): boolean {
  const rel = path.relative(folder, target);
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

/**
 * True when `target` exists but links lead it outside the project's repository, or
 * to a private part of it: `.git/`, a `.env` file, or a folder that contains the
 * project. Reading it would copy private files into the generated ones. Other
 * links inside the repository (monorepos) are fine.
 */
export async function leavesRepository(
  rootDir: string,
  target: string,
  scope: SyncScope = 'project',
): Promise<boolean> {
  if (scope === 'global') return false;
  if (!(await isReadThroughLink(rootDir, target))) return false;
  const realTarget = await fs.realpath(target);
  const realRoot = await fs.realpath(rootDir);
  const boundary = await repositoryRoot(realRoot);
  if (!isInside(boundary, realTarget) || isInside(realTarget, realRoot)) return true;
  return path.relative(boundary, realTarget).split(path.sep).some(isPrivateName);
}
