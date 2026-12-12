import type { GeneratedFile, SourceBundle, TargetAdapter } from '../types.js';
import {
  getActiveServers,
  renderCombinedMarkdown,
  renderZedSettingsJson,
} from './shared.js';

export const zedAdapter: TargetAdapter = {
  name: 'zed',
  label: 'Zed',
  generate(bundle: SourceBundle): GeneratedFile[] {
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
      });
    }

    return files;
  },
};
