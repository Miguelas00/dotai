import { formatFrontmatter } from '../core/frontmatter.js';
import type {
  GeneratedFile,
  SourceBundle,
  SyncScope,
  TargetAdapter,
} from '../types.js';
import {
  GENERATED_MD_BANNER,
  getActiveServers,
  renderIgnoreFile,
  renderStandardMcpJson,
} from './shared.js';

export const windsurfAdapter: TargetAdapter = {
  name: 'windsurf',
  label: 'Windsurf',
  generate(bundle: SourceBundle, scope: SyncScope = 'project'): GeneratedFile[] {
    if (scope === 'global') return [];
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
        relativePath: `.windsurf/rules/${rule.slug}.md`,
        content,
        target: 'windsurf',
        kind: 'rule',
      });
    }

    if (getActiveServers(bundle.mcp).length > 0) {
      files.push({
        relativePath: '.windsurf/mcp.json',
        content: renderStandardMcpJson(bundle.mcp),
        target: 'windsurf',
        kind: 'mcp',
      });
    }

    if (bundle.ignorePatterns.length > 0) {
      files.push({
        relativePath: '.codeiumignore',
        content: renderIgnoreFile(bundle.ignorePatterns),
        target: 'windsurf',
        kind: 'ignore',
      });
    }

    return files;
  },
};
