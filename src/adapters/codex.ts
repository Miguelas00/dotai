import type { GeneratedFile, SourceBundle, TargetAdapter } from '../types.js';
import {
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
