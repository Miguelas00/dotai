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
  renderCombinedMarkdown,
  renderStandardMcpJson,
} from './shared.js';

export const antigravityAdapter: TargetAdapter = {
  name: 'antigravity',
  label: 'Google Antigravity',
  generate(bundle: SourceBundle, scope: SyncScope = 'project'): GeneratedFile[] {
    const files: GeneratedFile[] = [];
    const isGlobal = scope === 'global';

    if (isGlobal) {
      if (bundle.rules.length > 0) {
        files.push({
          relativePath: '.gemini/GEMINI.md',
          content: renderCombinedMarkdown('Project Instructions', bundle.rules),
          target: 'antigravity',
          kind: 'rule',
        });
      }

      files.push(
        ...generateSkillFiles(
          bundle.skills,
          bundle.config.skillsDir,
          'antigravity',
          '.gemini/config/skills',
        ),
      );

      if (getActiveServers(bundle.mcp).length > 0) {
        files.push({
          relativePath: '.gemini/antigravity/mcp_config.json',
          content: renderStandardMcpJson(bundle.mcp),
          target: 'antigravity',
          kind: 'mcp',
          mergeJsonKey: 'mcpServers',
        });
      }

      return files;
    }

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
        relativePath: `.agents/rules/${rule.slug}.md`,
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
        '.agents/skills',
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
