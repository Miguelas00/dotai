import { formatFrontmatter } from '../core/frontmatter.js';
import type { GeneratedFile, SourceBundle, TargetAdapter } from '../types.js';
import {
  GENERATED_MD_BANNER,
  generateSkillFiles,
  getActiveServers,
  renderStandardMcpJson,
} from './shared.js';

export const antigravityAdapter: TargetAdapter = {
  name: 'antigravity',
  label: 'Google Antigravity',
  generate(bundle: SourceBundle): GeneratedFile[] {
    const files: GeneratedFile[] = [];

    for (const rule of bundle.rules) {
      const frontmatter = formatFrontmatter({
        description: rule.description,
        globs: rule.globs,
        alwaysApply: rule.alwaysApply,
      });

      const content = [
        frontmatter,
        '',
        GENERATED_MD_BANNER,
        '',
        rule.content,
        '',
      ].join('\n');

      files.push({
        relativePath: `.agent/rules/${rule.slug}.md`,
        content,
        target: 'antigravity',
        kind: 'rule',
      });
    }

    files.push(
      ...generateSkillFiles(
        bundle.skills,
        bundle.config.skillsDir,
        'antigravity',
        '.agent/skills',
      ),
    );

    if (getActiveServers(bundle.mcp).length > 0) {
      files.push({
        relativePath: '.agent/mcp.json',
        content: renderStandardMcpJson(bundle.mcp),
        target: 'antigravity',
        kind: 'mcp',
      });
    }

    return files;
  },
};
