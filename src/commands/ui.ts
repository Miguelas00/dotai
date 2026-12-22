import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { compactDiffLines, computeLineDiff } from '../core/diff.js';
import { inspectDotaiState, runMigration } from '../core/detect.js';
import { formatFrontmatter, parseRuleMarkdown, stripBom } from '../core/frontmatter.js';
import { loadSourceBundle } from '../core/loader.js';
import { readLockfile, unapprovedMcpServers, verifyLockfile } from '../core/lockfile.js';
import { probeMcpServers } from '../core/mcp-probe.js';
import { redactSecretsInText } from '../core/secrets.js';
import { renderUiHtml } from '../ui/page.js';
import {
  McpServerConfigSchema,
  TargetNameSchema,
  type SyncScope,
  type TargetName,
} from '../types.js';
import { runAudit } from './audit.js';
import { runImport } from './import.js';
import { runInit } from './init.js';
import { runLock } from './lock.js';
import { runSync, type ConflictPolicy } from './sync.js';
import { guardWrite } from '../core/safe-path.js';

export interface UiServerOptions {
  projectDir: string;
  globalDir?: string;
  port?: number;
  defaultScope?: SyncScope;
  open?: boolean;
  version?: string;
}

export interface UiServerHandle {
  url: string;
  port: number;
  csrfToken: string;
  close: () => Promise<void>;
}

const DEFAULT_UI_PORT = 4317;
const MAX_JSON_BODY_BYTES = 1_048_576;

function sendJson(res: ServerResponse, statusCode: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function sendHtml(res: ServerResponse, statusCode: number, html: string): void {
  res.writeHead(statusCode, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    // The dashboard listens on a predictable local port: never let another site frame it.
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy': "frame-ancestors 'none'",
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(html);
}

/**
 * The dashboard never needs generated file contents back from sync/migrate, and
 * they can contain the user's own secrets: return metadata only.
 */
function withoutFileContents<T>(result: T): T {
  const strip = (files: unknown): unknown =>
    Array.isArray(files)
      ? files.map((entry: { file?: Record<string, unknown>; previousContent?: string }) => {
          const { previousContent: _prev, file, ...rest } = entry;
          const { content: _c, binaryContent: _b, ...meta } = file ?? {};
          return { ...rest, file: meta };
        })
      : files;
  const obj = result as Record<string, unknown>;
  const out: Record<string, unknown> = { ...obj };
  if ('files' in obj) out.files = strip(obj.files);
  if (obj.sync && typeof obj.sync === 'object') {
    const sync = obj.sync as Record<string, unknown>;
    out.sync = { ...sync, files: strip(sync.files) };
  }
  return out as T;
}

function isAllowedHostHeader(hostHeader: string | undefined): boolean {
  if (!hostHeader) return true;
  return /^(?:127\.0\.0\.1|localhost)(?::\d+)?$/i.test(hostHeader.trim());
}

function resolveScopeParam(
  rawScope: string | null | undefined,
  fallback: SyncScope,
): SyncScope {
  if (rawScope === 'global') return 'global';
  if (rawScope === 'project') return 'project';
  return fallback;
}

function parseTargetsArray(input: unknown): TargetName[] | undefined {
  if (!Array.isArray(input) || input.length === 0) return undefined;
  const result: TargetName[] = [];
  for (const item of input) {
    const parsed = TargetNameSchema.safeParse(item);
    if (!parsed.success) {
      throw new Error(`Invalid target "${String(item)}".`);
    }
    if (!result.includes(parsed.data)) {
      result.push(parsed.data);
    }
  }
  return result;
}

function parseConflictPolicyValue(input: unknown): ConflictPolicy {
  if (
    input === 'overwrite' ||
    input === 'skip' ||
    input === 'fail'
  ) {
    return input;
  }
  return 'skip';
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;

  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_JSON_BODY_BYTES) {
      throw new Error('Request body too large.');
    }
    chunks.push(buf);
  }

  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('Invalid JSON payload.');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('JSON body must be an object.');
  }
  return parsed as Record<string, unknown>;
}

function openBrowserUrl(url: string): void {
  const platform = process.platform;
  if (platform === 'win32') {
    execFile('cmd.exe', ['/c', 'start', '', url], () => {});
  } else if (platform === 'darwin') {
    execFile('open', [url], () => {});
  } else {
    execFile('xdg-open', [url], () => {});
  }
}

async function listenWithFallback(
  server: http.Server,
  requestedPort: number | undefined,
): Promise<number> {
  const tryListen = (port: number): Promise<number> =>
    new Promise((resolve, reject) => {
      const onError = (err: NodeJS.ErrnoException) => {
        server.off('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        server.off('error', onError);
        const addr = server.address();
        if (!addr || typeof addr === 'string') {
          reject(new Error('Failed to bind local HTTP port.'));
          return;
        }
        resolve(addr.port);
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, '127.0.0.1');
    });

  if (requestedPort !== undefined) {
    return tryListen(requestedPort);
  }

  try {
    return await tryListen(DEFAULT_UI_PORT);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'EADDRINUSE') {
      return tryListen(0);
    }
    throw err;
  }
}

export async function startUiServer(
  options: UiServerOptions,
): Promise<UiServerHandle> {
  const projectDir = path.resolve(options.projectDir);
  const globalDir = path.resolve(options.globalDir ?? os.homedir());
  const defaultScope: SyncScope = options.defaultScope ?? 'project';
  const csrfToken = crypto.randomBytes(24).toString('hex');
  const version = options.version ?? '0.9.4';

  const getRootForScope = (scope: SyncScope): string =>
    scope === 'global' ? globalDir : projectDir;

  const server = http.createServer(async (req, res) => {
    try {
      if (!isAllowedHostHeader(req.headers.host)) {
        sendJson(res, 403, { error: 'Forbidden host header.' });
        return;
      }

      const method = (req.method ?? 'GET').toUpperCase();
      const parsedUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
      const pathname = parsedUrl.pathname;

      if (method === 'GET' && pathname === '/') {
        const html = renderUiHtml({ csrfToken, version, defaultScope });
        sendHtml(res, 200, html);
        return;
      }

      if (method === 'GET' && pathname === '/api/state') {
        const scope = resolveScopeParam(
          parsedUrl.searchParams.get('scope'),
          defaultScope,
        );
        const state = await inspectDotaiState(getRootForScope(scope), scope);
        sendJson(res, 200, state);
        return;
      }

      if (method === 'GET' && pathname === '/api/diff') {
        const scope = resolveScopeParam(
          parsedUrl.searchParams.get('scope'),
          defaultScope,
        );
        const rawTargets = parsedUrl.searchParams.get('targets');
        const targets = rawTargets
          ? parseTargetsArray(
              rawTargets
                .split(',')
                .map((s) => s.trim())
                .filter(Boolean),
            )
          : undefined;

        const syncRes = await runSync({
          rootDir: getRootForScope(scope),
          scope,
          targets,
          dryRun: true,
          onConflict: 'skip',
        });

        const diffs = syncRes.files
          .filter((item) => item.status !== 'unchanged')
          .map((item) => {
            if (item.file.binaryContent) {
              const label =
                item.status === 'created'
                  ? `Binary file created (${item.file.binaryContent.length} bytes)`
                  : item.status === 'deleted'
                    ? `Binary file deleted (${item.file.binaryContent.length} bytes)`
                    : `Binary file differs (${item.file.binaryContent.length} bytes)`;
              return {
                relativePath: item.file.relativePath,
                target: item.file.target,
                status: item.status,
                lines: [
                  {
                    type: item.status === 'deleted' ? ('remove' as const) : ('add' as const),
                    text: label,
                  },
                ],
              };
            }
            const prev =
              item.file.kind === 'mcp'
                ? redactSecretsInText(item.previousContent ?? '')
                : (item.previousContent ?? '');
            const next =
              item.file.kind === 'mcp'
                ? redactSecretsInText(item.file.content)
                : item.file.content;
            return {
              relativePath: item.file.relativePath,
              target: item.file.target,
              status: item.status,
              lines: compactDiffLines(computeLineDiff(prev, next), 2),
            };
          });

        sendJson(res, 200, { diffs });
        return;
      }

      if (method === 'POST') {
        const headerToken = req.headers['x-dotai-token'];
        if (headerToken !== csrfToken) {
          sendJson(res, 403, { error: 'Missing or invalid X-Dotai-Token header.' });
          return;
        }

        const body = await readJsonBody(req);
        const scope = resolveScopeParam(
          typeof body.scope === 'string' ? body.scope : undefined,
          defaultScope,
        );
        const rootDir = getRootForScope(scope);

        if (pathname === '/api/init') {
          const result = await runInit({
            rootDir,
            scope,
            force: Boolean(body.force),
          });
          sendJson(res, 200, result);
          return;
        }

        if (pathname === '/api/import') {
          const sources = parseTargetsArray(body.sources);
          const result = await runImport({
            rootDir,
            scope,
            force: Boolean(body.force),
            sources,
          });
          sendJson(res, 200, result);
          return;
        }

        if (pathname === '/api/sync') {
          const targets = parseTargetsArray(body.targets);
          const onConflict = parseConflictPolicyValue(body.onConflict);
          const result = await runSync({
            rootDir,
            scope,
            targets,
            onConflict,
            allowSecrets: Boolean(body.allowSecrets),
            allowUnsafe: Boolean(body.allowUnsafe),
            updateLock: Boolean(body.updateLock),
          });

          if (
            result.blockedBySecrets ||
            result.blockedByUnicode ||
            result.blockedByLockDrift
          ) {
            const reasons: string[] = [];
            if (result.blockedBySecrets) {
              reasons.push(`${result.secretFindings.length} hardcoded secret(s)`);
            }
            if (result.blockedByUnicode) {
              reasons.push(
                `${result.unicodeFindings.length} file(s) with hidden Unicode`,
              );
            }
            if (result.blockedByLockDrift) {
              reasons.push(
                `${result.lockDrift.length} unapproved lockfile change(s)`,
              );
            }
            sendJson(res, 409, {
              error: `Safe Sync blocked: ${reasons.join(', ')} detected.`,
              ...withoutFileContents(result),
            });
            return;
          }

          sendJson(res, 200, withoutFileContents(result));
          return;
        }

        if (pathname === '/api/mcp/toggle' || pathname === '/api/mcp/save') {
          const serverName =
            typeof body.serverName === 'string' ? body.serverName.trim() : '';
          const RESERVED_KEYS = new Set([
            '__proto__',
            'constructor',
            'prototype',
            '.',
            '..',
          ]);
          if (
            !serverName ||
            RESERVED_KEYS.has(serverName) ||
            serverName.startsWith('.') ||
            serverName.endsWith('.') ||
            !/^[A-Za-z0-9._-]+$/.test(serverName)
          ) {
            sendJson(res, 400, {
              error:
                'Invalid server name. Use letters, numbers, ".", "-" or "_".',
            });
            return;
          }

          if (pathname === '/api/mcp/toggle') {
            if (typeof body.disabled !== 'boolean') {
              sendJson(res, 400, {
                error: 'Expected "serverName" (string) and "disabled" (boolean).',
              });
              return;
            }

            const bundle = await loadSourceBundle(rootDir, scope);
            const mcpPath = path.join(bundle.dotaiDir, bundle.config.mcpFile);
            let rawObj: Record<string, unknown> = { servers: {} };
            try {
              const existingRaw = stripBom(await fs.readFile(mcpPath, 'utf8'));
              const parsed = JSON.parse(existingRaw) as Record<string, unknown>;
              if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                rawObj = parsed;
              }
            } catch {
              // fallback to empty servers
            }

            const serversKey =
              rawObj.servers &&
              typeof rawObj.servers === 'object' &&
              !Array.isArray(rawObj.servers)
                ? 'servers'
                : rawObj.mcpServers &&
                    typeof rawObj.mcpServers === 'object' &&
                    !Array.isArray(rawObj.mcpServers)
                  ? 'mcpServers'
                  : 'servers';

            const servers: Record<string, Record<string, unknown>> = Object.create(null);
            const rawServersObj = rawObj[serversKey];
            if (
              rawServersObj &&
              typeof rawServersObj === 'object' &&
              !Array.isArray(rawServersObj)
            ) {
              for (const [k, v] of Object.entries(
                rawServersObj as Record<string, Record<string, unknown>>,
              )) {
                servers[k] = v;
              }
            }

            const targetServer = Object.prototype.hasOwnProperty.call(servers, serverName)
              ? servers[serverName]
              : undefined;
            if (!targetServer || typeof targetServer !== 'object') {
              sendJson(res, 404, { error: `MCP server "${serverName}" not found.` });
              return;
            }

            const updatedServer = { ...targetServer };
            if (body.disabled) {
              updatedServer.disabled = true;
            } else {
              delete updatedServer.disabled;
            }
            servers[serverName] = updatedServer;

            await guardWrite(rootDir, mcpPath, scope);
            await fs.writeFile(
              mcpPath,
              `${JSON.stringify({ ...rawObj, [serversKey]: servers }, null, 2)}\n`,
              'utf8',
            );
            sendJson(res, 200, { serverName, disabled: body.disabled });
            return;
          }

          const parsedServer = McpServerConfigSchema.safeParse(body.config);
          if (!parsedServer.success) {
            sendJson(res, 400, {
              error: `Invalid MCP server config: ${parsedServer.error.issues[0]?.message ?? 'schema error'}`,
            });
            return;
          }

          const cfg = parsedServer.data;
          const valuesToCheck: string[] = [];
          if ('command' in cfg) {
            valuesToCheck.push(cfg.command, ...cfg.args, ...Object.values(cfg.env ?? {}));
          } else {
            valuesToCheck.push(cfg.url, ...Object.values(cfg.headers ?? {}));
          }
          if (valuesToCheck.some((v) => v.includes('****'))) {
            sendJson(res, 400, {
              error:
                'Replace masked "****" secret values with an environment variable reference like ${ENV_VAR} before saving.',
            });
            return;
          }

          const bundle = await loadSourceBundle(rootDir, scope);
          const mcpPath = path.join(bundle.dotaiDir, bundle.config.mcpFile);
          let rawObj: Record<string, unknown> = { servers: {} };
          try {
            const existingRaw = stripBom(await fs.readFile(mcpPath, 'utf8'));
            const parsed = JSON.parse(existingRaw) as Record<string, unknown>;
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              rawObj = parsed;
            }
          } catch {
            // fallback to empty servers
          }

          const serversKey =
            rawObj.servers &&
            typeof rawObj.servers === 'object' &&
            !Array.isArray(rawObj.servers)
              ? 'servers'
              : rawObj.mcpServers &&
                  typeof rawObj.mcpServers === 'object' &&
                  !Array.isArray(rawObj.mcpServers)
                ? 'mcpServers'
                : 'servers';

          const existingServers: Record<string, unknown> = Object.create(null);
          const rawServersObj = rawObj[serversKey];
          if (
            rawServersObj &&
            typeof rawServersObj === 'object' &&
            !Array.isArray(rawServersObj)
          ) {
            for (const [k, v] of Object.entries(
              rawServersObj as Record<string, unknown>,
            )) {
              existingServers[k] = v;
            }
          }
          existingServers[serverName] = cfg;

          await guardWrite(rootDir, mcpPath, scope);
          await fs.mkdir(path.dirname(mcpPath), { recursive: true });
          await fs.writeFile(
            mcpPath,
            `${JSON.stringify({ ...rawObj, [serversKey]: existingServers }, null, 2)}\n`,
            'utf8',
          );
          sendJson(res, 200, { serverName, saved: true });
          return;
        }

        if (pathname === '/api/rule/save') {
          const slug = typeof body.slug === 'string' ? body.slug.trim() : '';
          if (!/^[a-z0-9_-]+$/.test(slug)) {
            sendJson(res, 400, {
              error: 'Invalid rule slug. Use lowercase letters, numbers, "-" or "_".',
            });
            return;
          }
          if (typeof body.content !== 'string') {
            sendJson(res, 400, { error: 'Expected "content" string.' });
            return;
          }

          const bundle = await loadSourceBundle(rootDir, scope);
          const existingRule = bundle.rules.find((r) => r.slug === slug);
          const destPath =
            existingRule?.filePath ??
            path.join(bundle.dotaiDir, bundle.config.rulesDir, `${slug}.md`);

          // The editor only changes the body. Keep an existing header byte for byte so
          // keys the editor does not know (targets, exclude, quoted globs) survive.
          let fm = formatFrontmatter({ description: slug, globs: [], alwaysApply: true });
          if (existingRule) {
            const rawExisting = stripBom(await fs.readFile(existingRule.filePath, 'utf8')).replace(/\r\n/g, '\n');
            const header = /^---[ \t]*\n[\s\S]*?\n---[ \t]*(?=\n|$)/.exec(rawExisting);
            if (header) {
              fm = header[0];
            } else {
              const parsed = parseRuleMarkdown(rawExisting, slug);
              fm = formatFrontmatter({
                description: parsed.description,
                globs: parsed.globs,
                alwaysApply: parsed.alwaysApply,
              });
            }
          }
          const cleanBody = body.content.replace(/\r\n/g, '\n').trimEnd();
          const finalFile = cleanBody ? `${fm}\n\n${cleanBody}\n` : `${fm}\n`;

          await guardWrite(rootDir, destPath, scope);
          await fs.mkdir(path.dirname(destPath), { recursive: true });
          await fs.writeFile(destPath, finalFile, 'utf8');
          sendJson(res, 200, { slug, saved: true });
          return;
        }

        if (pathname === '/api/fix') {
          const audit = await runAudit({ rootDir, scope, fix: true });
          sendJson(res, 200, {
            fixesApplied: audit.fixesApplied,
            audit,
          });
          return;
        }

        if (pathname === '/api/lock') {
          const result = await runLock({ rootDir, scope });
          sendJson(res, 200, result);
          return;
        }

        if (pathname === '/api/mcp/probe') {
          const bundle = await loadSourceBundle(rootDir, scope);
          const lock = await readLockfile(bundle.dotaiDir);
          const unapproved = lock ? unapprovedMcpServers(verifyLockfile(bundle, lock)) : [];
          if (unapproved.length > 0) {
            sendJson(res, 409, {
              error: `MCP probe blocked: ${unapproved.join(', ')} changed since lock.json was approved. Review and approve with Lock first.`,
            });
            return;
          }
          const timeoutMs =
            typeof body.timeoutMs === 'number' ? body.timeoutMs : undefined;
          const report = await probeMcpServers(bundle.mcp, {
            timeoutMs,
            cwd: bundle.rootDir,
          });
          sendJson(res, 200, report);
          return;
        }

        if (pathname === '/api/migrate') {
          const fromParsed = TargetNameSchema.safeParse(body.from);
          if (!fromParsed.success) {
            sendJson(res, 400, { error: 'Invalid "from" target.' });
            return;
          }
          const toTargets = parseTargetsArray(body.to);
          if (!toTargets || toTargets.length === 0) {
            sendJson(res, 400, { error: 'At least one "to" target is required.' });
            return;
          }

          const result = await runMigration({
            rootDir,
            scope,
            from: fromParsed.data,
            to: toTargets,
            onConflict: parseConflictPolicyValue(body.onConflict),
            allowSecrets: Boolean(body.allowSecrets),
            allowUnsafe: Boolean(body.allowUnsafe),
            updateLock: Boolean(body.updateLock),
            dryRun: Boolean(body.dryRun),
          });

          if (
            result.sync.blockedBySecrets ||
            result.sync.blockedByUnicode ||
            result.sync.blockedByLockDrift
          ) {
            const reasons: string[] = [];
            if (result.sync.blockedBySecrets) {
              reasons.push(
                `${result.sync.secretFindings.length} hardcoded secret(s)`,
              );
            }
            if (result.sync.blockedByUnicode) {
              reasons.push(
                `${result.sync.unicodeFindings.length} file(s) with hidden Unicode`,
              );
            }
            if (result.sync.blockedByLockDrift) {
              reasons.push(
                `${result.sync.lockDrift.length} unapproved lockfile change(s)`,
              );
            }
            sendJson(res, 409, {
              error: `Safe Sync blocked: ${reasons.join(', ')} detected.`,
              ...withoutFileContents(result),
            });
            return;
          }

          sendJson(res, 200, withoutFileContents(result));
          return;
        }
      }

      sendJson(res, 404, { error: 'Not found.' });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      sendJson(res, 400, { error: redactSecretsInText(message) });
    }
  });

  const port = await listenWithFallback(server, options.port);
  const url = `http://127.0.0.1:${port}`;

  if (options.open !== false) {
    openBrowserUrl(url);
  }

  return {
    url,
    port,
    csrfToken,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((err) => {
          if (err) reject(err);
          else resolve();
        });
        // A browser tab or a half-sent request must not keep Ctrl+C waiting.
        server.closeAllConnections();
      }),
  };
}
