import fs, { watch } from 'node:fs';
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
  if (!fs.existsSync(dotaiDir)) {
    throw new Error(
      `No "${DOTAI_DIR_NAME}/" directory found in ${rootDir}. Run "dotai init" or "dotai import" first.`,
    );
  }
  const debounceMs = options.debounceMs ?? 150;

  let timer: ReturnType<typeof setTimeout> | null = null;
  let running = false;
  let queued = false;
  let closed = false;
  let watcher: fs.FSWatcher | null = null;
  let waitTimer: ReturnType<typeof setTimeout> | null = null;

  const triggerSync = async (): Promise<void> => {
    if (closed) return;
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
        onConflict: 'skip',
      });
      options.onSync?.(result);
    } catch (err) {
      options.onError?.(err);
      if (!fs.existsSync(dotaiDir)) waitForFolder();
    } finally {
      running = false;
      if (queued) {
        queued = false;
        void triggerSync();
      }
    }
  };

  // Switching git branches can remove .dotai/ for a while, and the watcher dies
  // with the folder: wait for it to come back instead of ending silently.
  const waitForFolder = (): void => {
    watcher?.close();
    watcher = null;
    if (closed || waitTimer) return;
    waitTimer = setTimeout(() => {
      waitTimer = null;
      if (closed) return;
      try {
        if (!fs.existsSync(dotaiDir)) return waitForFolder();
        watcher = openWatcher();
      } catch {
        return waitForFolder();
      }
      void triggerSync();
    }, 500);
  };

  const openWatcher = (): fs.FSWatcher => {
    const opened = watch(dotaiDir, { recursive: true }, onChange);
    // e.g. the folder becomes unreadable: report it instead of crashing.
    opened.on('error', (err) => options.onError?.(err));
    return opened;
  };

  const onChange = (_event: string, filename: string | Buffer | null): void => {
    if (typeof filename === 'string') {
      const normalized = filename.replace(/\\/g, '/').replace(/^\.\//, '');
      const base = path.posix.basename(normalized);
      if (base === '.sync-state.json' || base.startsWith('.sync-state.json.')) {
        return;
      }
    }
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      void triggerSync();
    }, debounceMs);
  };
  watcher = openWatcher();

  // Initial sync on start
  void triggerSync();

  return {
    close() {
      closed = true;
      queued = false;
      if (timer) clearTimeout(timer);
      if (waitTimer) clearTimeout(waitTimer);
      watcher?.close();
    },
  };
}
