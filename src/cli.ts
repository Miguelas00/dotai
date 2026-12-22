#!/usr/bin/env node
import os from 'node:os';
import readline from 'node:readline/promises';
import { Command } from 'commander';
import pc from 'picocolors';
import { emitGithubAuditOutput } from './core/github.js';
import { createGitHubClient } from './core/github-source.js';
import { formatAddPreview, runAdd } from './commands/add.js';
import { DOTAI_DIR_NAME } from './core/loader.js';
import { runAudit } from './commands/audit.js';
import { runImport } from './commands/import.js';
import { runInit } from './commands/init.js';
import { runLock } from './commands/lock.js';
import { runSync, type ConflictPolicy } from './commands/sync.js';
import { startUiServer } from './commands/ui.js';
import { startWatch } from './commands/watch.js';
import { compactDiffLines, computeLineDiff } from './core/diff.js';
import {
  promptImportConflict,
  promptSyncConflict,
} from './core/prompt.js';
import { printable, printableLines } from './core/printable.js';
import { redactSecretsInText } from './core/secrets.js';
import {
  parseTargetsOption,
  SUPPORTED_TARGETS,
  type SyncScope,
} from './types.js';

function resolveRootDir(opts: { dir?: string; global?: boolean }): {
  rootDir: string;
  scope: SyncScope;
} {
  const scope: SyncScope = opts.global ? 'global' : 'project';
  const rootDir = opts.dir ?? (scope === 'global' ? os.homedir() : process.cwd());
  return { rootDir, scope };
}

const CONFLICT_POLICIES: ConflictPolicy[] = [
  'prompt',
  'overwrite',
  'skip',
  'fail',
];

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
  .version('0.15.5');

function printLegacyHint(legacyOrphans: string[]): void {
  if (legacyOrphans.length === 0) return;
  console.log(
    pc.yellow(
      `\nFound ${legacyOrphans.length} legacy dotai file(s) in .agent/. Run \`dotai sync --clean\` to remove them.`,
    ),
  );
}

program
  .command('init')
  .description(
    'Initialize a .dotai/ directory with starter config, rules, and MCP file',
  )
  .option('-f, --force', 'Overwrite existing files in .dotai/', false)
  .option('-g, --global', 'Use global user directory (~/.dotai/)', false)
  .option('-d, --dir <path>', 'Root directory override')
  .action(async (opts: { force: boolean; global: boolean; dir?: string }) => {
    const { rootDir, scope } = resolveRootDir(opts);
    const result = await runInit({ rootDir, force: opts.force, scope });

    for (const file of result.created) {
      console.log(`${pc.green('+ created')}  ${file}`);
    }
    for (const file of result.skipped) {
      console.log(`${pc.dim('= skipped')}  ${file}`);
    }

    const syncHint = scope === 'global' ? 'dotai sync --global' : 'dotai sync';
    const dirHint = scope === 'global' ? '~/.dotai/' : '.dotai/';
    console.log('');
    console.log(
      pc.cyan(
        `Next: edit files in ${dirHint} (rules/, skills/, mcp.json) and run \`${syncHint}\`.`,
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
  .option('-g, --global', 'Sync global user configs (~/.dotai/ -> ~/...)', false)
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
  .option(
    '--allow-secrets',
    'Allow writing MCP configs even if hardcoded secrets are detected',
    false,
  )
  .option(
    '--allow-unsafe',
    'Allow writing rules/skills even if hidden Unicode characters are detected',
    false,
  )
  .option(
    '--update-lock',
    'Approve MCP/skill changes and update .dotai/lock.json after sync',
    false,
  )
  .option('-d, --dir <path>', 'Root directory override')
  .action(
    async (opts: {
      target?: string;
      global: boolean;
      dryRun: boolean;
      check: boolean;
      clean: boolean;
      onConflict?: string;
      allowSecrets: boolean;
      allowUnsafe: boolean;
      updateLock: boolean;
      dir?: string;
    }) => {
      const { rootDir, scope } = resolveRootDir(opts);
      const targets = parseTargetsOption(opts.target, scope);
      const onConflict = parseConflictPolicy(opts.onConflict);
      const result = await runSync({
        rootDir,
        targets,
        scope,
        dryRun: opts.dryRun,
        check: opts.check,
        clean: opts.clean,
        allowSecrets: opts.allowSecrets,
        allowUnsafe: opts.allowUnsafe,
        updateLock: opts.updateLock,
        onConflict,
        resolveConflict:
          onConflict === 'prompt' ? promptSyncConflict : undefined,
      });

      if (
        !opts.dryRun &&
        (result.blockedBySecrets ||
          result.blockedByUnicode ||
          result.blockedByLockDrift)
      ) {
        if (result.blockedBySecrets) {
          console.error(
            pc.red(
              `Safe Sync blocked: ${result.secretFindings.length} hardcoded secret(s) detected in MCP config:`,
            ),
          );
          for (const finding of result.secretFindings) {
            console.error(
              `  ${pc.red('x')} ${pc.bold(printable(finding.server))} (${printable(finding.location)}) [${finding.rule}: ${printable(finding.preview)}]`,
            );
          }
          console.error(
            `Replace raw credentials with \${ENV_VAR} references, or re-run with \`--allow-secrets\`.\n`,
          );
        }
        if (result.blockedByUnicode) {
          console.error(
            pc.red(
              `Safe Sync blocked: ${result.unicodeFindings.length} file(s) contain hidden Unicode prompt-injection characters:`,
            ),
          );
          for (const u of result.unicodeFindings) {
            console.error(
              `  ${pc.red('x')} ${pc.bold(printable(u.file))} (${u.count} hidden: ${u.categories.join(', ')})`,
            );
          }
          console.error(
            `Run \`dotai audit --fix\` to strip invisible characters safely, or re-run with \`--allow-unsafe\`.\n`,
          );
        }
        if (result.blockedByLockDrift) {
          console.error(
            pc.red(
              `Safe Sync blocked: ${result.lockDrift.length} unapproved change(s) compared to .dotai/lock.json:`,
            ),
          );
          for (const d of result.lockDrift) {
            console.error(
              `  ${pc.red('x')} [${d.kind}] ${pc.bold(printable(d.id))} (${d.change})`,
            );
          }
          console.error(
            `Review the changes and run \`dotai lock\` or \`dotai sync --update-lock\` to approve.`,
          );
        }
        process.exitCode = 1;
        return;
      }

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
        console.log(`${tag} ${printable(item.file.relativePath)} ${targetLabel}`);
        if (item.blockedBy) {
          console.log(
            pc.dim(
              item.blockedBy === item.file.relativePath
                ? `           ${item.blockedBy} is not plain JSON (comments or a syntax error), so dotai leaves it alone: add the MCP servers there yourself, or make it valid JSON.`
                : `           ${item.blockedBy} exists and dotai does not edit it: add the MCP servers there yourself, or remove it so dotai can write ${item.file.relativePath}.`,
            ),
          );
        }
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
      printLegacyHint(result.legacyOrphans);
    },
  );

program
  .command('diff')
  .description('Show line-by-line diff of pending changes without writing files')
  .option(
    '-t, --target <targets>',
    `Comma-separated targets (${SUPPORTED_TARGETS.join(',')})`,
  )
  .option('-g, --global', 'Compare global user configs (~/.dotai/ -> ~/...)', false)
  .option(
    '--clean',
    'Include orphaned dotai-generated files that would be removed',
    false,
  )
  .option('-d, --dir <path>', 'Root directory override')
  .action(
    async (opts: {
      target?: string;
      global: boolean;
      clean: boolean;
      dir?: string;
    }) => {
      const { rootDir, scope } = resolveRootDir(opts);
      const targets = parseTargetsOption(opts.target, scope);
      const result = await runSync({
        rootDir,
        targets,
        scope,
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
        `\n${pc.bold(pc.cyan(printable(item.file.relativePath)))} ${statusColor(`(${item.status})`)}`,
      );
      if (item.file.binaryContent) {
        if (item.status === 'created') {
          console.log(pc.green(`+ Binary file created (${item.file.binaryContent.length} bytes)`));
        } else if (item.status === 'deleted') {
          console.log(pc.red(`- Binary file deleted (${item.file.binaryContent.length} bytes)`));
        } else {
          console.log(pc.yellow(`~ Binary file differs (${item.file.binaryContent.length} bytes)`));
        }
        continue;
      }
      const prevContent =
        item.file.kind === 'mcp'
          ? redactSecretsInText(item.previousContent ?? '')
          : (item.previousContent ?? '');
      const nextContent =
        item.file.kind === 'mcp'
          ? redactSecretsInText(item.file.content)
          : item.file.content;
      const rawDiff = computeLineDiff(prevContent, nextContent);
      const compacted = compactDiffLines(rawDiff, 2);

      for (const line of compacted) {
        if (line.type === 'ellipsis') {
          console.log(pc.dim('  ...'));
        } else if (line.type === 'add') {
          console.log(pc.green(`+ ${printable(line.text)}`));
        } else if (line.type === 'remove') {
          console.log(pc.red(`- ${printable(line.text)}`));
        } else {
          console.log(pc.dim(`  ${printable(line.text)}`));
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
  .option('-g, --global', 'Check global user configs (~/.dotai/ -> ~/...)', false)
  .option('--clean', 'Include orphaned dotai-generated rule/skill files', false)
  .option('-d, --dir <path>', 'Root directory override')
  .action(
    async (opts: {
      target?: string;
      global: boolean;
      clean: boolean;
      dir?: string;
    }) => {
      const { rootDir, scope } = resolveRootDir(opts);
      const targets = parseTargetsOption(opts.target, scope);
      const result = await runSync({
        rootDir,
        targets,
        scope,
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
        `${badge}  ${printable(item.file.relativePath)} ${pc.dim(`(${item.file.target})`)}`,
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
    printLegacyHint(result.legacyOrphans);
  });

program
  .command('watch')
  .description('Watch .dotai/ for changes and automatically re-sync target files')
  .option(
    '-t, --target <targets>',
    `Comma-separated targets (${SUPPORTED_TARGETS.join(',')})`,
  )
  .option('-g, --global', 'Watch global ~/.dotai/ directory', false)
  .option(
    '--clean',
    'Remove orphaned dotai-generated rule/skill files automatically',
    false,
  )
  .option('-d, --dir <path>', 'Root directory override')
  .action(
    (opts: {
      target?: string;
      global: boolean;
      clean: boolean;
      dir?: string;
    }) => {
      const { rootDir, scope } = resolveRootDir(opts);
      const targets = parseTargetsOption(opts.target, scope);
      console.log(
        pc.cyan(
          `Watching ${scope === 'global' ? '~/.dotai/' : '.dotai/'} for changes... Press Ctrl+C to stop.\n`,
        ),
      );

      const handle = startWatch({
        rootDir,
        targets,
        scope,
        clean: opts.clean,
      onSync(result) {
        const time = new Date().toLocaleTimeString();
        if (result.blockedBySecrets) {
          console.error(
            `${pc.dim(`[${time}]`)} ${pc.red('Safe Sync blocked writing due to hardcoded MCP secret(s):')}`,
          );
          for (const hit of result.secretFindings) {
            console.error(
              `  ${pc.red('x')} ${printable(hit.server)} (${printable(hit.location)}): ${hit.rule} [${printable(hit.preview)}]`,
            );
          }
          return;
        }
        if (result.blockedByUnicode) {
          console.error(
            `${pc.dim(`[${time}]`)} ${pc.red('Safe Sync blocked writing due to hidden Unicode character(s):')}`,
          );
          for (const hit of result.unicodeFindings) {
            console.error(
              `  ${pc.red('x')} ${printable(hit.file)}: ${hit.count} hidden char(s) (${hit.categories.join(', ')})`,
            );
          }
          return;
        }
        if (result.blockedByLockDrift) {
          console.error(
            `${pc.dim(`[${time}]`)} ${pc.red('Safe Sync blocked writing due to .dotai/lock.json drift:')}`,
          );
          for (const item of result.lockDrift) {
            console.error(`  ${pc.red('x')} [${item.kind}] ${printable(item.id)} (${item.change})`);
          }
          return;
        }

        const changed = result.files.filter(
          (f) => f.status !== 'unchanged' && f.status !== 'conflict',
        );
        const conflicts = result.files.filter((f) => f.status === 'conflict');

        if (changed.length === 0 && conflicts.length === 0) {
          console.log(pc.dim(`[${time}] Everything already in sync.`));
          return;
        }
        if (changed.length > 0) {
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
            console.log(`  ${sym} ${printable(item.file.relativePath)}`);
          }
        }
        if (conflicts.length > 0) {
          console.error(
            `${pc.dim(`[${time}]`)} ${pc.yellow(`Skipped ${conflicts.length} conflicting file(s):`)}`,
          );
          for (const item of conflicts) {
            console.error(`  ${pc.yellow('!')} ${printable(item.file.relativePath)} [${item.file.target}]`);
          }
        }
      },
      onError(err) {
        const message = err instanceof Error ? err.message : String(err);
        console.error(`${pc.red('Sync error:')} ${printableLines(redactSecretsInText(message))}`);
      },
    });

    process.on('SIGINT', () => {
      handle.close();
      console.log(`\n${pc.dim('Stopped watching.')}`);
      process.exit(0);
    });
  });

program
  .command('add')
  .description('Add a rule or skill from a GitHub repository to .dotai/ (shows a preview first)')
  .argument('<source>', 'owner/repo/path, github:owner/repo/path or a https://github.com/... URL')
  .option('--ref <ref>', 'Branch, tag or commit to add from (default: the repository default branch)')
  .option('--as <name>', 'Name for the rule or skill in .dotai/')
  .option('-y, --yes', 'Add without asking for confirmation (needed when not in a terminal)', false)
  .option('-f, --force', 'Replace an existing rule or skill with the same name', false)
  .option('-g, --global', 'Add to ~/.dotai/ instead of the project', false)
  .option('-d, --dir <path>', 'Root directory override')
  .action(
    async (
      sourceArg: string,
      opts: { ref?: string; as?: string; yes: boolean; force: boolean; global: boolean; dir?: string },
    ) => {
      const { rootDir, scope } = resolveRootDir(opts);
      const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY);
      if (!opts.yes && !interactive) {
        throw new Error('dotai add needs confirmation. Re-run with --yes to add without asking.');
      }
      const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || undefined;
      const result = await runAdd({
        rootDir,
        source: sourceArg,
        ref: opts.ref,
        as: opts.as,
        force: opts.force,
        scope,
        client: createGitHubClient({ token }),
        confirm: async (preview) => {
          console.log(pc.bold(`dotai add — ${preview.kind} "${preview.name}"`));
          for (const line of formatAddPreview(preview)) {
            console.log(line.startsWith('! ') ? pc.yellow(line) : line);
          }
          console.log('');
          if (opts.yes) return true;
          const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
          try {
            const answer = (await rl.question('Add it? [y/N] ')).trim().toLowerCase();
            return answer === 'y' || answer === 'yes' || answer === 's' || answer === 'si' || answer === 'sí';
          } finally {
            rl.close();
          }
        },
      });

      if (!result.added) {
        console.log(pc.dim('Nothing added.'));
        return;
      }
      console.log(`${pc.green('+ added')}  ${result.preview.destination} (${result.written.length} file(s))`);
      console.log(pc.dim(`  Recorded in ${DOTAI_DIR_NAME}/sources.json${result.lockUpdated ? '; lock.json updated' : ''}.`));
      console.log(`\nRun ${pc.bold(opts.global ? 'dotai sync --global' : 'dotai sync')} to copy it to your AI tools.`);
    },
  );

program
  .command('import')
  .description(
    'Import existing rules, skills, and MCP configs from this repository into .dotai/',
  )
  .option('-f, --force', 'Overwrite existing files/servers in .dotai/', false)
  .option(
    '--from <targets>',
    `Comma-separated source tools to import from (${SUPPORTED_TARGETS.join(',')})`,
  )
  .option('-g, --global', 'Import global user configs into ~/.dotai/', false)
  .option('-d, --dir <path>', 'Root directory override')
  .action(
    async (opts: {
      force: boolean;
      from?: string;
      global: boolean;
      dir?: string;
    }) => {
      const { rootDir, scope } = resolveRootDir(opts);
      const sources = parseTargetsOption(opts.from, scope);
      const isInteractive = Boolean(process.stdin.isTTY && process.stdout.isTTY);
      const result = await runImport({
        rootDir,
        force: opts.force,
        scope,
        sources,
        resolveSkillConflict: isInteractive ? promptImportConflict : undefined,
      });

    if (result.createdConfig) {
      console.log(`${pc.green('+ created')}  .dotai/config.json`);
    }
    for (const rule of result.importedRules) {
      console.log(`${pc.green('+ rule   ')}  ${printable(rule)}`);
    }
    for (const skill of result.importedSkills) {
      console.log(`${pc.green('+ skill  ')}  ${printable(skill)}`);
    }
    for (const server of result.importedServers) {
      console.log(`${pc.green('+ mcp    ')}  ${printable(server)}`);
    }
    if (result.importedIgnorePatterns > 0) {
      console.log(
        `${pc.green('+ ignore ')}  .dotai/ignore (${result.importedIgnorePatterns} pattern(s))`,
      );
    }

    for (const link of result.skippedLinks ?? []) {
      console.log(pc.yellow(`! skipped  ${printable(link)}: symbolic link that leaves the project or points to private files`));
    }

    if (result.skillConflicts.length > 0 && !isInteractive && !opts.force) {
      console.log(
        pc.yellow(
          `\n! warning: ${result.skillConflicts.length} skill conflict(s) kept first source (${printable(result.skillConflicts.join(', '))}). Re-run interactively or with \`--force\` to override.`,
        ),
      );
    }

    if (
      !result.createdConfig &&
      result.importedRules.length === 0 &&
      result.importedSkills.length === 0 &&
      result.importedServers.length === 0 &&
      result.importedIgnorePatterns === 0
    ) {
      console.log(
        pc.yellow('No new rules, skills, or MCP servers found to import.'),
      );
    } else {
      console.log(
        `\n${pc.cyan('Import complete. Edit .dotai/config.json to narrow targets (or pass --target) and run `dotai sync`.')}`,
      );
    }
  });

program
  .command('audit')
  .description(
    'Analyze context budgets and check rules/skills against platform limits and best practices',
  )
  .option(
    '-t, --target <targets>',
    `Comma-separated targets (${SUPPORTED_TARGETS.join(',')})`,
  )
  .option('-g, --global', 'Audit global user configs (~/.dotai/ -> ~/...)', false)
  .option(
    '--strict',
    'Exit with code 1 on errors or warnings (info hints do not fail --strict)',
    false,
  )
  .option('--fix', 'Automatically apply safe fixes (strip hidden Unicode, add .env to .dotai/ignore)', false)
  .option('--mcp-tokens', 'Probe active MCP servers (tools/list) to measure live tool-schema token tax', false)
  .option('--probe-timeout <ms>', 'Timeout per MCP probe in milliseconds (500-30000)')
  .option('--json', 'Output audit results as JSON', false)
  .option(
    '--github',
    'Also print GitHub Actions annotations and append a job summary (for CI)',
    false,
  )
  .option('-d, --dir <path>', 'Root directory override')
  .action(
    async (opts: {
      target?: string;
      global: boolean;
      strict: boolean;
      fix: boolean;
      mcpTokens: boolean;
      probeTimeout?: string;
      json: boolean;
      github: boolean;
      dir?: string;
    }) => {
      if (opts.json && opts.github) {
        throw new Error('Use either --json or --github, not both.');
      }
      let probeTimeoutMs: number | undefined;
      if (opts.probeTimeout !== undefined) {
        const parsed = Number(opts.probeTimeout);
        if (!Number.isFinite(parsed) || parsed <= 0) {
          throw new Error(`Invalid --probe-timeout value "${opts.probeTimeout}".`);
        }
        probeTimeoutMs = parsed;
      }
      const { rootDir, scope } = resolveRootDir(opts);
      const targets = parseTargetsOption(opts.target, scope);
      const result = await runAudit({
        rootDir,
        targets,
        scope,
        fix: opts.fix,
        mcpTokens: opts.mcpTokens,
        probeTimeoutMs,
      });

      const failed = opts.strict
        ? result.summary.errors > 0 || result.summary.warnings > 0
        : result.summary.errors > 0;

      if (opts.json) {
        console.log(JSON.stringify(result, null, 2));
        if (failed) {
          process.exitCode = 1;
        }
        return;
      }

      if (result.fixesApplied.length > 0) {
        console.log(pc.bold('Applied Fixes'));
        for (const fixMsg of result.fixesApplied) {
          console.log(`  ${pc.green('+ fixed')}  ${printable(fixMsg)}`);
        }
        console.log('');
      }

      console.log(pc.bold('Context Budget by Target'));
      console.log('');

      const rows = result.budgets.map((b) => ({
        target: b.target,
        files: String(b.files),
        lines: String(b.lines),
        bytes: b.bytes.toLocaleString('en-US'),
        tokens: `~${b.estimatedTokens.toLocaleString('en-US')}`,
      }));

      const headers = {
        target: 'Target',
        files: 'Files',
        lines: 'Lines',
        bytes: 'Bytes',
        tokens: 'Est. Tokens',
      };

      const widths = {
        target: Math.max(
          headers.target.length,
          ...rows.map((r) => r.target.length),
        ),
        files: Math.max(
          headers.files.length,
          ...rows.map((r) => r.files.length),
        ),
        lines: Math.max(
          headers.lines.length,
          ...rows.map((r) => r.lines.length),
        ),
        bytes: Math.max(
          headers.bytes.length,
          ...rows.map((r) => r.bytes.length),
        ),
        tokens: Math.max(
          headers.tokens.length,
          ...rows.map((r) => r.tokens.length),
        ),
      };

      const headerLine = [
        headers.target.padEnd(widths.target),
        headers.files.padStart(widths.files),
        headers.lines.padStart(widths.lines),
        headers.bytes.padStart(widths.bytes),
        headers.tokens.padStart(widths.tokens),
      ].join('  ');

      const separatorLine = [
        '-'.repeat(widths.target),
        '-'.repeat(widths.files),
        '-'.repeat(widths.lines),
        '-'.repeat(widths.bytes),
        '-'.repeat(widths.tokens),
      ].join('  ');

      console.log(pc.dim(headerLine));
      console.log(pc.dim(separatorLine));

      for (const row of rows) {
        const line = [
          pc.cyan(row.target.padEnd(widths.target)),
          row.files.padStart(widths.files),
          row.lines.padStart(widths.lines),
          row.bytes.padStart(widths.bytes),
          row.tokens.padStart(widths.tokens),
        ].join('  ');
        console.log(line);
      }

      console.log('');

      if (result.mcpProbe) {
        console.log(pc.bold('MCP Token Tax (tools/list)'));
        console.log('');
        if (result.mcpProbe.servers.length === 0) {
          console.log(pc.dim('No active MCP servers to probe.'));
        } else {
          for (const srv of result.mcpProbe.servers) {
            const statusText =
              srv.status === 'ok'
                ? `${pc.green('ok')}     ${srv.toolCount} tool(s)  ~${srv.estimatedTokens.toLocaleString('en-US')} tok  ${pc.dim(`(${srv.durationMs}ms)`)}`
                : `${pc.yellow(srv.status.padEnd(6))} ${printable(srv.error ?? '')}`;
            console.log(`  ${pc.cyan(printable(srv.server).padEnd(16))} ${statusText}`);
          }
          console.log(
            `\nTotal MCP overhead: ${pc.bold(String(result.mcpProbe.totalTools))} tool(s), ~${pc.bold(result.mcpProbe.totalEstimatedTokens.toLocaleString('en-US'))} pre-prompt token(s)`,
          );
        }
        console.log('');
      }

      if (result.findings.length === 0) {
        console.log(pc.green('No issues found.'));
      } else {
        console.log(pc.bold('Findings'));
        for (const finding of result.findings) {
          const badge =
            finding.severity === 'error'
              ? pc.red('error')
              : finding.severity === 'warn'
                ? pc.yellow('warn ')
                : pc.cyan('info ');
          const targetSuffix = finding.target
            ? ` ${pc.dim(`[${finding.target}]`)}`
            : '';
          console.log(
            `  ${badge}  ${pc.dim(finding.code)}  ${pc.bold(printable(finding.file))}${targetSuffix}`,
          );
          console.log(`         ${printable(finding.message)}`);
        }
        console.log('');
      }

      const { errors, warnings, infos } = result.summary;
      const scoreColor =
        result.score >= 85 ? pc.green : result.score >= 60 ? pc.yellow : pc.red;
      console.log(`Health Score: ${scoreColor(`${result.score}/100`)}`);
      const summaryText = `Summary: ${errors} error(s), ${warnings} warning(s), ${infos} info(s)`;
      if (errors > 0) {
        console.log(pc.red(summaryText));
      } else if (warnings > 0) {
        console.log(pc.yellow(summaryText));
      } else {
        console.log(pc.green(summaryText));
      }

      if (opts.github) {
        await emitGithubAuditOutput(result, {
          rootDir,
          env: process.env,
          log: (line) => console.log(line),
        });
      }

      if (failed) {
        process.exitCode = 1;
      }
    },
  );

program
  .command('lock')
  .description(
    'Create or verify .dotai/lock.json integrity hashes for MCP servers and skills',
  )
  .option('-g, --global', 'Lock global ~/.dotai/ configs', false)
  .option('--check', 'Verify lockfile integrity without updating it', false)
  .option('-d, --dir <path>', 'Root directory override')
  .action(
    async (opts: { global: boolean; check: boolean; dir?: string }) => {
      const { rootDir, scope } = resolveRootDir(opts);
      const result = await runLock({ rootDir, check: opts.check, scope });

      if (opts.check) {
        if (!result.existed) {
          console.log(
            pc.yellow(
              `No ${result.lockPath} found yet. Run \`dotai lock\` to create an integrity lockfile.`,
            ),
          );
          process.exitCode = 1;
          return;
        }
        if (result.drift.length === 0) {
          console.log(
            pc.green(
              `Lockfile verified (${result.trackedServers} MCP server(s), ${result.trackedSkills} skill file(s)).`,
            ),
          );
          return;
        }
        console.error(
          pc.red(
            `Lockfile drift detected (${result.drift.length} change(s) since ${result.lockPath}):`,
          ),
        );
        for (const d of result.drift) {
          console.error(`  ${pc.red('x')} [${d.kind}] ${pc.bold(printable(d.id))} (${d.change})`);
        }
        process.exitCode = 1;
        return;
      }

      console.log(
        `${pc.green('+ locked')}  ${result.lockPath} (${result.trackedServers} MCP server(s), ${result.trackedSkills} skill file(s))`,
      );
    },
  );

program
  .command('ui')
  .description(
    'Launch a local visual web dashboard to inspect, audit, migrate, and sync configs',
  )
  .option('-p, --port <number>', 'Port to listen on (default: 4317)')
  .option('-g, --global', 'Default to global user configs (~/.dotai/)', false)
  .option('--no-open', 'Do not open the browser automatically')
  .option('-d, --dir <path>', 'Project root directory override')
  .action(
    async (opts: {
      port?: string;
      global: boolean;
      open: boolean;
      dir?: string;
    }) => {
      let port: number | undefined;
      if (opts.port !== undefined) {
        if (!/^\d+$/.test(opts.port.trim())) {
          throw new Error(`Invalid --port value "${opts.port}".`);
        }
        const parsed = Number(opts.port.trim());
        if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
          throw new Error(`Invalid --port value "${opts.port}".`);
        }
        port = parsed;
      }

      const defaultScope: SyncScope = opts.global ? 'global' : 'project';
      const projectDir = opts.dir ?? process.cwd();
      const handle = await startUiServer({
        projectDir,
        defaultScope,
        port,
        open: opts.open,
        version: '0.15.5',
      });

      console.log(
        `${pc.cyan('dotai UI running at')} ${pc.bold(handle.url)} ${pc.dim(`(default scope: ${defaultScope})`)}`,
      );
      console.log(pc.dim('Press Ctrl+C to stop.'));

      const shutdown = async () => {
        await handle.close();
        process.exit(0);
      };
      process.once('SIGINT', () => {
        void shutdown();
      });
      process.once('SIGTERM', () => {
        void shutdown();
      });
    },
  );

program.parseAsync(process.argv).catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`${pc.red('Error:')} ${printableLines(redactSecretsInText(message))}`);
  process.exitCode = 1;
});
