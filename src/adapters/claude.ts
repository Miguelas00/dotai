import type { GeneratedFile, SourceBundle, TargetAdapter } from '../types.js';
import {
  getActiveServers,
  renderCombinedMarkdown,
  renderStandardMcpJson,
} from './shared.js';

export const claudeAdapter: TargetAdapter = {
  name: 'claude',
  label: 'Claude Code',
  generate(bundle: SourceBundle): GeneratedFile[] {
    const files: GeneratedFile[] = [];

    if (bundle.rules.length > 0) {
      files.push({
        relativePath: 'CLAUDE.md',
        content: renderCombinedMarkdown('Project Instructions', bundle.rules),
        target: 'claude',
        kind: 'rule',
      });
    }

    if (getActiveServers(bundle.mcp).length > 0) {
      files.push({
        relativePath: '.mcp.json',
        content: renderStandardMcpJson(bundle.mcp),
        target: 'claude',
        kind: 'mcp',
      });
    }

    return files;
  },
};
