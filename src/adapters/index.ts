import type {
  GeneratedFile,
  SourceBundle,
  SyncScope,
  TargetAdapter,
  TargetName,
} from '../types.js';
import { antigravityAdapter } from './antigravity.js';
import { claudeAdapter } from './claude.js';
import { clineAdapter } from './cline.js';
import { codexAdapter } from './codex.js';
import { copilotAdapter } from './copilot.js';
import { cursorAdapter } from './cursor.js';
import { geminiAdapter } from './gemini.js';
import { windsurfAdapter } from './windsurf.js';
import { zedAdapter } from './zed.js';

export const ADAPTERS: Record<TargetName, TargetAdapter> = {
  cursor: cursorAdapter,
  claude: claudeAdapter,
  gemini: geminiAdapter,
  copilot: copilotAdapter,
  codex: codexAdapter,
  antigravity: antigravityAdapter,
  windsurf: windsurfAdapter,
  cline: clineAdapter,
  zed: zedAdapter,
};

export const MULTI_RULE_DIRS: Partial<Record<TargetName, string>> = {
  cursor: '.cursor/rules',
  antigravity: '.agent/rules',
  windsurf: '.windsurf/rules',
  cline: '.clinerules',
};

export const SKILL_TARGET_DIRS: Partial<Record<TargetName, string>> = {
  cursor: '.cursor/skills',
  claude: '.claude/skills',
  gemini: '.gemini/skills',
  codex: '.codex/skills',
  antigravity: '.agent/skills',
};

export const GLOBAL_MULTI_RULE_DIRS: Partial<Record<TargetName, string>> = {
  cursor: '.cursor/rules',
};

export const GLOBAL_SKILL_TARGET_DIRS: Partial<Record<TargetName, string>> = {
  cursor: '.cursor/skills',
  claude: '.claude/skills',
  gemini: '.gemini/skills',
  codex: '.codex/skills',
  antigravity: '.gemini/config/skills',
};

export function generateFilesForTargets(
  bundle: SourceBundle,
  targets?: TargetName[],
  scope: SyncScope = 'project',
): GeneratedFile[] {
  const selected = targets && targets.length > 0 ? targets : bundle.config.targets;
  const results: GeneratedFile[] = [];
  const seenPaths = new Map<string, GeneratedFile>();

  for (const targetName of selected) {
    const adapter = ADAPTERS[targetName];
    for (const file of adapter.generate(bundle, scope)) {
      const existing = seenPaths.get(file.relativePath);
      if (existing) {
        if (existing.target !== targetName) {
          existing.sharedTargets ??= [];
          if (!existing.sharedTargets.includes(targetName)) {
            existing.sharedTargets.push(targetName);
          }
        }
        continue;
      }
      seenPaths.set(file.relativePath, file);
      results.push(file);
    }
  }

  return results;
}
