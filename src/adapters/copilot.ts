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
  renderVsCodeMcpJson,
} from './shared.js';

export const copilotAdapter: TargetAdapter = {
  name: 'copilot',
  label: 'GitHub Copilot',
  generate(bundle: SourceBundle, scope: SyncScope = 'project'): GeneratedFile[] {
    if (scope === 'global') return [];
    const files: GeneratedFile[] = [];

    if (bundle.rules.length > 0) {
      files.push({
        relativePath: '.github/copilot-instructions.md',
        content: renderCombinedMarkdown(
          'GitHub Copilot Instructions',
          bundle.rules,
        ),
        target: 'copilot',
        kind: 'rule',
      });
    }

    files.push(
      ...generateSkillFiles(
        bundle.skills,
        bundle.config.skillsDir,
        'copilot',
        '.github/skills',
      ),
    );

    if (getActiveServers(bundle.mcp).length > 0) {
      files.push({
        relativePath: '.vscode/mcp.json',
        content: renderVsCodeMcpJson(bundle.mcp),
        target: 'copilot',
        kind: 'mcp',
      });
    }

    return files;
  },
};
