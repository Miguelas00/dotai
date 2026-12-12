import type { GeneratedFile, SourceBundle, TargetAdapter } from '../types.js';
import {
  generateSkillFiles,
  getActiveServers,
  renderCombinedMarkdown,
  renderStandardMcpJson,
} from './shared.js';

export const geminiAdapter: TargetAdapter = {
  name: 'gemini',
  label: 'Gemini CLI',
  generate(bundle: SourceBundle): GeneratedFile[] {
    const files: GeneratedFile[] = [];

    if (bundle.rules.length > 0) {
      files.push({
        relativePath: 'GEMINI.md',
        content: renderCombinedMarkdown('Project Instructions', bundle.rules),
        target: 'gemini',
        kind: 'rule',
      });
    }

    files.push(
      ...generateSkillFiles(
        bundle.skills,
        bundle.config.skillsDir,
        'gemini',
        '.gemini/skills',
      ),
    );

    if (getActiveServers(bundle.mcp).length > 0) {
      files.push({
        relativePath: '.gemini/settings.json',
        content: renderStandardMcpJson(bundle.mcp),
        target: 'gemini',
        kind: 'mcp',
      });
    }

    return files;
  },
};
