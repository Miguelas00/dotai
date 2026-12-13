import type {
  GeneratedFile,
  SourceBundle,
  SyncScope,
  TargetAdapter,
} from '../types.js';
import {
  generateSkillFiles,
  getActiveServers,
  renderCodexMcpToml,
  renderCombinedMarkdown,
} from './shared.js';

export const codexAdapter: TargetAdapter = {
  name: 'codex',
  label: 'OpenAI Codex',
  generate(bundle: SourceBundle, scope: SyncScope = 'project'): GeneratedFile[] {
    const files: GeneratedFile[] = [];
    const isGlobal = scope === 'global';

    if (bundle.rules.length > 0) {
      files.push({
        relativePath: isGlobal ? '.codex/AGENTS.md' : 'AGENTS.md',
        content: renderCombinedMarkdown('Agent Instructions', bundle.rules),
        target: 'codex',
        kind: 'rule',
      });
    }

    files.push(
      ...generateSkillFiles(
        bundle.skills,
        bundle.config.skillsDir,
        'codex',
        '.codex/skills',
      ),
    );

    if (getActiveServers(bundle.mcp).length > 0) {
      files.push({
        relativePath: '.codex/config.toml',
        content: renderCodexMcpToml(bundle.mcp),
        target: 'codex',
        kind: 'mcp',
      });
    }

    return files;
  },
};
