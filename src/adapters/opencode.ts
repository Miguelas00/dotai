import type {
  GeneratedFile,
  SourceBundle,
  SyncScope,
  TargetAdapter,
} from '../types.js';
import {
  generateSkillFiles,
  getActiveServers,
  renderCombinedMarkdown,
  renderOpenCodeMcpJson,
} from './shared.js';

export const opencodeAdapter: TargetAdapter = {
  name: 'opencode',
  label: 'OpenCode',
  generate(bundle: SourceBundle, scope: SyncScope = 'project'): GeneratedFile[] {
    const files: GeneratedFile[] = [];
    const base = scope === 'global' ? '.config/opencode/' : '';

    if (bundle.rules.length > 0) {
      files.push({
        relativePath: `${base}AGENTS.md`,
        // Same title as the codex adapter, so both can share AGENTS.md.
        content: renderCombinedMarkdown('Agent Instructions', bundle.rules),
        target: 'opencode',
        kind: 'rule',
      });
    }

    files.push(
      ...generateSkillFiles(
        bundle.skills,
        bundle.config.skillsDir,
        'opencode',
        scope === 'global' ? '.config/opencode/skills' : '.opencode/skills',
      ),
    );

    if (getActiveServers(bundle.mcp).length > 0) {
      files.push({
        relativePath: `${base}opencode.json`,
        content: renderOpenCodeMcpJson(bundle.mcp),
        target: 'opencode',
        kind: 'mcp',
        mergeJsonKey: 'mcp',
        // Never create opencode.json beside a user's opencode.jsonc.
        conflictsWith: [`${base}opencode.jsonc`],
      });
    }

    return files;
  },
};
