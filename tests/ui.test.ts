import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { startUiServer, type UiServerHandle } from '../src/commands/ui.js';
import type { DotaiDashboardState } from '../src/core/detect.js';

const tempDirs: string[] = [];
const activeServers: UiServerHandle[] = [];

async function makeTempPair(): Promise<{ projectDir: string; globalDir: string }> {
  const projectDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dotai-ui-proj-'));
  const globalDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dotai-ui-glob-'));
  tempDirs.push(projectDir, globalDir);
  return { projectDir, globalDir };
}

afterEach(async () => {
  for (const srv of activeServers.splice(0)) {
    await srv.close();
  }
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('dotai ui server & 1-click migration', () => {
  it('serves dashboard HTML, enforces CSRF on POST, redacts secrets, and performs global migration', async () => {
    const { projectDir, globalDir } = await makeTempPair();

    // Populate isolated fake Antigravity global config (never touching real $HOME)
    await fs.mkdir(path.join(globalDir, '.gemini', 'config', 'skills', 'code-review'), {
      recursive: true,
    });
    await fs.mkdir(path.join(globalDir, '.gemini', 'antigravity'), {
      recursive: true,
    });
    await fs.writeFile(
      path.join(globalDir, '.gemini', 'GEMINI.md'),
      '# Global Rules\n\n- Always write clean TypeScript.\n',
      'utf8',
    );
    await fs.writeFile(
      path.join(globalDir, '.gemini', 'config', 'skills', 'code-review', 'SKILL.md'),
      '---\nname: code-review\ndescription: Review diffs carefully\n---\n\n- Verify tests.\n',
      'utf8',
    );
    const fakeSecret = 'ghp_test1234567890abcdefghijklmnop';
    await fs.writeFile(
      path.join(globalDir, '.gemini', 'antigravity', 'mcp_config.json'),
      JSON.stringify({
        mcpServers: {
          github: {
            command: 'npx',
            args: ['-y', '@modelcontextprotocol/server-github'],
            env: {
              GITHUB_TOKEN: fakeSecret,
            },
          },
        },
      }),
      'utf8',
    );

    const server = await startUiServer({
      projectDir,
      globalDir,
      port: 0,
      defaultScope: 'global',
      open: false,
      version: '0.7.0',
    });
    activeServers.push(server);

    const htmlRes = await fetch(`${server.url}/`);
    expect(htmlRes.status).toBe(200);
    const html = await htmlRes.text();
    expect(html).toContain('dotai');
    expect(html).toContain('Safe Sync');

    // Unauthorized POST without CSRF token must return 403
    const unauthRes = await fetch(`${server.url}/api/init`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scope: 'project' }),
    });
    expect(unauthRes.status).toBe(403);

    // Inspect initial global state: Antigravity detected
    const state1Res = await fetch(`${server.url}/api/state?scope=global`);
    expect(state1Res.status).toBe(200);
    const state1 = (await state1Res.json()) as DotaiDashboardState;
    expect(state1.initialized).toBe(false);
    const ag = state1.tools.find((t) => t.target === 'antigravity');
    expect(ag?.detected).toBe(true);
    expect(ag?.ruleCount).toBe(1);
    expect(ag?.skillCount).toBe(1);
    expect(ag?.mcpCount).toBe(1);

    // Attempt 1-click migration Antigravity -> Claude: blocked by Safe Sync due to raw secret
    const blockedMig = await fetch(`${server.url}/api/migrate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Dotai-Token': server.csrfToken,
      },
      body: JSON.stringify({
        scope: 'global',
        from: 'antigravity',
        to: ['claude'],
        onConflict: 'skip',
      }),
    });
    expect(blockedMig.status).toBe(409);
    const blockedPayload = (await blockedMig.json()) as { error: string; sync: { blockedBySecrets: boolean } };
    expect(blockedPayload.sync.blockedBySecrets).toBe(true);

    // State response after import must NEVER expose raw secret
    const state2Res = await fetch(`${server.url}/api/state?scope=global`);
    const state2Text = await state2Res.text();
    expect(state2Text).not.toContain(fakeSecret);
    const state2 = JSON.parse(state2Text) as DotaiDashboardState;
    expect(state2.initialized).toBe(true);
    expect(state2.sync.blockedBySecrets).toBe(true);
    expect(state2.audit.score).toBeLessThan(100);

    // Replace hardcoded secret in ~/.dotai/mcp.json with ${GITHUB_TOKEN} and migrate again
    await fs.writeFile(
      path.join(globalDir, '.dotai', 'mcp.json'),
      JSON.stringify({
        servers: {
          github: {
            command: 'npx',
            args: ['-y', '@modelcontextprotocol/server-github'],
            env: { GITHUB_TOKEN: '${GITHUB_TOKEN}' },
          },
        },
      }),
      'utf8',
    );

    const okMig = await fetch(`${server.url}/api/migrate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Dotai-Token': server.csrfToken,
      },
      body: JSON.stringify({
        scope: 'global',
        from: 'antigravity',
        to: ['claude'],
        onConflict: 'skip',
      }),
    });
    expect(okMig.status).toBe(200);

    const claudeMd = await fs.readFile(path.join(globalDir, '.claude', 'CLAUDE.md'), 'utf8');
    expect(claudeMd).toContain('Always write clean TypeScript.');
    const claudeSkill = await fs.readFile(
      path.join(globalDir, '.claude', 'skills', 'code-review', 'SKILL.md'),
      'utf8',
    );
    expect(claudeSkill).toContain('Verify tests.');
    const claudeJson = JSON.parse(
      await fs.readFile(path.join(globalDir, '.claude.json'), 'utf8'),
    ) as { mcpServers: Record<string, unknown> };
    expect(claudeJson.mcpServers.github).toBeDefined();

    // Project scope init & diff endpoint
    const initProj = await fetch(`${server.url}/api/init`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Dotai-Token': server.csrfToken,
      },
      body: JSON.stringify({ scope: 'project' }),
    });
    expect(initProj.status).toBe(200);

    const diffRes = await fetch(`${server.url}/api/diff?scope=project&targets=claude`);
    expect(diffRes.status).toBe(200);
    const diffJson = (await diffRes.json()) as { diffs: Array<{ relativePath: string }> };
    expect(diffJson.diffs.some((d) => d.relativePath === 'CLAUDE.md')).toBe(true);

    // Interactive v0.8.0 endpoints: toggle MCP, save rule (+ path traversal rejection), and auto-fix
    const toggleRes = await fetch(`${server.url}/api/mcp/toggle`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Dotai-Token': server.csrfToken,
      },
      body: JSON.stringify({
        scope: 'project',
        serverName: 'filesystem',
        disabled: false,
      }),
    });
    expect(toggleRes.status).toBe(200);
    const stateAfterToggle = (await (
      await fetch(`${server.url}/api/state?scope=project`)
    ).json()) as DotaiDashboardState;
    expect(stateAfterToggle.mcp.servers.filesystem?.disabled).toBeUndefined();

    const traversalRes = await fetch(`${server.url}/api/rule/save`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Dotai-Token': server.csrfToken,
      },
      body: JSON.stringify({
        scope: 'project',
        slug: '../evil',
        content: 'nope',
      }),
    });
    expect(traversalRes.status).toBe(400);

    const saveRuleRes = await fetch(`${server.url}/api/rule/save`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Dotai-Token': server.csrfToken,
      },
      body: JSON.stringify({
        scope: 'project',
        slug: 'general',
        content: `# Updated Standards\n\n- Check hidden\u200B text.\n`,
      }),
    });
    expect(saveRuleRes.status).toBe(200);

    await fs.writeFile(path.join(projectDir, '.env'), 'DEMO=1\n', 'utf8');
    const fixRes = await fetch(`${server.url}/api/fix`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Dotai-Token': server.csrfToken,
      },
      body: JSON.stringify({ scope: 'project' }),
    });
    expect(fixRes.status).toBe(200);
    const fixJson = (await fixRes.json()) as {
      fixesApplied: string[];
      audit: { score: number; findings: Array<{ code: string }> };
    };
    expect(fixJson.fixesApplied.length).toBe(2);
    expect(fixJson.audit.findings.some((f) => f.code === 'hidden-unicode')).toBe(false);
    expect(fixJson.audit.findings.some((f) => f.code === 'ignore-missing-env')).toBe(false);
    // Starter filesystem MCP server was enabled above with unpinned npx args, triggering 1 warn (-10)
    expect(fixJson.audit.findings.some((f) => f.code === 'mcp-unpinned-package')).toBe(true);
    expect(fixJson.audit.score).toBe(90);

    // v0.9.0 endpoints: lockfile integrity guard + live MCP probe
    const mockMcpHttp = http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) {
        chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
      }
      const rpc = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        id?: number;
        method?: string;
      };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (rpc.method === 'initialize') {
        res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: {} }));
      } else {
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              tools: [{ name: 'ping', description: 'Ping', inputSchema: { type: 'object' } }],
            },
          }),
        );
      }
    });
    await new Promise<void>((resolve) => mockMcpHttp.listen(0, '127.0.0.1', resolve));
    const mcpAddr = mockMcpHttp.address();
    if (!mcpAddr || typeof mcpAddr === 'string') throw new Error('Expected port');

    try {
      await fs.writeFile(
        path.join(projectDir, '.dotai', 'mcp.json'),
        JSON.stringify({
          servers: {
            localMock: { url: `http://127.0.0.1:${mcpAddr.port}/mcp` },
          },
        }),
        'utf8',
      );

      const lockRes = await fetch(`${server.url}/api/lock`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Dotai-Token': server.csrfToken,
        },
        body: JSON.stringify({ scope: 'project' }),
      });
      expect(lockRes.status).toBe(200);

      // Tamper MCP after lock -> /api/sync must return 409 blockedByLockDrift
      await fs.writeFile(
        path.join(projectDir, '.dotai', 'mcp.json'),
        JSON.stringify({
          servers: {
            localMock: { url: `http://127.0.0.1:${mcpAddr.port}/tampered` },
          },
        }),
        'utf8',
      );
      const blockedSync = await fetch(`${server.url}/api/sync`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Dotai-Token': server.csrfToken,
        },
        body: JSON.stringify({ scope: 'project', targets: ['claude'] }),
      });
      expect(blockedSync.status).toBe(409);
      const blockedBody = (await blockedSync.json()) as { blockedByLockDrift: boolean };
      expect(blockedBody.blockedByLockDrift).toBe(true);

      // Probe via /api/mcp/probe is refused while lock.json shows drift...
      const probeRes = await fetch(`${server.url}/api/mcp/probe`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Dotai-Token': server.csrfToken,
        },
        body: JSON.stringify({ scope: 'project' }),
      });
      // ...but never starts or contacts MCP servers that changed since the lock was approved
      expect(probeRes.status).toBe(409);

      // Approve lock and sync again -> 200 OK
      await fetch(`${server.url}/api/lock`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Dotai-Token': server.csrfToken,
        },
        body: JSON.stringify({ scope: 'project' }),
      });
      const okSync = await fetch(`${server.url}/api/sync`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Dotai-Token': server.csrfToken,
        },
        body: JSON.stringify({ scope: 'project', targets: ['claude'] }),
      });
      expect(okSync.status).toBe(200);

      const approvedProbe = await fetch(`${server.url}/api/mcp/probe`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Dotai-Token': server.csrfToken,
        },
        body: JSON.stringify({ scope: 'project' }),
      });
      expect(approvedProbe.status).toBe(200);
      const probeBody = (await approvedProbe.json()) as {
        totalTools: number;
        totalEstimatedTokens: number;
      };
      expect(probeBody.totalTools).toBe(1);
      expect(probeBody.totalEstimatedTokens).toBeGreaterThan(0);
    } finally {
      await new Promise<void>((resolve) => mockMcpHttp.close(() => resolve()));
    }
  });
});
