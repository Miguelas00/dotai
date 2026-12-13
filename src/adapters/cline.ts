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
  sanitizeHeading,
} from './shared.js';

export const clineAdapter: TargetAdapter = {
  name: 'cline',
  label: 'Cline / Roo Code',
  generate(bundle: SourceBundle, scope: SyncScope = 'project'): GeneratedFile[] {
    if (scope === 'global') return [];
    const files: GeneratedFile[] = [];

    for (const rule of bundle.rules) {
      const lines = [GENERATED_MD_BANNER, '', `# ${sanitizeHeading(rule.description)}`];
      if (rule.globs.length > 0) {
        lines.push(`_Applies to: ${rule.globs.map((g) => `\`${g}\``).join(', ')}_`);
      }
      if (rule.content) {
        lines.push('', rule.content);
      }

      files.push({
        relativePath: `.clinerules/${rule.slug}.md`,
        content: `${lines.join('\n')}\n`,
        target: 'cline',
        kind: 'rule',
      });
    }

    if (getActiveServers(bundle.mcp).length > 0) {
      files.push({
        relativePath: '.cline/mcp.json',
        content: renderStandardMcpJson(bundle.mcp),
        target: 'cline',
        kind: 'mcp',
      });
    }

    if (bundle.ignorePatterns.length > 0) {
      files.push({
        relativePath: '.clineignore',
        content: renderIgnoreFile(bundle.ignorePatterns),
        target: 'cline',
        kind: 'ignore',
      });
    }

    return files;
  },
};
