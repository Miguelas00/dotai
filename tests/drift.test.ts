import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runAudit } from '../src/commands/audit.js';
import { runInit } from '../src/commands/init.js';
import { checkMarkdownDrift, loadPackageScripts } from '../src/core/drift.js';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dotai-drift-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('Markdown drift checker & health score', () => {
  it('flags broken relative paths and missing npm scripts while ignoring valid/placeholder/fenced spans', async () => {
    const dir = await makeTempDir();
    await fs.mkdir(path.join(dir, 'src'), { recursive: true });
    await fs.writeFile(path.join(dir, 'src', 'app.ts'), 'export const ok = true;\n', 'utf8');
    await fs.writeFile(
      path.join(dir, 'package.json'),
      JSON.stringify({
        name: 'sample',
        scripts: {
          test: 'vitest run',
          build: 'tsc',
        },
      }),
      'utf8',
    );

    const scripts = await loadPackageScripts(dir);
    expect(scripts).toEqual(new Set(['test', 'build']));

    const markdown = `
# Project Guidelines

- Entry file is \`src/app.ts\` and source folder is \`src/\`.
- Run \`npm run test\` or \`npm run build\` before PRs.
- Missing file: \`src/deleted-module.ts\`.
- Missing folder: \`legacy/helpers/\`.
- Missing script: \`npm run deploy:prod\`.
- Ignored placeholders & globs: \`path/to/file.ts\`, \`dist/cli.js\`, \`src/**/*.ts\`, \`node:fs/promises\`, \`https://example.com/foo.ts\`.

\`\`\`markdown
Do not flag \`src/nonexistent-in-fence.ts\` or \`npm run nonexistent-fence\`.
\`\`\`
`;

    const issues = await checkMarkdownDrift(dir, markdown, scripts);
    expect(issues.map((i) => `${i.kind}:${i.reference}`).sort()).toEqual([
      'broken-path:legacy/helpers/',
      'broken-path:src/deleted-module.ts',
      'broken-script:npm run deploy:prod',
    ]);
  });

  it('integrates broken-path and broken-script findings into audit and deducts health score', async () => {
    const dir = await makeTempDir();
    await runInit({ rootDir: dir });
    await fs.writeFile(
      path.join(dir, 'package.json'),
      JSON.stringify({ name: 'demo', scripts: { test: 'vitest run' } }),
      'utf8',
    );
    await fs.writeFile(
      path.join(dir, '.dotai', 'rules', 'general.md'),
      `---\ndescription: "Guide"\nalwaysApply: true\n---\n\n- Check \`src/missing.ts\` and run \`npm run lint\`.\n`,
      'utf8',
    );

    const result = await runAudit({ rootDir: dir, targets: ['claude'] });
    expect(result.findings.some((f) => f.code === 'broken-path' && f.severity === 'warn')).toBe(true);
    expect(result.findings.some((f) => f.code === 'broken-script' && f.severity === 'warn')).toBe(true);
    expect(result.summary.warnings).toBe(2);
    expect(result.score).toBe(80);
  });
});
