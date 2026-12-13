import type {
  GeneratedFile,
  SourceBundle,
  SyncScope,
  TargetAdapter,
} from '../types.js';
import {
  getActiveServers,
  renderCombinedMarkdown,
  renderZedSettingsJson,
} from './shared.js';

export const zedAdapter: TargetAdapter = {
  name: 'zed',
  label: 'Zed',
  generate(bundle: SourceBundle, scope: SyncScope = 'project'): GeneratedFile[] {
    if (scope === 'global') return [];
    const files: GeneratedFile[] = [];

    if (bundle.rules.length > 0) {
      files.push({
        relativePath: '.rules',
        content: renderCombinedMarkdown('Project Rules', bundle.rules),
        target: 'zed',
        kind: 'rule',
      });
    }

    if (getActiveServers(bundle.mcp).length > 0) {
      files.push({
        relativePath: '.zed/settings.json',
        content: renderZedSettingsJson(bundle.mcp),
        target: 'zed',
        kind: 'mcp',
        mergeJsonKey: 'context_servers',
      });
    }

    return files;
  },
};
