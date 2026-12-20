import { describe, expect, it } from 'vitest';
import { scanMcpSupplyChain } from '../src/core/supply-chain.js';
import { scanHiddenUnicode } from '../src/core/unicode.js';

function codes(command: string, args: string[]): string[] {
  return scanMcpSupplyChain({ servers: { s: { command, args } } }).map((f) => f.code);
}

describe('MCP supply-chain checks', () => {
  it.each(['^1.2.3', '~1.2.3', '>=1.0.0', '1.x', '1', '1.2'])('treats the range %s as unpinned', (range) => {
    expect(codes('npx', ['-y', `@acme/server@${range}`])).toContain('mcp-unpinned-package');
    expect(codes('npx', ['-y', `server@${range}`])).toContain('mcp-unpinned-package');
  });

  it.each(['1.2.3', '1.2.3-beta.1', '0.0.1+build.5'])('accepts the exact version %s', (version) => {
    expect(codes('npx', ['-y', `@acme/server@${version}`])).not.toContain('mcp-unpinned-package');
  });

  it.each([
    ['bash', ['-lc', 'run']],
    ['sh', ['-ec', 'run']],
    ['node', ['-e', 'run()']],
    ['node', ['--eval', 'run()']],
    ['python3', ['-c', 'run()']],
    ['deno', ['eval', 'run()']],
  ])('flags %s %j as running inline code', (command, args) => {
    expect(codes(command, args)).toContain('mcp-dangerous-shell');
  });

  it('does not flag a normal node server', () => {
    expect(codes('node', ['server.js', '--port', '3000'])).not.toContain('mcp-dangerous-shell');
  });
});

describe('hidden Unicode', () => {
  it.each([
    ['a variation selector supplement character', 'Hi\u{E0101}there'],
    ['an invisible operator', 'f\u2061(x)'],
  ])('detects %s', (_label, text) => {
    expect(scanHiddenUnicode(text).length).toBe(1);
  });

  it('keeps ordinary emoji variation selectors', () => {
    expect(scanHiddenUnicode('Ready ✔\uFE0F')).toEqual([]);
  });
});

describe('no false alarms for ordinary shell options', () => {
  it.each([
    ['pwsh', ['-NonInteractive', '-File', 'server.ps1']],
    ['powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'server.ps1']],
    ['bash', ['server.sh', '--verbose']],
  ])('does not flag %s %j', (command, args) => {
    expect(codes(command, args)).not.toContain('mcp-dangerous-shell');
  });
});

describe('combined shell flags are not bypassed', () => {
  it.each([
    ['bash', ['-Ec', 'run']],
    ['bash', ['-abefhc', 'run']],
    ['dash', ['-ec', 'run']],
    ['ksh', ['-c', 'run']],
    ['/bin/sh', ['-xc', 'run']],
  ])('flags %s %j', (command, args) => {
    expect(codes(command, args)).toContain('mcp-dangerous-shell');
  });
});
