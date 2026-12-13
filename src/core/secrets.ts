import { isHttpMcpServer, type McpConfig } from '../types.js';

export interface SecretFinding {
  server: string;
  location: string;
  rule: string;
  preview: string;
}

const GITHUB_TOKEN_PATTERNS: RegExp[] = [
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
];

const API_KEY_PREFIX_PATTERNS: RegExp[] = [
  /\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{20,}\b/,
  /\bAIza[0-9A-Za-z_-]{20,}\b/,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/,
  /\bglpat-[0-9A-Za-z_-]{20,}\b/,
  /\bnpm_[A-Za-z0-9]{20,}\b/,
  /\b(?:sk|rk)_live_[0-9A-Za-z]{20,}\b/,
];

const PRIVATE_KEY_PATTERN = /-----BEGIN [A-Z ]*PRIVATE KEY-----/;

const SENSITIVE_KEY_PATTERN =
  /(?:TOKEN|SECRET|API[-_]?KEY|PASSWORD|PASSWD|AUTH|PRIVATE[-_]?KEY|CREDENTIAL)/i;

const SENSITIVE_QUERY_KEYS = new Set([
  'token',
  'api_key',
  'api-key',
  'apikey',
  'secret',
  'key',
]);

export function maskSecretValue(value: string): string {
  if (value.length <= 8) {
    return '****';
  }
  return `${value.slice(0, 4)}****${value.slice(-4)}`;
}

export function isEnvReference(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return true;

  // Shell / template variable references like ${GITHUB_TOKEN}, $GITHUB_TOKEN, %VAR%
  if (/^\$\{[A-Za-z0-9_.:-]+\}$/.test(trimmed)) return true;
  if (/^\$[A-Za-z_][A-Za-z0-9_]*$/.test(trimmed)) return true;
  if (/^%[A-Za-z_][A-Za-z0-9_]*%$/.test(trimmed)) return true;
  if (/^process\.env\.[A-Za-z_][A-Za-z0-9_]*$/.test(trimmed)) return true;

  // Embedded variable substitution like "Bearer ${API_TOKEN}" or "token=${TOKEN}"
  if (/\$\{[A-Za-z_][A-Za-z0-9_]*\}/.test(trimmed)) return true;

  // Angle-bracket placeholders like <YOUR_TOKEN>
  if (/^<[^>\s]{2,}>$/.test(trimmed)) return true;

  // Common placeholder tokens
  if (/^(?:YOUR_|REPLACE_ME|CHANGEME)/i.test(trimmed)) return true;
  if (/(?:^|[_-])(example|dummy|placeholder|changeme|replace_me)(?:$|[_-])/i.test(trimmed)) {
    return true;
  }

  // Repeated x or * masks (e.g., "xxxxxxxxxxxx", "****")
  if (/^(?:x+|\*+)$/i.test(trimmed)) return true;

  return false;
}

function matchProviderRule(value: string): { rule: string; rawMatch: string } | null {
  for (const re of GITHUB_TOKEN_PATTERNS) {
    const m = re.exec(value);
    if (m) return { rule: 'github-token', rawMatch: m[0] };
  }
  for (const re of API_KEY_PREFIX_PATTERNS) {
    const m = re.exec(value);
    if (m) return { rule: 'api-key-prefix', rawMatch: m[0] };
  }
  const pk = PRIVATE_KEY_PATTERN.exec(value);
  if (pk) {
    return { rule: 'private-key', rawMatch: pk[0] };
  }
  return null;
}

function isLocalPathOrUrl(value: string): boolean {
  return (
    value.startsWith('http://') ||
    value.startsWith('https://') ||
    value.includes('/') ||
    value.includes('\\')
  );
}

function checkKeyValueSecret(
  key: string,
  value: string,
  isHeader: boolean,
): { rule: string; secretForPreview: string } | null {
  if (isEnvReference(value)) return null;

  const provider = matchProviderRule(value);
  if (provider) {
    return { rule: provider.rule, secretForPreview: provider.rawMatch };
  }

  if (isHeader && /^authorization$/i.test(key)) {
    const authMatch = /^(?:Bearer|Basic)\s+(\S+)$/i.exec(value.trim());
    if (authMatch && authMatch[1]) {
      const token = authMatch[1];
      if (!isEnvReference(token) && token.length >= 16) {
        return { rule: 'auth-header', secretForPreview: token };
      }
    }
  }

  if (
    SENSITIVE_KEY_PATTERN.test(key) &&
    value.length >= 12 &&
    !isLocalPathOrUrl(value)
  ) {
    return { rule: 'sensitive-key', secretForPreview: value };
  }

  return null;
}

function scanUrlSecrets(
  serverName: string,
  rawUrl: string,
): SecretFinding[] {
  const findings: SecretFinding[] = [];
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return findings;
  }

  if (parsed.password) {
    let decodedPassword = parsed.password;
    try {
      decodedPassword = decodeURIComponent(parsed.password);
    } catch {
      // keep raw
    }
    if (!isEnvReference(decodedPassword)) {
      findings.push({
        server: serverName,
        location: 'url (password)',
        rule: 'url-credential',
        preview: maskSecretValue(decodedPassword),
      });
    }
  }

  for (const [paramKey, paramVal] of parsed.searchParams.entries()) {
    if (!SENSITIVE_QUERY_KEYS.has(paramKey.toLowerCase())) continue;
    if (isEnvReference(paramVal)) continue;

    const provider = matchProviderRule(paramVal);
    if (provider) {
      findings.push({
        server: serverName,
        location: `url?${paramKey}`,
        rule: provider.rule,
        preview: maskSecretValue(provider.rawMatch),
      });
    } else if (paramVal.length >= 12) {
      findings.push({
        server: serverName,
        location: `url?${paramKey}`,
        rule: 'url-query-secret',
        preview: maskSecretValue(paramVal),
      });
    }
  }

  return findings;
}

export function scanMcpSecrets(
  mcp: McpConfig,
  options?: { includeDisabled?: boolean },
): SecretFinding[] {
  const includeDisabled = options?.includeDisabled ?? true;
  const findings: SecretFinding[] = [];

  for (const [serverName, server] of Object.entries(mcp.servers)) {
    if (!includeDisabled && server.disabled) {
      continue;
    }

    if (isHttpMcpServer(server)) {
      if (server.headers) {
        for (const [headerKey, headerVal] of Object.entries(server.headers)) {
          const hit = checkKeyValueSecret(headerKey, headerVal, true);
          if (hit) {
            findings.push({
              server: serverName,
              location: `headers.${headerKey}`,
              rule: hit.rule,
              preview: maskSecretValue(hit.secretForPreview),
            });
          }
        }
      }

      findings.push(...scanUrlSecrets(serverName, server.url));
    } else {
      if (server.env) {
        for (const [envKey, envVal] of Object.entries(server.env)) {
          const hit = checkKeyValueSecret(envKey, envVal, false);
          if (hit) {
            findings.push({
              server: serverName,
              location: `env.${envKey}`,
              rule: hit.rule,
              preview: maskSecretValue(hit.secretForPreview),
            });
          }
        }
      }

      for (let i = 0; i < server.args.length; i += 1) {
        const arg = server.args[i] ?? '';
        const eqIdx = arg.indexOf('=');
        if (eqIdx > 0) {
          const rawKey = arg.slice(0, eqIdx).replace(/^--+/, '');
          const rawVal = arg.slice(eqIdx + 1);
          const hit = checkKeyValueSecret(rawKey, rawVal, false);
          if (hit) {
            findings.push({
              server: serverName,
              location: `args[${i}]`,
              rule: hit.rule,
              preview: maskSecretValue(hit.secretForPreview),
            });
            continue;
          }
        }

        if (!isEnvReference(arg)) {
          const provider = matchProviderRule(arg);
          if (provider) {
            findings.push({
              server: serverName,
              location: `args[${i}]`,
              rule: provider.rule,
              preview: maskSecretValue(provider.rawMatch),
            });
          }
        }
      }
    }
  }

  return findings;
}

function redactUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return rawUrl;
  }

  if (parsed.password) {
    let decoded = parsed.password;
    try {
      decoded = decodeURIComponent(parsed.password);
    } catch {
      // keep raw
    }
    if (!isEnvReference(decoded)) {
      parsed.password = maskSecretValue(decoded);
    }
  }

  for (const [key, val] of Array.from(parsed.searchParams.entries())) {
    if (!SENSITIVE_QUERY_KEYS.has(key.toLowerCase())) continue;
    if (isEnvReference(val)) continue;
    const provider = matchProviderRule(val);
    if (provider || val.length >= 12) {
      parsed.searchParams.set(key, maskSecretValue(val));
    }
  }

  return parsed.toString();
}

export function redactMcpConfig(mcp: McpConfig): McpConfig {
  const redactedServers: McpConfig['servers'] = {};

  for (const [serverName, server] of Object.entries(mcp.servers)) {
    if (isHttpMcpServer(server)) {
      const nextHeaders = server.headers ? { ...server.headers } : undefined;
      if (nextHeaders) {
        for (const [k, v] of Object.entries(nextHeaders)) {
          if (
            checkKeyValueSecret(k, v, true) ||
            (SENSITIVE_KEY_PATTERN.test(k) && !isEnvReference(v) && !isLocalPathOrUrl(v))
          ) {
            nextHeaders[k] = maskSecretValue(v);
          }
        }
      }

      redactedServers[serverName] = {
        ...server,
        url: redactUrl(server.url),
        ...(nextHeaders ? { headers: nextHeaders } : {}),
      };
    } else {
      const nextEnv = server.env ? { ...server.env } : undefined;
      if (nextEnv) {
        for (const [k, v] of Object.entries(nextEnv)) {
          if (
            checkKeyValueSecret(k, v, false) ||
            (SENSITIVE_KEY_PATTERN.test(k) && !isEnvReference(v) && !isLocalPathOrUrl(v))
          ) {
            nextEnv[k] = maskSecretValue(v);
          }
        }
      }

      const nextArgs = server.args.map((arg) => {
        const eqIdx = arg.indexOf('=');
        if (eqIdx > 0) {
          const rawKey = arg.slice(0, eqIdx).replace(/^--+/, '');
          const rawVal = arg.slice(eqIdx + 1);
          if (
            checkKeyValueSecret(rawKey, rawVal, false) ||
            (SENSITIVE_KEY_PATTERN.test(rawKey) &&
              !isEnvReference(rawVal) &&
              !isLocalPathOrUrl(rawVal))
          ) {
            return `${arg.slice(0, eqIdx)}=${maskSecretValue(rawVal)}`;
          }
        }
        if (!isEnvReference(arg) && matchProviderRule(arg)) {
          return maskSecretValue(arg);
        }
        return arg;
      });

      redactedServers[serverName] = {
        ...server,
        args: nextArgs,
        ...(nextEnv ? { env: nextEnv } : {}),
      };
    }
  }

  return { servers: redactedServers };
}

export function redactSecretsInText(text: string): string {
  let out = text;

  // Mask known provider token prefixes anywhere in diff text
  const tokenPatterns = [...GITHUB_TOKEN_PATTERNS, ...API_KEY_PREFIX_PATTERNS];
  for (const baseRe of tokenPatterns) {
    const globalRe = new RegExp(baseRe.source, 'g');
    out = out.replace(globalRe, (match) => maskSecretValue(match));
  }

  // Mask URL credentials / sensitive query parameters
  out = out.replace(/https?:\/\/[^\s"'<>]+/gi, (rawUrl) => redactUrl(rawUrl));

  // Mask JSON key-value pairs with sensitive keys ("GITHUB_TOKEN": "...", "Authorization": "Bearer ...")
  out = out.replace(
    /"([^"\\]+)"(\s*:\s*)"([^"\\]*)"/g,
    (full, key: string, sep: string, val: string) => {
      if (checkKeyValueSecret(key, val, /^authorization$/i.test(key))) {
        return `"${key}"${sep}"${maskSecretValue(val)}"`;
      }
      return full;
    },
  );

  // Mask TOML key = "value" pairs with sensitive keys
  out = out.replace(
    /^(\s*["']?([A-Za-z0-9_.-]+)["']?\s*=\s*)"([^"\n]*)"/gm,
    (full, prefix: string, key: string, val: string) => {
      if (checkKeyValueSecret(key, val, /^authorization$/i.test(key))) {
        return `${prefix}"${maskSecretValue(val)}"`;
      }
      return full;
    },
  );

  // Mask CLI --sensitive-key=secret arguments
  out = out.replace(
    /(^|[\s"'])(--?[A-Za-z0-9_.-]+)=([^\s"']+)/gm,
    (full, prefix: string, flag: string, val: string) => {
      const rawKey = flag.replace(/^-+/, '');
      if (checkKeyValueSecret(rawKey, val, false)) {
        return `${prefix}${flag}=${maskSecretValue(val)}`;
      }
      return full;
    },
  );

  return out;
}
