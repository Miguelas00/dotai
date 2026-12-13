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
  renderStandardMcpJson,
} from './shared.js';

export const claudeAdapter: TargetAdapter = {
  name: 'claude',
  label: 'Claude Code',
  generate(bundle: SourceBundle, scope: SyncScope = 'project'): GeneratedFile[] {
    const files: GeneratedFile[] = [];
    const isGlobal = scope === 'global';

    if (bundle.rules.length > 0) {
      files.push({
        relativePath: isGlobal ? '.claude/CLAUDE.md' : 'CLAUDE.md',
        content: renderCombinedMarkdown('Project Instructions', bundle.rules),
        target: 'claude',
        kind: 'rule',
      });
    }

    files.push(
      ...generateSkillFiles(
        bundle.skills,
        bundle.config.skillsDir,
        'claude',
        '.claude/skills',
      ),
    );

    if (getActiveServers(bundle.mcp).length > 0) {
      files.push({
        relativePath: isGlobal ? '.claude.json' : '.mcp.json',
        content: renderStandardMcpJson(bundle.mcp),
        target: 'claude',
        kind: 'mcp',
        ...(isGlobal ? { mergeJsonKey: 'mcpServers' } : {}),
      });
    }

    return files;
  },
};
