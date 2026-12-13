import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runAudit } from '../src/commands/audit.js';
import { runInit } from '../src/commands/init.js';
import { runSync } from '../src/commands/sync.js';
import {
  isEnvReference,
  maskSecretValue,
  redactMcpConfig,
  scanMcpSecrets,
} from '../src/core/secrets.js';
import type { McpConfig } from '../src/types.js';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dotai-secrets-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('MCP secret scanner & Safe Sync', () => {
  it('recognizes env references and placeholders safely without false positives', () => {
    expect(isEnvReference('${GITHUB_TOKEN}')).toBe(true);
    expect(isEnvReference('$OPENAI_API_KEY')).toBe(true);
    expect(isEnvReference('Bearer ${MY_API_TOKEN}')).toBe(true);
    expect(isEnvReference('process.env.API_KEY')).toBe(true);
    expect(isEnvReference('<YOUR_TOKEN>')).toBe(true);
    expect(isEnvReference('YOUR_API_KEY_HERE')).toBe(true);
    expect(isEnvReference('xxxxxxxxxxxx')).toBe(true);

    expect(isEnvReference('ghp_1234567890abcdefghij123456')).toBe(false);
    expect(maskSecretValue('short')).toBe('****');
    expect(maskSecretValue('ghp_1234567890abcdefghij123456')).toBe('ghp_****3456');
  });

  it('detects provider tokens, auth headers, sensitive keys, and URL credentials while masking previews', () => {
    const rawGitHub = 'ghp_AbCdEfGhIjKlMnOpQrStUvWxYz123456';
    const rawOpenAi = 'sk-proj-abcdefghijklmnopqrstuvwxyz123456';
    const rawBearer = 'Bearer tok_live_secret_credential_1234567890';

    const mcp: McpConfig = {
      servers: {
        github: {
          command: 'npx',
          args: ['-y', '@modelcontextprotocol/server-github', `--token=${rawGitHub}`],
          env: {
            GITHUB_TOKEN: rawGitHub,
            SAFE_VAR: '${GITHUB_TOKEN}',
            LOG_LEVEL: 'debug',
          },
        },
        remoteApi: {
          url: 'https://alice:supersecretpassword@api.example.com/mcp?api_key=my_long_query_secret_value',
          headers: {
            Authorization: rawBearer,
            'X-Custom-Key': rawOpenAi,
          },
        },
      },
    };

    const findings = scanMcpSecrets(mcp);
    expect(findings.length).toBeGreaterThanOrEqual(5);
    expect(findings.some((f) => f.server === 'github' && f.rule === 'github-token')).toBe(true);
    expect(findings.some((f) => f.server === 'remoteApi' && f.rule === 'auth-header')).toBe(true);
    expect(findings.some((f) => f.server === 'remoteApi' && f.rule === 'url-credential')).toBe(true);
    expect(findings.some((f) => f.server === 'remoteApi' && f.rule === 'url-query-secret')).toBe(true);
    expect(findings.some((f) => f.server === 'remoteApi' && f.rule === 'api-key-prefix')).toBe(true);

    // Previews must never expose full secrets
    const serialized = JSON.stringify(findings);
    expect(serialized).not.toContain(rawGitHub);
    expect(serialized).not.toContain(rawOpenAi);
    expect(serialized).not.toContain('supersecretpassword');
    expect(serialized).not.toContain('tok_live_secret_credential_1234567890');

    const redacted = redactMcpConfig(mcp);
    const redactedJson = JSON.stringify(redacted);
    expect(redactedJson).not.toContain(rawGitHub);
    expect(redactedJson).not.toContain(rawOpenAi);
    expect(redactedJson).not.toContain('supersecretpassword');
    expect(redactedJson).toContain('${GITHUB_TOKEN}');
  });

  it('blocks sync writes when active MCP servers contain secrets unless allowSecrets is true', async () => {
    const dir = await makeTempDir();
    await runInit({ rootDir: dir });

    const mcpPath = path.join(dir, '.dotai', 'mcp.json');
    await fs.writeFile(
      mcpPath,
      JSON.stringify(
        {
          servers: {
            github: {
              command: 'npx',
              args: ['-y', '@modelcontextprotocol/server-github'],
              env: {
                GITHUB_PERSONAL_ACCESS_TOKEN: 'ghp_1234567890abcdefghij1234567890',
              },
            },
          },
        },
        null,
        2,
      ),
      'utf8',
    );

    const auditRes = await runAudit({ rootDir: dir, targets: ['claude'] });
    expect(auditRes.findings.some((f) => f.code === 'mcp-hardcoded-secret' && f.severity === 'error')).toBe(true);
    expect(auditRes.score).toBeLessThanOrEqual(75);

    const blockedSync = await runSync({ rootDir: dir, targets: ['claude'] });
    expect(blockedSync.blockedBySecrets).toBe(true);
    expect(blockedSync.files).toEqual([]);
    await expect(fs.access(path.join(dir, 'CLAUDE.md'))).rejects.toThrow();

    const forcedSync = await runSync({
      rootDir: dir,
      targets: ['claude'],
      allowSecrets: true,
    });
    expect(forcedSync.blockedBySecrets).toBe(false);
    expect(forcedSync.secretFindings).toHaveLength(1);
    await expect(fs.access(path.join(dir, '.mcp.json'))).resolves.toBeUndefined();
  });

  it('skips disabled servers during sync blocking while still reporting them in audit', async () => {
    const dir = await makeTempDir();
    await runInit({ rootDir: dir });

    await fs.writeFile(
      path.join(dir, '.dotai', 'mcp.json'),
      JSON.stringify(
        {
          servers: {
            disabledSrv: {
              command: 'npx',
              args: ['-y', 'some-mcp'],
              disabled: true,
              env: {
                API_SECRET_KEY: 'super_secret_disabled_token_value',
              },
            },
          },
        },
        null,
        2,
      ),
      'utf8',
    );

    const auditRes = await runAudit({ rootDir: dir, targets: ['claude'] });
    expect(auditRes.findings.some((f) => f.code === 'mcp-hardcoded-secret')).toBe(true);

    const syncRes = await runSync({ rootDir: dir, targets: ['claude'] });
    expect(syncRes.blockedBySecrets).toBe(false);
    await expect(fs.access(path.join(dir, 'CLAUDE.md'))).resolves.toBeUndefined();
  });
});
