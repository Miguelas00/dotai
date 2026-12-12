#!/usr/bin/env node
import { Command } from 'commander';
import pc from 'picocolors';
import { runImport } from './commands/import.js';
import { runInit } from './commands/init.js';
import { runSync } from './commands/sync.js';
import {
  SUPPORTED_TARGETS,
  TargetNameSchema,
  type TargetName,
} from './types.js';

function parseTargetsOption(value?: string): TargetName[] | undefined {
  if (!value) return undefined;
  const parts = value
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  const targets: TargetName[] = [];
  for (const part of parts) {
    const parsed = TargetNameSchema.safeParse(part);
    if (!parsed.success) {
      throw new Error(
        `Unknown target "${part}". Supported targets: ${SUPPORTED_TARGETS.join(', ')}`,
      );
    }
    if (!targets.includes(parsed.data)) {
      targets.push(parsed.data);
    }
  }
  return targets;
}

const program = new Command();

program
  .name('dotai')
  .description(
    'Single source of truth to sync AI coding rules and MCP configs across tools.',
  )
  .version('0.1.0');

program
  .command('init')
  .description('Initialize a .dotai/ directory with starter config, rules, and MCP file')
  .option('-f, --force', 'Overwrite existing files in .dotai/', false)
  .option('-d, --dir <path>', 'Project root directory', process.cwd())
  .action(async (opts: { force: boolean; dir: string }) => {
    const result = await runInit({ rootDir: opts.dir, force: opts.force });

    for (const file of result.created) {
      console.log(`${pc.green('+ created')}  ${file}`);
    }
    for (const file of result.skipped) {
      console.log(`${pc.dim('= skipped')}  ${file}`);
    }

    console.log('');
    console.log(
      pc.cyan('Next: edit files in .dotai/ and run `dotai sync` to generate tool configs.'),
    );
  });

program
  .command('sync')
  .description('Generate and update tool-specific rules and MCP configs from .dotai/')
  .option(
    '-t, --target <targets>',
    `Comma-separated targets (${SUPPORTED_TARGETS.join(',')})`,
  )
  .option('--dry-run', 'Preview changes without writing files', false)
  .option(
    '--check',
    'Verify all target files are up to date (exits with code 1 if out of sync)',
    false,
  )
  .option('-d, --dir <path>', 'Project root directory', process.cwd())
  .action(
    async (opts: {
      target?: string;
      dryRun: boolean;
      check: boolean;
      dir: string;
    }) => {
      const targets = parseTargetsOption(opts.target);
      const result = await runSync({
        rootDir: opts.dir,
        targets,
        dryRun: opts.dryRun,
        check: opts.check,
      });

      if (result.files.length === 0) {
        console.log(
          pc.yellow('No files to generate. Add rules in .dotai/rules/ or enable servers in .dotai/mcp.json.'),
        );
        return;
      }

      for (const item of result.files) {
        const tag =
          item.status === 'created'
            ? pc.green('+ create ')
            : item.status === 'updated'
              ? pc.yellow('~ update ')
              : pc.dim('= synced ');
        const targetLabel = pc.dim(`[${item.file.target}]`);
        console.log(`${tag} ${item.file.relativePath} ${targetLabel}`);
      }

      if (opts.check) {
        if (result.outOfSync) {
          console.error(
            `\n${pc.red('Out of sync:')} run \`dotai sync\` to update generated files.`,
          );
          process.exitCode = 1;
        } else {
          console.log(`\n${pc.green('All generated files are up to date.')}`);
        }
      } else if (opts.dryRun) {
        console.log(`\n${pc.cyan('Dry run complete. No files were modified.')}`);
      } else {
        const changedCount = result.files.filter(
          (f) => f.status !== 'unchanged',
        ).length;
        console.log(
          `\n${pc.green('Done:')} ${changedCount} file(s) written, ${result.files.length - changedCount} unchanged.`,
        );
      }
    },
  );

program
  .command('status')
  .description('Show sync status of all configured target files')
  .option(
    '-t, --target <targets>',
    `Comma-separated targets (${SUPPORTED_TARGETS.join(',')})`,
  )
  .option('-d, --dir <path>', 'Project root directory', process.cwd())
  .action(async (opts: { target?: string; dir: string }) => {
    const targets = parseTargetsOption(opts.target);
    const result = await runSync({
      rootDir: opts.dir,
      targets,
      dryRun: true,
    });

    if (result.files.length === 0) {
      console.log(pc.yellow('No target outputs configured yet.'));
      return;
    }

    for (const item of result.files) {
      const badge =
        item.status === 'created'
          ? pc.red('missing ')
          : item.status === 'updated'
            ? pc.yellow('outdated')
            : pc.green('synced  ');
      console.log(
        `${badge}  ${item.file.relativePath} ${pc.dim(`(${item.file.target})`)}`,
      );
    }

    if (result.outOfSync) {
      console.log(`\n${pc.yellow('Run `dotai sync` to bring all files up to date.')}`);
    } else {
      console.log(`\n${pc.green('Everything is in sync.')}`);
    }
  });

program
  .command('import')
  .description('Import existing rules and MCP configs from this repository into .dotai/')
  .option('-f, --force', 'Overwrite existing files/servers in .dotai/', false)
  .option('-d, --dir <path>', 'Project root directory', process.cwd())
  .action(async (opts: { force: boolean; dir: string }) => {
    const result = await runImport({ rootDir: opts.dir, force: opts.force });

    if (result.createdConfig) {
      console.log(`${pc.green('+ created')}  .dotai/config.json`);
    }
    for (const rule of result.importedRules) {
      console.log(`${pc.green('+ rule   ')}  ${rule}`);
    }
    for (const server of result.importedServers) {
      console.log(`${pc.green('+ mcp    ')}  ${server}`);
    }

    if (
      !result.createdConfig &&
      result.importedRules.length === 0 &&
      result.importedServers.length === 0
    ) {
      console.log(pc.yellow('No new rules or MCP servers found to import.'));
    } else {
      console.log(
        `\n${pc.cyan('Import complete. Run `dotai sync` to regenerate target files.')}`,
      );
    }
  });

program.parseAsync(process.argv).catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`${pc.red('Error:')} ${message}`);
  process.exitCode = 1;
});
