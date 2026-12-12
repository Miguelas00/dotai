import type {
  GeneratedFile,
  SourceBundle,
  TargetAdapter,
  TargetName,
} from '../types.js';
import { antigravityAdapter } from './antigravity.js';
import { claudeAdapter } from './claude.js';
import { codexAdapter } from './codex.js';
import { copilotAdapter } from './copilot.js';
import { cursorAdapter } from './cursor.js';

export const ADAPTERS: Record<TargetName, TargetAdapter> = {
  cursor: cursorAdapter,
  claude: claudeAdapter,
  copilot: copilotAdapter,
  codex: codexAdapter,
  antigravity: antigravityAdapter,
};

export function generateFilesForTargets(
  bundle: SourceBundle,
  targets?: TargetName[],
): GeneratedFile[] {
  const selected = targets && targets.length > 0 ? targets : bundle.config.targets;
  const results: GeneratedFile[] = [];

  for (const targetName of selected) {
    const adapter = ADAPTERS[targetName];
    results.push(...adapter.generate(bundle));
  }

  return results;
}
