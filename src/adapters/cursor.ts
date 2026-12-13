import { formatFrontmatter } from '../core/frontmatter.js';
import type {
  GeneratedFile,
  SourceBundle,
  SyncScope,
  TargetAdapter,
} from '../types.js';
import {
  GENERATED_MD_BANNER,
  generateSkillFiles,
  getActiveServers,
  renderIgnoreFile,
  renderStandardMcpJson,
} from './shared.js';

export const cursorAdapter: TargetAdapter = {
  name: 'cursor',
  label: 'Cursor',
  generate(bundle: SourceBundle, scope: SyncScope = 'project'): GeneratedFile[] {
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
        relativePath: `.cursor/rules/${rule.slug}.mdc`,
        content,
        target: 'cursor',
        kind: 'rule',
      });
    }

    files.push(
      ...generateSkillFiles(
        bundle.skills,
        bundle.config.skillsDir,
        'cursor',
        '.cursor/skills',
      ),
    );

    if (getActiveServers(bundle.mcp).length > 0) {
      files.push({
        relativePath: '.cursor/mcp.json',
        content: renderStandardMcpJson(bundle.mcp),
        target: 'cursor',
        kind: 'mcp',
        ...(scope === 'global' ? { mergeJsonKey: 'mcpServers' } : {}),
      });
    }

    if (scope === 'project' && bundle.ignorePatterns.length > 0) {
      files.push({
        relativePath: '.cursorignore',
        content: renderIgnoreFile(bundle.ignorePatterns),
        target: 'cursor',
        kind: 'ignore',
      });
    }

    return files;
  },
};
