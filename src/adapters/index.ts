import {
  appliesToTarget,
  GLOBAL_SUPPORTED_TARGETS,
  SUPPORTED_TARGETS,
  type GeneratedFile,
  type SourceBundle,
  type SyncScope,
  type TargetAdapter,
  type TargetName,
} from '../types.js';
import { antigravityAdapter } from './antigravity.js';
import { claudeAdapter } from './claude.js';
import { clineAdapter } from './cline.js';
import { codexAdapter } from './codex.js';
import { copilotAdapter } from './copilot.js';
import { cursorAdapter } from './cursor.js';
import { geminiAdapter } from './gemini.js';
import { opencodeAdapter } from './opencode.js';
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
  opencode: opencodeAdapter,
};

export const MULTI_RULE_DIRS: Partial<Record<TargetName, string>> = {
  cursor: '.cursor/rules',
  antigravity: '.agents/rules',
  windsurf: '.windsurf/rules',
  cline: '.clinerules',
};

export const SKILL_TARGET_DIRS: Partial<Record<TargetName, string>> = {
  cursor: '.cursor/skills',
  claude: '.claude/skills',
  gemini: '.gemini/skills',
  codex: '.codex/skills',
  antigravity: '.agents/skills',
  copilot: '.github/skills',
  opencode: '.opencode/skills',
};

/**
 * Project directories a target used in earlier dotai versions. `sync --clean`
 * removes dotai-generated files (banner only) from them; other files are kept.
 */
export const LEGACY_PROJECT_DIRS: Partial<
  Record<TargetName, { rules?: string; skills?: string }>
> = {
  antigravity: { rules: '.agent/rules', skills: '.agent/skills' },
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
  opencode: '.config/opencode/skills',
};

export function generateFilesForTargets(
  bundle: SourceBundle,
  targets?: TargetName[],
  scope: SyncScope = 'project',
): GeneratedFile[] {
  const selected = targets && targets.length > 0 ? targets : bundle.config.targets;
  const allowed = new Set<TargetName>(
    scope === 'global' ? GLOBAL_SUPPORTED_TARGETS : SUPPORTED_TARGETS,
  );
  const everyTarget = Array.from(new Set([...bundle.config.targets, ...selected])).filter(
    (t) => allowed.has(t),
  );
  if (everyTarget.some((t) => !selected.includes(t))) {
    // Validate shared paths against every enabled target, so that syncing one
    // target at a time can't overwrite a file another target expects differently.
    collectGeneratedFiles(bundle, everyTarget, scope);
  }
  return collectGeneratedFiles(bundle, selected, scope);
}

function collectGeneratedFiles(
  bundle: SourceBundle,
  selected: TargetName[],
  scope: SyncScope,
): GeneratedFile[] {
  const results: GeneratedFile[] = [];
  const seenPaths = new Map<string, GeneratedFile>();

  for (const targetName of selected) {
    const adapter = ADAPTERS[targetName];
    const targetBundle: SourceBundle = {
      ...bundle,
      rules: bundle.rules.filter((rule) => appliesToTarget(rule, targetName)),
      skills: bundle.skills.filter((skill) => appliesToTarget(skill, targetName)),
    };
    for (const file of adapter.generate(targetBundle, scope)) {
      const existing = seenPaths.get(file.relativePath);
      if (existing) {
        if (existing.target !== targetName && !sameGeneratedContent(existing, file)) {
          throw new Error(
            `Targets "${existing.target}" and "${targetName}" both write ${file.relativePath} but with different content because of targets/exclude filters. Give the affected rules or skills the same filter for both targets.`,
          );
        }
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

function sameGeneratedContent(a: GeneratedFile, b: GeneratedFile): boolean {
  if (a.binaryContent || b.binaryContent) {
    return Boolean(a.binaryContent && b.binaryContent && a.binaryContent.equals(b.binaryContent));
  }
  return a.content === b.content;
}
