import http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { probeMcpServers } from '../src/core/mcp-probe.js';
import type { McpConfig } from '../src/types.js';

const serversToClose: http.Server[] = [];

afterEach(async () => {
  for (const srv of serversToClose.splice(0)) {
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
});

function makeNewlineMcpScript(toolCount: number): string {
  return `
let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  const lines = buf.split('\\n');
  buf = lines.pop() || '';
  for (const line of lines) {
    if (!line.trim()) continue;
    const msg = JSON.parse(line);
    if (msg.method === 'initialize') {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2024-11-05', capabilities: {}, serverInfo: { name: 'mock', version: '1.0.0' } } }) + '\\n');
    } else if (msg.method === 'tools/list') {
      const tools = Array.from({ length: ${toolCount} }, (_, i) => ({
        name: 'tool_' + i,
        description: 'Sample tool description #' + i,
        inputSchema: { type: 'object', properties: { query: { type: 'string' } } }
      }));
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools } }) + '\\n');
    }
  }
});
`;
}

function makeFramedMcpScript(toolCount: number): string {
  return `
let buf = '';
function send(obj) {
  const body = JSON.stringify(obj);
  process.stdout.write('Content-Length: ' + Buffer.byteLength(body, 'utf8') + '\\r\\n\\r\\n' + body);
}
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  const lines = buf.split('\\n');
  buf = lines.pop() || '';
  for (const line of lines) {
    if (!line.trim()) continue;
    const msg = JSON.parse(line);
    if (msg.method === 'initialize') {
      send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2024-11-05', capabilities: {} } });
    } else if (msg.method === 'tools/list') {
      const tools = Array.from({ length: ${toolCount} }, (_, i) => ({
        name: 'framed_tool_' + i,
        description: 'Framed description #' + i,
        inputSchema: { type: 'object', properties: {} }
      }));
      send({ jsonrpc: '2.0', id: msg.id, result: { tools } });
    }
  }
});
`;
}

describe('MCP Token Tax probe (tools/list)', () => {
  it('measures stdio (newline and Content-Length) + HTTP MCP servers, skips disabled, and warns past >40 tools', async () => {
    const httpServer = http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) {
        chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
      }
      const rpc = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        id?: number;
        method?: string;
      };
      res.setHeader('mcp-session-id', 'test-session-1');
      if (rpc.method === 'initialize') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { capabilities: {} } }));
        return;
      }
      if (rpc.method === 'tools/list') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              tools: [
                { name: 'http_search', description: 'Search docs', inputSchema: { type: 'object' } },
              ],
            },
          }),
        );
        return;
      }
      res.writeHead(400).end();
    });

    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    serversToClose.push(httpServer);
    const addr = httpServer.address();
    if (!addr || typeof addr === 'string') throw new Error('Expected TCP port');

    const mcp: McpConfig = {
      servers: {
        stdioNewline: {
          command: process.execPath,
          args: ['-e', makeNewlineMcpScript(2)],
        },
        stdioFramed: {
          command: process.execPath,
          args: ['-e', makeFramedMcpScript(41)],
        },
        localHttp: {
          url: `http://127.0.0.1:${addr.port}/mcp`,
        },
        disabledMock: {
          command: process.execPath,
          args: ['-e', makeNewlineMcpScript(5)],
          disabled: true,
        },
      },
    };

    const report = await probeMcpServers(mcp, { timeoutMs: 5000 });
    expect(report.servers.map((s) => `${s.server}:${s.status}:${s.toolCount}`)).toEqual([
      'localHttp:ok:1',
      'stdioFramed:ok:41',
      'stdioNewline:ok:2',
    ]);
    expect(report.totalTools).toBe(44);
    expect(report.totalEstimatedTokens).toBeGreaterThan(0);
    expect(report.warnings.some((w) => w.code === 'mcp-tool-count')).toBe(true);
  });

  it('enforces timeout cleanly on hanging MCP servers without leaking processes', async () => {
    const mcp: McpConfig = {
      servers: {
        hangingServer: {
          command: process.execPath,
          args: ['-e', 'setTimeout(() => {}, 60000);'],
        },
      },
    };

    const started = Date.now();
    const report = await probeMcpServers(mcp, { timeoutMs: 500 });
    const elapsed = Date.now() - started;

    expect(elapsed).toBeLessThan(4000);
    expect(report.servers).toHaveLength(1);
    expect(report.servers[0]?.status).toBe('timeout');
    expect(report.totalTools).toBe(0);
  });
});
