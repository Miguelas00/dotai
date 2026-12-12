import type { GeneratedFile, SourceBundle, TargetAdapter } from '../types.js';
import {
  generateSkillFiles,
  getActiveServers,
  renderCodexMcpToml,
  renderCombinedMarkdown,
} from './shared.js';

export const codexAdapter: TargetAdapter = {
  name: 'codex',
  label: 'OpenAI Codex',
  generate(bundle: SourceBundle): GeneratedFile[] {
    const files: GeneratedFile[] = [];

    if (bundle.rules.length > 0) {
      files.push({
        relativePath: 'AGENTS.md',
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
