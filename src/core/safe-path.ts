import fs from 'node:fs/promises';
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
