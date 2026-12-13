import { watch } from 'node:fs';
import path from 'node:path';
import { DOTAI_DIR_NAME } from '../core/loader.js';
import type { SyncScope, TargetName } from '../types.js';
import { runSync, type SyncResult } from './sync.js';

export interface WatchOptions {
  rootDir: string;
  targets?: TargetName[];
  scope?: SyncScope;
  clean?: boolean;
  debounceMs?: number;
  onSync?: (result: SyncResult) => void;
  onError?: (err: unknown) => void;
}

export interface WatchHandle {
  close(): void;
}

export function startWatch(options: WatchOptions): WatchHandle {
  const rootDir = path.resolve(options.rootDir);
  const dotaiDir = path.join(rootDir, DOTAI_DIR_NAME);
  const debounceMs = options.debounceMs ?? 150;

  let timer: ReturnType<typeof setTimeout> | null = null;
  let running = false;
  let queued = false;

  const triggerSync = async (): Promise<void> => {
    if (running) {
      queued = true;
      return;
    }
    running = true;
    try {
      const result = await runSync({
        rootDir,
        targets: options.targets,
        scope: options.scope,
        clean: options.clean,
      });
      options.onSync?.(result);
    } catch (err) {
      options.onError?.(err);
    } finally {
      running = false;
      if (queued) {
        queued = false;
        void triggerSync();
      }
    }
  };

  const watcher = watch(dotaiDir, { recursive: true }, () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      void triggerSync();
    }, debounceMs);
  });

  // Initial sync on start
  void triggerSync();

  return {
    close() {
      if (timer) clearTimeout(timer);
      watcher.close();
    },
  };
}
