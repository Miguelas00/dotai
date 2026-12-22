import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fsSync from 'node:fs';
import path from 'node:path';
import { redactSecretsInText } from './secrets.js';
import {
  isHttpMcpServer,
  type McpConfig,
  type McpHttpServer,
  type McpStdioServer,
} from '../types.js';

export interface McpProbeOptions {
  timeoutMs?: number;
  includeDisabled?: boolean;
  cwd?: string;
}

export interface McpProbeServerResult {
  server: string;
  transport: 'stdio' | 'http';
  status: 'ok' | 'timeout' | 'error' | 'skipped';
  toolCount: number;
  schemaBytes: number;
  estimatedTokens: number;
  toolNames: string[];
  durationMs: number;
  error?: string;
}

export interface McpTokenTaxWarning {
  code: 'mcp-tool-count' | 'mcp-token-tax';
  message: string;
}

export interface McpTokenTaxReport {
  probedAt: string;
  totalTools: number;
  totalSchemaBytes: number;
  totalEstimatedTokens: number;
  servers: McpProbeServerResult[];
  warnings: McpTokenTaxWarning[];
}

const DEFAULT_PROBE_TIMEOUT_MS = 5000;
const MIN_PROBE_TIMEOUT_MS = 500;
const MAX_PROBE_TIMEOUT_MS = 30000;
const MAX_BUFFER_BYTES = 4 * 1024 * 1024;
const MCP_TOOL_COUNT_THRESHOLD = 40;
const MCP_TOKEN_TAX_THRESHOLD = 10000;

interface JsonRpcResponse {
  id?: unknown;
  result?: { tools?: unknown[] };
  error?: { message?: string; code?: number };
}

function clampTimeout(timeoutMs: number | undefined): number {
  if (timeoutMs === undefined || !Number.isFinite(timeoutMs)) {
    return DEFAULT_PROBE_TIMEOUT_MS;
  }
  return Math.max(
    MIN_PROBE_TIMEOUT_MS,
    Math.min(MAX_PROBE_TIMEOUT_MS, Math.round(timeoutMs)),
  );
}

function resolveEnvPlaceholders(value: string): string {
  return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_m, varName: string) => {
    return process.env[varName] ?? '';
  });
}

function summarizeTools(
  rawTools: unknown[],
): { toolCount: number; schemaBytes: number; estimatedTokens: number; toolNames: string[] } {
  const toolNames: string[] = [];
  for (const item of rawTools) {
    if (item && typeof item === 'object' && 'name' in item) {
      const nameVal = (item as { name?: unknown }).name;
      if (typeof nameVal === 'string' && nameVal.length > 0) {
        toolNames.push(nameVal);
      }
    }
  }
  const serialized = JSON.stringify(rawTools);
  const schemaBytes = Buffer.byteLength(serialized, 'utf8');
  return {
    toolCount: rawTools.length,
    schemaBytes,
    estimatedTokens: Math.ceil(schemaBytes / 4),
    toolNames,
  };
}

function sanitizeErrorMessage(err: unknown): string {
  // Servers control this text (up to 4 MiB): only the start is ever shown.
  const msg = (err instanceof Error ? err.message : String(err)).slice(0, 4000);
  // Strip any accidental URL credentials if fetch error includes URL, and
  // tokens a server may echo back in its own error text.
  return redactSecretsInText(msg.replace(/(https?:\/\/)[^@\s]+@/gi, '$1***@')).slice(0, 240);
}

const WIN_CMD_META_REGEX = /[&|<>^%\r\n!]/;

/**
 * Quotes one argument the way the Windows C runtime parses it: backslashes are
 * literal unless they precede a quote, so they are doubled before an escaped
 * quote and before the closing quote (`C:\dir\` must not escape it).
 */
export function quoteCmdToken(arg: string): string {
  if (arg.length === 0) return '""';
  if (!/[\s"]/.test(arg)) return arg;
  let out = '"';
  let backslashes = 0;
  for (const ch of arg) {
    if (ch === '\\') {
      backslashes += 1;
      continue;
    }
    if (ch === '"') {
      out += `${'\\'.repeat(backslashes * 2 + 1)}"`;
    } else {
      out += `${'\\'.repeat(backslashes)}${ch}`;
    }
    backslashes = 0;
  }
  return `${out}${'\\'.repeat(backslashes * 2)}"`;
}

function isExistingFile(filePath: string): boolean {
  try {
    return fsSync.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function findExecutableOnWindows(command: string, cwd?: string): string | null {
  const hasSep = command.includes('\\') || command.includes('/');
  const hasExt = path.extname(command).length > 0;
  const exts = hasExt ? [''] : ['.exe', '.cmd', '.bat', ''];

  if (hasSep) {
    const base = path.isAbsolute(command)
      ? command
      : path.resolve(cwd ?? process.cwd(), command);
    for (const ext of exts) {
      const candidate = `${base}${ext}`;
      if (isExistingFile(candidate)) return candidate;
    }
    return null;
  }

  const pathEnv = process.env.PATH || process.env.Path || '';
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, `${command}${ext}`);
      if (isExistingFile(candidate)) return candidate;
    }
  }
  return null;
}

function resolveSpawnInvocation(
  command: string,
  args: string[],
  cwd?: string,
): { command: string; args: string[]; windowsVerbatimArguments?: boolean } {
  if (process.platform !== 'win32') {
    return { command, args };
  }

  const resolved = findExecutableOnWindows(command, cwd) ?? command;
  const lower = resolved.toLowerCase();
  if (!lower.endsWith('.cmd') && !lower.endsWith('.bat')) {
    return { command: resolved, args };
  }

  // Prefer invoking Node's bundled npm/npx CLI scripts directly with process.execPath (no cmd.exe needed)
  const baseName = path.basename(lower, path.extname(lower));
  if (baseName === 'npx' || baseName === 'npm') {
    const dir = path.dirname(resolved);
    const cliCandidate = path.join(
      dir,
      'node_modules',
      'npm',
      'bin',
      `${baseName}-cli.js`,
    );
    if (isExistingFile(cliCandidate)) {
      return {
        command: process.execPath,
        args: [cliCandidate, ...args],
      };
    }
  }

  if (WIN_CMD_META_REGEX.test(resolved) || args.some((a) => WIN_CMD_META_REGEX.test(a))) {
    throw new Error(
      `Refusing to execute Windows batch command with unsafe shell characters: "${command}".`,
    );
  }

  const cmdLine = [quoteCmdToken(resolved), ...args.map(quoteCmdToken)].join(' ');
  return {
    command: process.env.ComSpec || 'cmd.exe',
    args: ['/d', '/s', '/c', `"${cmdLine}"`],
    windowsVerbatimArguments: true,
  };
}

class StdoutRpcReader {
  private buffer = Buffer.alloc(0);

  push(chunk: Buffer): JsonRpcResponse[] {
    if (this.buffer.length + chunk.length > MAX_BUFFER_BYTES) {
      throw new Error('MCP server output exceeded 4 MiB safety buffer limit.');
    }
    this.buffer = Buffer.concat([this.buffer, chunk]);
    const messages: JsonRpcResponse[] = [];

    while (this.buffer.length > 0) {
      const textStart = this.buffer.toString('utf8', 0, Math.min(this.buffer.length, 64));
      if (/^Content-Length:/i.test(textStart.trimStart())) {
        const leadingTrim =
          Buffer.byteLength(textStart) - Buffer.byteLength(textStart.trimStart());
        if (leadingTrim > 0) {
          this.buffer = this.buffer.subarray(leadingTrim);
        }
        const sepIdx = this.buffer.indexOf('\r\n\r\n');
        const altSepIdx = sepIdx === -1 ? this.buffer.indexOf('\n\n') : -1;
        const headerEnd = sepIdx !== -1 ? sepIdx : altSepIdx;
        const sepLen = sepIdx !== -1 ? 4 : 2;
        if (headerEnd === -1) break;

        const headerText = this.buffer.toString('utf8', 0, headerEnd);
        const lenMatch = /Content-Length:\s*(\d+)/i.exec(headerText);
        if (!lenMatch || !lenMatch[1]) {
          this.buffer = this.buffer.subarray(headerEnd + sepLen);
          continue;
        }
        const contentLen = Number(lenMatch[1]);
        const bodyStart = headerEnd + sepLen;
        if (this.buffer.length < bodyStart + contentLen) {
          break;
        }
        const bodySlice = this.buffer.toString(
          'utf8',
          bodyStart,
          bodyStart + contentLen,
        );
        this.buffer = this.buffer.subarray(bodyStart + contentLen);
        try {
          const parsed: unknown = JSON.parse(bodySlice);
          // `null` or a number is valid JSON but not a JSON-RPC message.
          if (parsed && typeof parsed === 'object') messages.push(parsed as JsonRpcResponse);
        } catch {
          // ignore malformed JSON frame
        }
        continue;
      }

      const nlIdx = this.buffer.indexOf('\n');
      if (nlIdx === -1) break;
      const line = this.buffer.toString('utf8', 0, nlIdx).trim();
      this.buffer = this.buffer.subarray(nlIdx + 1);
      if (!line || !line.startsWith('{')) continue;
      try {
        messages.push(JSON.parse(line) as JsonRpcResponse);
      } catch {
        // ignore non-JSON log lines
      }
    }

    return messages;
  }
}

async function probeStdioServer(
  serverName: string,
  server: McpStdioServer,
  timeoutMs: number,
  cwd?: string,
): Promise<McpProbeServerResult> {
  const startedAt = Date.now();
  const childEnv: NodeJS.ProcessEnv = { ...process.env };
  if (server.env) {
    for (const [k, v] of Object.entries(server.env)) {
      childEnv[k] = resolveEnvPlaceholders(v);
    }
  }

  let child: ChildProcessWithoutNullStreams | null = null;
  let timer: NodeJS.Timeout | undefined;

  try {
    return await new Promise<McpProbeServerResult>((resolve) => {
      let settled = false;
      const finish = (result: McpProbeServerResult) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        resolve(result);
      };

      timer = setTimeout(() => {
        try {
          child?.kill();
        } catch {
          // ignore kill failure
        }
        finish({
          server: serverName,
          transport: 'stdio',
          status: 'timeout',
          toolCount: 0,
          schemaBytes: 0,
          estimatedTokens: 0,
          toolNames: [],
          durationMs: Date.now() - startedAt,
          error: `Timed out after ${timeoutMs}ms waiting for tools/list.`,
        });
      }, timeoutMs);

      try {
        const invocation = resolveSpawnInvocation(server.command, server.args, cwd);
        child = spawn(invocation.command, invocation.args, {
          shell: false,
          cwd: cwd ?? process.cwd(),
          windowsVerbatimArguments: invocation.windowsVerbatimArguments,
          stdio: ['pipe', 'pipe', 'pipe'],
          env: childEnv,
        });
      } catch (spawnErr) {
        finish({
          server: serverName,
          transport: 'stdio',
          status: 'error',
          toolCount: 0,
          schemaBytes: 0,
          estimatedTokens: 0,
          toolNames: [],
          durationMs: Date.now() - startedAt,
          error: sanitizeErrorMessage(spawnErr),
        });
        return;
      }

      const reader = new StdoutRpcReader();
      let sentToolsList = false;

      // A server that exits or closes its input early makes writes fail with
      // EPIPE; without a listener that error would crash dotai itself.
      child.stdin.on('error', () => {});
      child.on('error', (err) => {
        finish({
          server: serverName,
          transport: 'stdio',
          status: 'error',
          toolCount: 0,
          schemaBytes: 0,
          estimatedTokens: 0,
          toolNames: [],
          durationMs: Date.now() - startedAt,
          error: sanitizeErrorMessage(err),
        });
      });

      child.on('exit', (code) => {
        if (!settled) {
          finish({
            server: serverName,
            transport: 'stdio',
            status: 'error',
            toolCount: 0,
            schemaBytes: 0,
            estimatedTokens: 0,
            toolNames: [],
            durationMs: Date.now() - startedAt,
            error: `Process exited unexpectedly (code ${String(code)}) before responding.`,
          });
        }
      });

      child.stdout.on('data', (chunk: Buffer) => {
        let responses: JsonRpcResponse[];
        try {
          responses = reader.push(chunk);
        } catch (parseErr) {
          finish({
            server: serverName,
            transport: 'stdio',
            status: 'error',
            toolCount: 0,
            schemaBytes: 0,
            estimatedTokens: 0,
            toolNames: [],
            durationMs: Date.now() - startedAt,
            error: sanitizeErrorMessage(parseErr),
          });
          return;
        }

        for (const msg of responses) {
          if (msg.id === 1 && !sentToolsList) {
            if (msg.error) {
              finish({
                server: serverName,
                transport: 'stdio',
                status: 'error',
                toolCount: 0,
                schemaBytes: 0,
                estimatedTokens: 0,
                toolNames: [],
                durationMs: Date.now() - startedAt,
                error: sanitizeErrorMessage(msg.error.message ?? 'MCP initialize returned an error.'),
              });
              return;
            }
            sentToolsList = true;
            const initializedNotif = JSON.stringify({
              jsonrpc: '2.0',
              method: 'notifications/initialized',
            });
            const listReq = JSON.stringify({
              jsonrpc: '2.0',
              id: 2,
              method: 'tools/list',
              params: {},
            });
            child?.stdin.write(`${initializedNotif}\n${listReq}\n`);
          } else if (msg.id === 2) {
            if (msg.error) {
              finish({
                server: serverName,
                transport: 'stdio',
                status: 'error',
                toolCount: 0,
                schemaBytes: 0,
                estimatedTokens: 0,
                toolNames: [],
                durationMs: Date.now() - startedAt,
                error: sanitizeErrorMessage(msg.error.message ?? 'MCP tools/list returned an error.'),
              });
              return;
            }
            const rawTools = Array.isArray(msg.result?.tools)
              ? msg.result.tools
              : [];
            const stats = summarizeTools(rawTools);
            finish({
              server: serverName,
              transport: 'stdio',
              status: 'ok',
              ...stats,
              durationMs: Date.now() - startedAt,
            });
            return;
          }
        }
      });

      // Ignore stderr output to avoid blocking pipe
      child.stderr.on('data', () => {});

      const initReq = JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'dotai-probe', version: '0.9.0' },
        },
      });
      child.stdin.write(`${initReq}\n`);
    });
  } finally {
    if (timer) clearTimeout(timer);
    if (child) {
      const proc = child as ChildProcessWithoutNullStreams;
      try {
        proc.kill();
      } catch {
        // already exited
      }
      // Wrappers (npx, sh) can leave the real server running with these pipes open:
      // closing them tells it to stop and lets dotai exit instead of waiting for it.
      proc.stdin.destroy();
      proc.stdout.destroy();
      proc.stderr.destroy();
      proc.unref();
    }
  }
}

function parseHttpRpcPayload(
  contentType: string,
  text: string,
): JsonRpcResponse | null {
  if (contentType.includes('text/event-stream')) {
    const lines = text.replace(/\r\n/g, '\n').split('\n');
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      const line = lines[i]?.trim() ?? '';
      if (!line.startsWith('data:')) continue;
      const jsonText = line.slice('data:'.length).trim();
      if (!jsonText || jsonText === '[DONE]') continue;
      try {
        return JSON.parse(jsonText) as JsonRpcResponse;
      } catch {
        // try earlier data lines
      }
    }
    return null;
  }

  try {
    return JSON.parse(text) as JsonRpcResponse;
  } catch {
    return null;
  }
}

/** Reads a response body, stopping as soon as it passes `limit` bytes. */
async function readBodyWithLimit(res: Response, limit: number): Promise<string> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      throw new Error('MCP server HTTP response exceeded 4 MiB safety limit.');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function probeHttpServer(
  serverName: string,
  server: McpHttpServer,
  timeoutMs: number,
): Promise<McpProbeServerResult> {
  const startedAt = Date.now();

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(resolveEnvPlaceholders(server.url));
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      throw new Error(`Unsupported URL protocol "${parsedUrl.protocol}".`);
    }
  } catch (err) {
    return {
      server: serverName,
      transport: 'http',
      status: 'error',
      toolCount: 0,
      schemaBytes: 0,
      estimatedTokens: 0,
      toolNames: [],
      durationMs: Date.now() - startedAt,
      error: sanitizeErrorMessage(err),
    };
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
  };
  if (server.headers) {
    for (const [k, v] of Object.entries(server.headers)) {
      headers[k] = resolveEnvPlaceholders(v);
    }
  }

  try {
    const initRes = await fetch(parsedUrl.toString(), {
      method: 'POST',
      headers,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'dotai-probe', version: '0.9.0' },
        },
      }),
      signal: AbortSignal.timeout(timeoutMs),
      // Never forward the configured headers (API keys, session ids) to another host.
      redirect: 'error',
    });

    const sessionId = initRes.headers.get('mcp-session-id');
    const reqHeaders = sessionId ? { ...headers, 'mcp-session-id': sessionId } : headers;
    if (!initRes.ok) {
      throw new Error(`HTTP ${initRes.status} on MCP initialize.`);
    }
    await initRes.body?.cancel();

    // The MCP lifecycle requires this notification before any other request.
    const notifRes = await fetch(parsedUrl.toString(), {
      method: 'POST',
      headers: reqHeaders,
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'error',
    });
    await notifRes.body?.cancel();

    const listRes = await fetch(parsedUrl.toString(), {
      method: 'POST',
      headers: reqHeaders,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/list',
        params: {},
      }),
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'error',
    });

    if (!listRes.ok) {
      throw new Error(`HTTP ${listRes.status} on MCP tools/list.`);
    }

    const bodyText = await readBodyWithLimit(listRes, MAX_BUFFER_BYTES);

    const rpc = parseHttpRpcPayload(
      listRes.headers.get('content-type') ?? '',
      bodyText,
    );
    if (!rpc) {
      throw new Error('Could not parse JSON-RPC response from MCP endpoint.');
    }
    if (rpc.error) {
      throw new Error(rpc.error.message ?? 'MCP tools/list returned an error.');
    }

    const rawTools = Array.isArray(rpc.result?.tools) ? rpc.result.tools : [];
    const stats = summarizeTools(rawTools);
    return {
      server: serverName,
      transport: 'http',
      status: 'ok',
      ...stats,
      durationMs: Date.now() - startedAt,
    };
  } catch (err) {
    const isTimeout =
      err instanceof Error &&
      (err.name === 'TimeoutError' || err.name === 'AbortError');
    return {
      server: serverName,
      transport: 'http',
      status: isTimeout ? 'timeout' : 'error',
      toolCount: 0,
      schemaBytes: 0,
      estimatedTokens: 0,
      toolNames: [],
      durationMs: Date.now() - startedAt,
      error: sanitizeErrorMessage(err),
    };
  }
}

export async function probeMcpServers(
  mcp: McpConfig,
  options?: McpProbeOptions,
): Promise<McpTokenTaxReport> {
  const timeoutMs = clampTimeout(options?.timeoutMs);
  const includeDisabled = Boolean(options?.includeDisabled);
  const entries = Object.entries(mcp.servers).sort(([a], [b]) =>
    a.localeCompare(b, 'en'),
  );

  const serverResults: McpProbeServerResult[] = [];

  for (const [name, config] of entries) {
    if (config.disabled) {
      if (includeDisabled) {
        serverResults.push({
          server: name,
          transport: isHttpMcpServer(config) ? 'http' : 'stdio',
          status: 'skipped',
          toolCount: 0,
          schemaBytes: 0,
          estimatedTokens: 0,
          toolNames: [],
          durationMs: 0,
        });
      }
      continue;
    }

    if (isHttpMcpServer(config)) {
      serverResults.push(await probeHttpServer(name, config, timeoutMs));
    } else {
      serverResults.push(
        await probeStdioServer(name, config, timeoutMs, options?.cwd),
      );
    }
  }

  const totalTools = serverResults.reduce((sum, s) => sum + s.toolCount, 0);
  const totalSchemaBytes = serverResults.reduce((sum, s) => sum + s.schemaBytes, 0);
  const totalEstimatedTokens = serverResults.reduce(
    (sum, s) => sum + s.estimatedTokens,
    0,
  );

  const warnings: McpTokenTaxWarning[] = [];
  if (totalTools > MCP_TOOL_COUNT_THRESHOLD) {
    warnings.push({
      code: 'mcp-tool-count',
      message: `Active MCP servers expose ${totalTools} tools (>${MCP_TOOL_COUNT_THRESHOLD}), which can degrade LLM tool selection accuracy.`,
    });
  }
  if (totalEstimatedTokens > MCP_TOKEN_TAX_THRESHOLD) {
    warnings.push({
      code: 'mcp-token-tax',
      message: `Active MCP tool schemas consume ~${totalEstimatedTokens.toLocaleString('en-US')} pre-prompt tokens (>${MCP_TOKEN_TAX_THRESHOLD.toLocaleString('en-US')}). Disable unused MCP servers to cut context overhead.`,
    });
  }

  return {
    probedAt: new Date().toISOString(),
    totalTools,
    totalSchemaBytes,
    totalEstimatedTokens,
    servers: serverResults,
    warnings,
  };
}
