#!/usr/bin/env node
import { Command } from 'commander';
import pc from 'picocolors';
import { runImport } from './commands/import.js';
import { runInit } from './commands/init.js';
import { runSync, type ConflictPolicy } from './commands/sync.js';
import { startWatch } from './commands/watch.js';
import { compactDiffLines, computeLineDiff } from './core/diff.js';
import {
  promptImportConflict,
  promptSyncConflict,
} from './core/prompt.js';
import {
  SUPPORTED_TARGETS,
  TargetNameSchema,
  type TargetName,
} from './types.js';

const CONFLICT_POLICIES: ConflictPolicy[] = [
  'prompt',
  'overwrite',
  'skip',
  'fail',
];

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

function parseConflictPolicy(value?: string): ConflictPolicy {
  if (!value) {
    return process.stdin.isTTY && process.stdout.isTTY ? 'prompt' : 'skip';
  }
  const normalized = value.trim().toLowerCase() as ConflictPolicy;
  if (!CONFLICT_POLICIES.includes(normalized)) {
    throw new Error(
      `Invalid --on-conflict value "${value}". Use one of: ${CONFLICT_POLICIES.join(', ')}`,
    );
  }
  return normalized;
}

const program = new Command();

program
  .name('dotai')
  .description(
    'Single source of truth to sync AI coding rules, skills, and MCP configs across tools.',
  )
  .version('0.3.0');

program
  .command('init')
  .description(
    'Initialize a .dotai/ directory with starter config, rules, and MCP file',
  )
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
      pc.cyan(
        'Next: edit files in .dotai/ (rules/, skills/, mcp.json) and run `dotai sync`.',
      ),
    );
  });

program
  .command('sync')
  .description(
    'Generate and update tool-specific rules, skills, and MCP configs from .dotai/',
  )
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
  .option(
    '--clean',
    'Remove orphaned dotai-generated rule/skill files that no longer exist in .dotai/',
    false,
  )
  .option(
    '--on-conflict <policy>',
    'How to handle unmanaged existing files: prompt, overwrite, skip, fail',
  )
  .option('-d, --dir <path>', 'Project root directory', process.cwd())
  .action(
    async (opts: {
      target?: string;
      dryRun: boolean;
      check: boolean;
      clean: boolean;
      onConflict?: string;
      dir: string;
    }) => {
      const targets = parseTargetsOption(opts.target);
      const onConflict = parseConflictPolicy(opts.onConflict);
      const result = await runSync({
        rootDir: opts.dir,
        targets,
        dryRun: opts.dryRun,
        check: opts.check,
        clean: opts.clean,
        onConflict,
        resolveConflict:
          onConflict === 'prompt' ? promptSyncConflict : undefined,
      });

      if (result.files.length === 0) {
        console.log(
          pc.yellow(
            'No files to generate. Add rules in .dotai/rules/, skills in .dotai/skills/, or enable servers in .dotai/mcp.json.',
          ),
        );
        return;
      }

      for (const item of result.files) {
        const tag =
          item.status === 'created'
            ? pc.green('+ create  ')
            : item.status === 'updated'
              ? pc.yellow('~ update  ')
              : item.status === 'deleted'
                ? pc.red('- delete  ')
                : item.status === 'conflict'
                  ? pc.magenta('! conflict')
                  : item.status === 'imported'
                    ? pc.cyan('< import  ')
                    : pc.dim('= synced  ');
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
      } else if (onConflict === 'fail' && result.hasConflicts) {
        console.error(
          `\n${pc.red('Aborted due to conflicts.')} Re-run with \`--on-conflict prompt\` or \`--on-conflict overwrite\`.`,
        );
        process.exitCode = 1;
      } else {
        const changedCount = result.files.filter(
          (f) =>
            f.status === 'created' ||
            f.status === 'updated' ||
            f.status === 'deleted' ||
            f.status === 'imported',
        ).length;
        const conflictCount = result.files.filter(
          (f) => f.status === 'conflict',
        ).length;
        const suffix =
          conflictCount > 0 ? `, ${pc.magenta(`${conflictCount} skipped (conflict)`)}` : '';
        console.log(
          `\n${pc.green('Done:')} ${changedCount} file(s) changed, ${result.files.length - changedCount - conflictCount} unchanged${suffix}.`,
        );
      }
    },
  );

program
  .command('diff')
  .description('Show line-by-line diff of pending changes without writing files')
  .option(
    '-t, --target <targets>',
    `Comma-separated targets (${SUPPORTED_TARGETS.join(',')})`,
  )
  .option(
    '--clean',
    'Include orphaned dotai-generated files that would be removed',
    false,
  )
  .option('-d, --dir <path>', 'Project root directory', process.cwd())
  .action(async (opts: { target?: string; clean: boolean; dir: string }) => {
    const targets = parseTargetsOption(opts.target);
    const result = await runSync({
      rootDir: opts.dir,
      targets,
      dryRun: true,
      clean: opts.clean,
      onConflict: 'skip',
    });

    const changed = result.files.filter((f) => f.status !== 'unchanged');
    if (changed.length === 0) {
      console.log(pc.green('No differences. All target files are in sync.'));
      return;
    }

    for (const item of changed) {
      const statusColor =
        item.status === 'created'
          ? pc.green
          : item.status === 'deleted'
            ? pc.red
            : item.status === 'conflict'
              ? pc.magenta
              : pc.yellow;
      console.log(
        `\n${pc.bold(pc.cyan(item.file.relativePath))} ${statusColor(`(${item.status})`)}`,
      );
      const rawDiff = computeLineDiff(
        item.previousContent ?? '',
        item.file.content,
      );
      const compacted = compactDiffLines(rawDiff, 2);

      for (const line of compacted) {
        if (line.type === 'ellipsis') {
          console.log(pc.dim('  ...'));
        } else if (line.type === 'add') {
          console.log(pc.green(`+ ${line.text}`));
        } else if (line.type === 'remove') {
          console.log(pc.red(`- ${line.text}`));
        } else {
          console.log(pc.dim(`  ${line.text}`));
        }
      }
    }
  });

program
  .command('status')
  .description('Show sync status of all configured target files')
  .option(
    '-t, --target <targets>',
    `Comma-separated targets (${SUPPORTED_TARGETS.join(',')})`,
  )
  .option('--clean', 'Include orphaned dotai-generated rule/skill files', false)
  .option('-d, --dir <path>', 'Project root directory', process.cwd())
  .action(async (opts: { target?: string; clean: boolean; dir: string }) => {
    const targets = parseTargetsOption(opts.target);
    const result = await runSync({
      rootDir: opts.dir,
      targets,
      dryRun: true,
      clean: opts.clean,
      onConflict: 'skip',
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
            : item.status === 'deleted'
              ? pc.red('orphan  ')
              : item.status === 'conflict'
                ? pc.magenta('conflict')
                : pc.green('synced  ');
      console.log(
        `${badge}  ${item.file.relativePath} ${pc.dim(`(${item.file.target})`)}`,
      );
    }

    if (result.hasConflicts) {
      console.log(
        `\n${pc.magenta('Conflicts detected:')} run \`dotai sync\` to resolve them interactively.`,
      );
    } else if (result.outOfSync) {
      console.log(
        `\n${pc.yellow('Run `dotai sync` to bring all files up to date.')}`,
      );
    } else {
      console.log(`\n${pc.green('Everything is in sync.')}`);
    }
  });

program
  .command('watch')
  .description('Watch .dotai/ for changes and automatically re-sync target files')
  .option(
    '-t, --target <targets>',
    `Comma-separated targets (${SUPPORTED_TARGETS.join(',')})`,
  )
  .option(
    '--clean',
    'Remove orphaned dotai-generated rule/skill files automatically',
    false,
  )
  .option('-d, --dir <path>', 'Project root directory', process.cwd())
  .action((opts: { target?: string; clean: boolean; dir: string }) => {
    const targets = parseTargetsOption(opts.target);
    console.log(
      pc.cyan('Watching .dotai/ for changes... Press Ctrl+C to stop.\n'),
    );

    const handle = startWatch({
      rootDir: opts.dir,
      targets,
      clean: opts.clean,
      onSync(result) {
        const time = new Date().toLocaleTimeString();
        const changed = result.files.filter((f) => f.status !== 'unchanged');
        if (changed.length === 0) {
          console.log(pc.dim(`[${time}] Everything already in sync.`));
          return;
        }
        console.log(
          `${pc.dim(`[${time}]`)} ${pc.green(`Synced ${changed.length} file(s):`)}`,
        );
        for (const item of changed) {
          const sym =
            item.status === 'created'
              ? pc.green('+')
              : item.status === 'deleted'
                ? pc.red('-')
                : pc.yellow('~');
          console.log(`  ${sym} ${item.file.relativePath}`);
        }
      },
      onError(err) {
        const message = err instanceof Error ? err.message : String(err);
        console.error(`${pc.red('Sync error:')} ${message}`);
      },
    });

    process.on('SIGINT', () => {
      handle.close();
      console.log(`\n${pc.dim('Stopped watching.')}`);
      process.exit(0);
    });
  });

program
  .command('import')
  .description(
    'Import existing rules, skills, and MCP configs from this repository into .dotai/',
  )
  .option('-f, --force', 'Overwrite existing files/servers in .dotai/', false)
  .option('-d, --dir <path>', 'Project root directory', process.cwd())
  .action(async (opts: { force: boolean; dir: string }) => {
    const isInteractive = Boolean(process.stdin.isTTY && process.stdout.isTTY);
    const result = await runImport({
      rootDir: opts.dir,
      force: opts.force,
      resolveSkillConflict: isInteractive ? promptImportConflict : undefined,
    });

    if (result.createdConfig) {
      console.log(`${pc.green('+ created')}  .dotai/config.json`);
    }
    for (const rule of result.importedRules) {
      console.log(`${pc.green('+ rule   ')}  ${rule}`);
    }
    for (const skill of result.importedSkills) {
      console.log(`${pc.green('+ skill  ')}  ${skill}`);
    }
    for (const server of result.importedServers) {
      console.log(`${pc.green('+ mcp    ')}  ${server}`);
    }

    if (
      !result.createdConfig &&
      result.importedRules.length === 0 &&
      result.importedSkills.length === 0 &&
      result.importedServers.length === 0
    ) {
      console.log(
        pc.yellow('No new rules, skills, or MCP servers found to import.'),
      );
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
