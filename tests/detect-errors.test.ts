import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/commands/sync.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/commands/sync.js')>();
  return { ...real, runSync: vi.fn(async () => { throw new Error('boom: adapters disagree'); }) };
});

const { runInit } = await import('../src/commands/init.js');
const { inspectDotaiState } = await import('../src/core/detect.js');

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })));
});

describe('dashboard state', () => {
  it('does not show the project as in sync when the sync check fails', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dotai-detect-'));
    dirs.push(dir);
    await runInit({ rootDir: dir });
    const state = await inspectDotaiState(dir, 'project');
    expect(state.sync.outOfSync).toBe(true);
    expect(state.audit.findings.some((f) => f.message.includes('boom: adapters disagree'))).toBe(true);
  });
});

describe('dashboard score', () => {
  it('drops below 100 when the sync check fails', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dotai-detect-'));
    dirs.push(dir);
    await runInit({ rootDir: dir });
    const state = await inspectDotaiState(dir, 'project');
    expect(state.audit.score).toBeLessThan(100);
  });
});
