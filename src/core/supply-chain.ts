import path from 'node:path';
import { isHttpMcpServer, type McpConfig } from '../types.js';
import { redactSecretsInText } from './secrets.js';

export interface SupplyChainFinding {
  server: string;
  code: 'mcp-unpinned-package' | 'mcp-dangerous-shell';
  severity: 'warn';
  location: string;
  message: string;
}

const SHELL_COMMANDS = new Set([
  'sh',
  'bash',
  'zsh',
  'dash',
  'ksh',
  'ash',
  'cmd',
  'cmd.exe',
  'powershell',
  'powershell.exe',
  'pwsh',
  'pwsh.exe',
]);

const SHELL_EXEC_FLAGS = new Set([
  '-c',
  '/c',
  '-command',
  '-encodedcommand',
  '-enc',
]);

/** Interpreters that run code passed inline on the command line. */
const INLINE_CODE_FLAGS: Record<string, Set<string>> = {
  node: new Set(['-e', '--eval', '-p', '--print']),
  'node.exe': new Set(['-e', '--eval', '-p', '--print']),
  python: new Set(['-c']),
  python3: new Set(['-c']),
  'python.exe': new Set(['-c']),
  deno: new Set(['eval']),
  bun: new Set(['-e', '--eval']),
  ruby: new Set(['-e']),
  perl: new Set(['-e', '-E']),
};

/** `node --eval=code`, `python3.12 -c code`, `/usr/bin/python3.11.exe -c`... */
function isInlineCodeFlag(baseCmd: string, arg: string): boolean {
  const interpreter = baseCmd.replace(/\.exe$/, '').replace(/^(python\d?)(?:\.\d+)+$/, '$1');
  const flags = INLINE_CODE_FLAGS[interpreter] ?? INLINE_CODE_FLAGS[baseCmd];
  if (!flags) return false;
  const lower = arg.toLowerCase();
  return flags.has(lower) || (lower.startsWith('--') && flags.has(lower.split('=')[0]!));
}

const POSIX_SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'ash']);

/**
 * `-c`, `/c`, `-Command`... and, for POSIX shells only, combined short flags
 * such as `-lc` or `-ec` (PowerShell's `-NonInteractive` must not match).
 */
function isShellExecFlag(baseCmd: string, arg: string): boolean {
  const lower = arg.toLowerCase();
  if (SHELL_EXEC_FLAGS.has(lower)) return true;
  return POSIX_SHELLS.has(baseCmd) && /^-[a-z]*c[a-z]*$/i.test(arg);
}

const DANGEROUS_ARG_PATTERN =
  /\beval\s+|\b(?:curl|wget)\b[^|]*\|\s*(?:sh|bash)\b/i;

const NODE_RUNNERS = new Set(['npx', 'npx.cmd', 'pnpx', 'bunx']);
const UV_RUNNERS = new Set(['uvx', 'uvx.exe']);

const FLOATING_TAGS = new Set([
  '',
  'latest',
  'next',
  'canary',
  'beta',
  'alpha',
  '*',
]);

function normalizeCommandBase(command: string): string {
  const normalized = command.replace(/\\/g, '/');
  return path.posix.basename(normalized).toLowerCase();
}

function isLocalPathSpec(spec: string): boolean {
  return (
    spec === '.' ||
    spec.startsWith('./') ||
    spec.startsWith('../') ||
    spec.startsWith('/') ||
    spec.startsWith('.\\') ||
    spec.startsWith('..\\') ||
    /^[A-Za-z]:[\\/]/.test(spec)
  );
}

function extractNodePackageSpec(args: string[]): { spec: string; index: number } | null {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? '';
    if (!arg) continue;

    if (arg === '-p' || arg === '--package') {
      const next = args[i + 1];
      if (next && !next.startsWith('-')) {
        return { spec: next, index: i + 1 };
      }
      i += 1;
      continue;
    }

    if (arg.startsWith('--package=')) {
      const pkg = arg.slice('--package='.length);
      if (pkg) return { spec: pkg, index: i };
      continue;
    }

    if (arg.startsWith('-')) {
      continue;
    }

    return { spec: arg, index: i };
  }
  return null;
}

/** Only an exact semver is pinned: ranges (^1.2.3, ~1.2, >=1, 1.x) float. */
const EXACT_SEMVER = /^\d+\.\d+\.\d+(?:-[0-9a-z.-]+)?(?:\+[0-9a-z.-]+)?$/i;

/** `@scope/name@^1.2` -> `@scope/name`, `name@latest` -> `name`. */
function packageName(spec: string): string {
  const atIdx = spec.startsWith('@') ? spec.indexOf('@', spec.indexOf('/') + 1) : spec.indexOf('@');
  return atIdx > 0 ? spec.slice(0, atIdx) : spec;
}

function isPinnedNpmPackage(spec: string): boolean {
  const atIdx = spec.startsWith('@') ? spec.indexOf('@', spec.indexOf('/') + 1) : spec.indexOf('@');
  if (atIdx <= 0) return false;
  const version = spec.slice(atIdx + 1).trim();
  return !FLOATING_TAGS.has(version.toLowerCase()) && EXACT_SEMVER.test(version);
}

function extractUvxPackageSpec(args: string[]): { spec: string; index: number } | null {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? '';
    if (!arg) continue;
    if (arg === '--from' && args[i + 1]) {
      return { spec: args[i + 1]!, index: i + 1 };
    }
    if (arg.startsWith('--from=')) {
      return { spec: arg.slice('--from='.length), index: i };
    }
    if (arg.startsWith('-')) continue;
    return { spec: arg, index: i };
  }
  return null;
}

function isPinnedPythonPackage(spec: string): boolean {
  if (/@latest$/i.test(spec)) return false;
  const eqIdx = spec.indexOf('==');
  if (eqIdx !== -1) {
    return /^\s*\d[^*]*$/.test(spec.slice(eqIdx + 2)); // ==1.* floats
  }
  const atIdx = spec.indexOf('@');
  if (atIdx !== -1) {
    return /\d/.test(spec.slice(atIdx + 1));
  }
  return false;
}

export function scanMcpSupplyChain(
  mcp: McpConfig,
  options?: { includeDisabled?: boolean },
): SupplyChainFinding[] {
  const includeDisabled = options?.includeDisabled ?? false;
  const findings: SupplyChainFinding[] = [];

  for (const [serverName, server] of Object.entries(mcp.servers)) {
    if (!includeDisabled && server.disabled) {
      continue;
    }
    if (isHttpMcpServer(server)) {
      continue;
    }

    const baseCmd = normalizeCommandBase(server.command);
    const hasShellExecFlag = SHELL_COMMANDS.has(baseCmd)
      ? server.args.some((arg) => isShellExecFlag(baseCmd, arg))
      : server.args.some((arg) => isInlineCodeFlag(baseCmd, arg));
    const dangerousArgIdx = server.args.findIndex((arg) =>
      DANGEROUS_ARG_PATTERN.test(arg),
    );

    if (hasShellExecFlag || dangerousArgIdx !== -1) {
      findings.push({
        server: serverName,
        code: 'mcp-dangerous-shell',
        severity: 'warn',
        location: dangerousArgIdx !== -1 ? `args[${dangerousArgIdx}]` : 'command',
        message: `Server "${serverName}" runs inline code through a shell or interpreter ("${redactSecretsInText(`${server.command} ${server.args.join(' ')}`)}"). Prefer invoking the MCP executable or script file directly.`,
      });
    }

    if (NODE_RUNNERS.has(baseCmd)) {
      const pkg = extractNodePackageSpec(server.args);
      if (pkg && !isLocalPathSpec(pkg.spec) && !isPinnedNpmPackage(pkg.spec)) {
        findings.push({
          server: serverName,
          code: 'mcp-unpinned-package',
          severity: 'warn',
          location: `args[${pkg.index}]`,
          message: `Server "${serverName}" runs unpinned package "${redactSecretsInText(pkg.spec)}" via ${baseCmd}. Pin a concrete version (e.g. "${redactSecretsInText(packageName(pkg.spec))}@1.2.3") to prevent supply-chain rug pulls.`,
        });
      }
    } else if (UV_RUNNERS.has(baseCmd)) {
      const pkg = extractUvxPackageSpec(server.args);
      if (pkg && !isLocalPathSpec(pkg.spec) && !isPinnedPythonPackage(pkg.spec)) {
        findings.push({
          server: serverName,
          code: 'mcp-unpinned-package',
          severity: 'warn',
          location: `args[${pkg.index}]`,
          message: `Server "${serverName}" runs unpinned Python package "${redactSecretsInText(pkg.spec)}" via ${baseCmd}. Pin a version (e.g. "${redactSecretsInText(pkg.spec)}==1.2.3") to prevent supply-chain rug pulls.`,
        });
      }
    }
  }

  return findings;
}
