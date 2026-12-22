import {
  isHttpMcpServer,
  RESERVED_MCP_SERVER_NAMES,
  type McpConfig,
} from '../types.js';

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

const PRIVATE_KEY_PATTERN = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/;

const SENSITIVE_KEY_PATTERN =
  /(?:TOKEN|SECRET|API[-_]?KEY|ACCESS[-_]?KEY|PASSWORD|PASSWD|AUTH|PRIVATE[-_]?KEY|CREDENTIAL)/i;

const SENSITIVE_QUERY_KEYS = new Set([
  'token',
  'access_token',
  'auth',
  'auth_token',
  'bearer',
  'client_secret',
  'api_key',
  'api-key',
  'apikey',
  'secret',
  'key',
  'password',
  'private_key',
  'session_token',
  'refresh_token',
  'id_token',
]);

// The scheme length is bounded so long runs like `a.a.a.` cannot make matching quadratic.
const URL_WITH_SCHEME_REGEX = /\b[a-z][a-z0-9+.-]{0,30}:\/\/[^\s"'<>]+/i;

export function maskSecretValue(value: string): string {
  // Already masked (text can be redacted more than once): keep it stable.
  if (/^.{0,4}\*{4}.{0,4}$/.test(value)) return value;
  // Showing 4 + 4 characters of a short secret would reveal most of it.
  if (value.length < 16) {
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
  // OpenCode references: {env:VAR}
  if (/^\{env:[A-Za-z_][A-Za-z0-9_]*\}$/.test(trimmed)) return true;

  // Auth header / key=val wrapper containing only an env placeholder (no extra real token text)
  const stripped = trimmed
    .replace(/^(?:Bearer|Basic)\s+/i, '')
    .replace(/\$\{[A-Za-z0-9_.:-]+\}/g, '')
    .replace(/\$[A-Za-z_][A-Za-z0-9_]*/g, '')
    .replace(/%[A-Za-z_][A-Za-z0-9_]*%/g, '')
    .replace(/\{env:[A-Za-z_][A-Za-z0-9_]*\}/g, '')
    .replace(/^[A-Za-z0-9_.-]+=/, '')
    .trim();
  if (stripped.length === 0 && /\$\{|[%$]|\{env:/.test(trimmed)) {
    return true;
  }

  // Angle-bracket placeholders like <YOUR_TOKEN>
  if (/^<[^>\s]{2,}>$/.test(trimmed)) return true;

  // Whole-value placeholder tokens (must not carry unrelated trailing secret payloads)
  if (/^(?:YOUR_|REPLACE_ME|CHANGEME)[A-Z0-9_ -]*$/i.test(trimmed)) return true;
  if (/^(?:[a-z0-9_-]*[_-])?(?:example|dummy|placeholder|changeme|replace_me)(?:[_-](?:here|value|token|key))?$/i.test(trimmed)) {
    return true;
  }

  // Repeated x or * masks (e.g., "xxxxxxxxxxxx", "****", or masked previews)
  if (/^(?:x+|\*+)$/i.test(trimmed)) return true;

  return false;
}

function matchAllProviderRules(
  value: string,
): Array<{ rule: string; rawMatch: string }> {
  const matches: Array<{ rule: string; rawMatch: string }> = [];
  for (const baseRe of GITHUB_TOKEN_PATTERNS) {
    const globalRe = new RegExp(baseRe.source, 'g');
    for (const m of value.matchAll(globalRe)) {
      matches.push({ rule: 'github-token', rawMatch: m[0] });
    }
  }
  for (const baseRe of API_KEY_PREFIX_PATTERNS) {
    const globalRe = new RegExp(baseRe.source, 'g');
    for (const m of value.matchAll(globalRe)) {
      matches.push({ rule: 'api-key-prefix', rawMatch: m[0] });
    }
  }
  const pk = PRIVATE_KEY_PATTERN.exec(value);
  if (pk) {
    matches.push({ rule: 'private-key', rawMatch: pk[0] });
  }
  return matches;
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
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
    return true;
  }
  if (/^(?:~\/|\.\.?[\\/]|\/|[A-Za-z]:[\\/])/.test(value)) {
    return true;
  }
  if (
    /[\\/]/.test(value) &&
    /\.(?:json|ya?ml|toml|pem|crt|key|txt|md|js|mjs|cjs|ts|py|sh|exe|cmd|bat|env|conf|cfg|ini|sock|db|sqlite)$/i.test(
      value,
    )
  ) {
    return true;
  }
  return false;
}

/** `{"apiKey":"x"}` or `{"Authorization":"Bearer x"}` passed whole in an argument or variable. */
function findSecretInJson(value: string): string | null {
  const pairs = /"([^"\\]{1,100})\\{0,3}"\s{0,8}:\s{0,8}\\{0,3}"([^"\\]+)/g;
  for (const [, key = '', inner = ''] of value.matchAll(pairs)) {
    if (!inner.includes('****') && checkKeyValueSecret(key, inner, true)) return inner;
  }
  return null;
}

function checkKeyValueSecret(
  key: string,
  value: string,
  isHeader: boolean,
): { rule: string; secretForPreview: string } | null {
  // Always check explicit provider patterns first so mixing `${VAR}` or `_dummy_` cannot hide a real token
  const provider = matchProviderRule(value);
  if (provider) {
    return { rule: provider.rule, secretForPreview: provider.rawMatch };
  }

  const inJson = findSecretInJson(value);
  if (inJson) return { rule: 'sensitive-key', secretForPreview: inJson };

  if (isEnvReference(value)) return null;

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
    (SENSITIVE_KEY_PATTERN.test(key) || (isHeader && /^cookie$/i.test(key))) &&
    value.length >= 12 &&
    // A header followed by more text (`Bearer x --config ./a.json`) is not a path.
    ((isHeader && /\s/.test(value)) || !isLocalPathOrUrl(value))
  ) {
    return { rule: 'sensitive-key', secretForPreview: value };
  }

  return null;
}

/** `--flag` or `-f`; a random token can start with a single dash too. */
function looksLikeFlag(arg: string): boolean {
  return /^(?:--|-[A-Za-z]{0,15}$)/.test(arg);
}

interface HeaderArg {
  prefix: string;
  name: string;
  value: string;
}

/**
 * Parses an HTTP header given as one CLI argument, as `mcp-remote` and curl take it:
 * `--header "Authorization: Bearer x"`, `--header=X-Api-Key:x`. A bare `name:value`
 * is only a header after such a flag (`my-auth:1.2.3-alpine` is a Docker image).
 */
function parseHeaderArg(arg: string, previousArg: string | undefined): HeaderArg | null {
  const match = /^((?:--?header=)?)([A-Za-z][A-Za-z0-9-]*):(\s*)(\S.*)$/is.exec(arg);
  if (!match) return null;
  const [, flag = '', name = '', space = '', value = ''] = match;
  const isHeader =
    flag !== '' ||
    space !== '' ||
    /^authorization$/i.test(name) ||
    /^(?:--?header|-H)$/.test(previousArg ?? '');
  if (!isHeader || value.startsWith('//')) return null;
  return { prefix: `${flag}${name}:${space}`, name, value };
}

function parseUrlForScanning(rawUrl: string): URL | null {
  try {
    return new URL(rawUrl);
  } catch {
    // Sanitize ${...} placeholders ONLY in the authority host/port segment so ${PASS} is preserved
    const sanitized = rawUrl.replace(
      /^([a-z][a-z0-9+.-]*:\/\/(?:[^/?#@]*@)?)([^/?#]*)/i,
      (_full, prefix: string, hostPort: string) =>
        `${prefix}${hostPort
          .replace(/:\$\{[A-Za-z0-9_.:-]+\}/g, ':0')
          .replace(/\$\{[A-Za-z0-9_.:-]+\}/g, 'env-host')}`,
    );
    try {
      return new URL(sanitized);
    } catch {
      return null;
    }
  }
}

function scanUrlSecrets(
  serverName: string,
  rawUrl: string,
  locationPrefix = 'url',
): SecretFinding[] {
  const findings: SecretFinding[] = [];
  const parsed = parseUrlForScanning(rawUrl);
  if (!parsed) {
    const provider = matchProviderRule(rawUrl);
    if (provider) {
      findings.push({
        server: serverName,
        location: locationPrefix,
        rule: provider.rule,
        preview: maskSecretValue(provider.rawMatch),
      });
    }
    return findings;
  }

  for (const pathProvider of matchAllProviderRules(parsed.pathname)) {
    findings.push({
      server: serverName,
      location: `${locationPrefix} (path)`,
      rule: pathProvider.rule,
      preview: maskSecretValue(pathProvider.rawMatch),
    });
  }

  if (parsed.username) {
    let decodedUser = parsed.username;
    try {
      decodedUser = decodeURIComponent(parsed.username);
    } catch {
      // keep raw
    }
    const provider = matchProviderRule(decodedUser);
    if (provider) {
      findings.push({
        server: serverName,
        location: `${locationPrefix} (username)`,
        rule: provider.rule,
        preview: maskSecretValue(provider.rawMatch),
      });
    } else if (!parsed.password && decodedUser.length >= 20 && !isEnvReference(decodedUser)) {
      findings.push({
        server: serverName,
        location: `${locationPrefix} (username)`,
        rule: 'url-credential',
        preview: maskSecretValue(decodedUser),
      });
    }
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
        location: `${locationPrefix} (password)`,
        rule: 'url-credential',
        preview: maskSecretValue(decodedPassword),
      });
    }
  }

  for (const [paramKey, paramVal] of parsed.searchParams.entries()) {
    const provider = matchProviderRule(paramVal);
    if (provider) {
      findings.push({
        server: serverName,
        location: `${locationPrefix}?${paramKey}`,
        rule: provider.rule,
        preview: maskSecretValue(provider.rawMatch),
      });
      continue;
    }

    const isSensitiveParam =
      SENSITIVE_QUERY_KEYS.has(paramKey.toLowerCase()) ||
      SENSITIVE_KEY_PATTERN.test(paramKey);
    if (isSensitiveParam && !isEnvReference(paramVal) && paramVal.length >= 12) {
      findings.push({
        server: serverName,
        location: `${locationPrefix}?${paramKey}`,
        rule: 'url-query-secret',
        preview: maskSecretValue(paramVal),
      });
    }
  }

  const rawHash = parsed.hash.replace(/^#/, '');
  if (rawHash) {
    const hashParams = new URLSearchParams(rawHash.includes('=') ? rawHash : '');
    let matchedInHashParams = false;
    for (const [paramKey, paramVal] of hashParams.entries()) {
      const provider = matchProviderRule(paramVal);
      if (provider) {
        findings.push({
          server: serverName,
          location: `${locationPrefix}#${paramKey}`,
          rule: provider.rule,
          preview: maskSecretValue(provider.rawMatch),
        });
        matchedInHashParams = true;
        continue;
      }
      const isSensitiveParam =
        SENSITIVE_QUERY_KEYS.has(paramKey.toLowerCase()) ||
        SENSITIVE_KEY_PATTERN.test(paramKey);
      if (isSensitiveParam && !isEnvReference(paramVal) && paramVal.length >= 12) {
        findings.push({
          server: serverName,
          location: `${locationPrefix}#${paramKey}`,
          rule: 'url-fragment-secret',
          preview: maskSecretValue(paramVal),
        });
        matchedInHashParams = true;
      }
    }
    if (!matchedInHashParams) {
      for (const hit of matchAllProviderRules(rawHash)) {
        findings.push({
          server: serverName,
          location: `${locationPrefix} (fragment)`,
          rule: hit.rule,
          preview: maskSecretValue(hit.rawMatch),
        });
      }
    }
  }

  return findings;
}

function scanEmbeddedUrlInValue(
  serverName: string,
  location: string,
  rawValue: string,
): SecretFinding[] {
  const findings: SecretFinding[] = [];
  const globalUrlRe = new RegExp(URL_WITH_SCHEME_REGEX.source, 'gi');
  for (const match of rawValue.matchAll(globalUrlRe)) {
    findings.push(...scanUrlSecrets(serverName, match[0], location));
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
          } else {
            findings.push(
              ...scanEmbeddedUrlInValue(serverName, `headers.${headerKey}`, headerVal),
            );
          }
        }
      }

      findings.push(...scanUrlSecrets(serverName, server.url));
    } else {
      const cmdProvider = matchProviderRule(server.command);
      if (cmdProvider) {
        findings.push({
          server: serverName,
          location: 'command',
          rule: cmdProvider.rule,
          preview: maskSecretValue(cmdProvider.rawMatch),
        });
      } else {
        findings.push(
          ...scanEmbeddedUrlInValue(serverName, 'command', server.command),
        );
      }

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
          } else {
            findings.push(
              ...scanEmbeddedUrlInValue(serverName, `env.${envKey}`, envVal),
            );
          }
        }
      }

      for (let i = 0; i < server.args.length; i += 1) {
        const arg = server.args[i] ?? '';
        const header = parseHeaderArg(arg, server.args[i - 1]);
        const headerHit = header && checkKeyValueSecret(header.name, header.value, true);
        if (headerHit) {
          findings.push({
            server: serverName,
            location: `args[${i}]`,
            rule: headerHit.rule,
            preview: maskSecretValue(headerHit.secretForPreview),
          });
          continue;
        }
        const jsonSecret = findSecretInJson(arg);
        if (jsonSecret) {
          findings.push({
            server: serverName,
            location: `args[${i}]`,
            rule: 'sensitive-key',
            preview: maskSecretValue(jsonSecret),
          });
          continue;
        }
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
          const urlHits = scanEmbeddedUrlInValue(serverName, `args[${i}]`, rawVal);
          if (urlHits.length > 0) {
            findings.push(...urlHits);
            continue;
          }
        }

        // Two-arg CLI flag form: ["--api-key", "<secret>"]
        if (eqIdx === -1 && /^--?[A-Za-z0-9_.-]+$/.test(arg) && i + 1 < server.args.length) {
          const nextArg = server.args[i + 1] ?? '';
          if (nextArg && !looksLikeFlag(nextArg)) {
            const flagKey = arg.replace(/^-+/, '');
            const pairHit = checkKeyValueSecret(flagKey, nextArg, false);
            if (pairHit) {
              findings.push({
                server: serverName,
                location: `args[${i + 1}]`,
                rule: pairHit.rule,
                preview: maskSecretValue(pairHit.secretForPreview),
              });
              i += 1;
              continue;
            }
          }
        }

        const provider = matchProviderRule(arg);
        if (provider) {
          findings.push({
            server: serverName,
            location: `args[${i}]`,
            rule: provider.rule,
            preview: maskSecretValue(provider.rawMatch),
          });
          continue;
        }

        findings.push(...scanEmbeddedUrlInValue(serverName, `args[${i}]`, arg));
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
    // Regex fallback for URLs with ${PORT} or template placeholders where URL() throws
    let replaced = rawUrl.replace(
      /^([a-z][a-z0-9+.-]*:\/\/)([^:@\/\s]+):([^@\/\s]+)@/i,
      (full, scheme: string, user: string, pass: string) => {
        if (isEnvReference(pass)) return full;
        return `${scheme}${user}:${maskSecretValue(pass)}@`;
      },
    );
    replaced = replaced.replace(
      /^([a-z][a-z0-9+.-]*:\/\/)([^:@\/\s]+)@/i,
      (full, scheme: string, user: string) => {
        const prov = matchProviderRule(user);
        if (prov || (user.length >= 20 && !isEnvReference(user))) {
          return `${scheme}${maskSecretValue(prov ? prov.rawMatch : user)}@`;
        }
        return full;
      },
    );
    replaced = replaced.replace(
      /([?&#]([^=&#\s]+)=)([^&#\s]+)/gi,
      (full, prefix: string, paramKey: string, rawParamVal: string) => {
        let decoded = rawParamVal;
        try {
          decoded = decodeURIComponent(rawParamVal);
        } catch {
          // keep raw
        }
        const cleanKey = paramKey.replace(/^\?/, '');
        const prov = matchProviderRule(decoded);
        if (prov) {
          return `${prefix}${maskSecretValue(prov.rawMatch)}`;
        }
        const isSensitiveParam =
          SENSITIVE_QUERY_KEYS.has(cleanKey.toLowerCase()) ||
          SENSITIVE_KEY_PATTERN.test(cleanKey);
        if (isSensitiveParam && !isEnvReference(decoded) && decoded.length >= 12) {
          return `${prefix}${maskSecretValue(decoded)}`;
        }
        return full;
      },
    );
    for (const baseRe of [...GITHUB_TOKEN_PATTERNS, ...API_KEY_PREFIX_PATTERNS]) {
      replaced = replaced.replace(new RegExp(baseRe.source, 'g'), (m) =>
        maskSecretValue(m),
      );
    }
    return replaced;
  }

  let changed = false;

  for (const pathProvider of matchAllProviderRules(parsed.pathname)) {
    parsed.pathname = parsed.pathname.replace(
      pathProvider.rawMatch,
      maskSecretValue(pathProvider.rawMatch),
    );
    changed = true;
  }

  if (parsed.username) {
    let decodedUser = parsed.username;
    try {
      decodedUser = decodeURIComponent(parsed.username);
    } catch {
      // keep raw
    }
    const prov = matchProviderRule(decodedUser);
    if (prov || (!parsed.password && decodedUser.length >= 20 && !isEnvReference(decodedUser))) {
      parsed.username = maskSecretValue(prov ? prov.rawMatch : decodedUser);
      changed = true;
    }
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
      changed = true;
    }
  }

  for (const [key, val] of Array.from(parsed.searchParams.entries())) {
    const provider = matchProviderRule(val);
    if (provider) {
      parsed.searchParams.set(key, maskSecretValue(provider.rawMatch));
      changed = true;
      continue;
    }
    const isSensitiveParam =
      SENSITIVE_QUERY_KEYS.has(key.toLowerCase()) ||
      SENSITIVE_KEY_PATTERN.test(key);
    if (isSensitiveParam && !isEnvReference(val) && val.length >= 12) {
      parsed.searchParams.set(key, maskSecretValue(val));
      changed = true;
    }
  }

  if (parsed.hash) {
    let nextHash = parsed.hash.replace(
      /([#&]([^=&#\s]+)=)([^&#\s]+)/gi,
      (full, prefix: string, key: string, rawVal: string) => {
        let decoded = rawVal;
        try {
          decoded = decodeURIComponent(rawVal);
        } catch {
          // keep raw
        }
        const cleanKey = key.replace(/^\?/, '');
        const provider = matchProviderRule(decoded);
        if (provider) {
          return `${prefix}${maskSecretValue(provider.rawMatch)}`;
        }
        const isSensitiveParam =
          SENSITIVE_QUERY_KEYS.has(cleanKey.toLowerCase()) ||
          SENSITIVE_KEY_PATTERN.test(cleanKey);
        if (isSensitiveParam && !isEnvReference(decoded) && decoded.length >= 12) {
          return `${prefix}${maskSecretValue(decoded)}`;
        }
        return full;
      },
    );
    for (const hit of matchAllProviderRules(nextHash)) {
      nextHash = nextHash.replace(hit.rawMatch, maskSecretValue(hit.rawMatch));
    }
    if (nextHash !== parsed.hash) {
      parsed.hash = nextHash;
      changed = true;
    }
  }

  return changed ? parsed.toString() : rawUrl;
}

function redactAnyEmbeddedUrl(value: string): string {
  return value.replace(
    /\b[a-z][a-z0-9+.-]{0,30}:\/\/[^\s"'<>]+/gi,
    (rawUrl) => redactUrl(rawUrl),
  );
}

export function redactMcpConfig(mcp: McpConfig): McpConfig {
  const redactedServers: McpConfig['servers'] = Object.create(null);

  for (const [serverName, server] of Object.entries(mcp.servers)) {
    if (RESERVED_MCP_SERVER_NAMES.has(serverName)) continue;
    if (isHttpMcpServer(server)) {
      const nextHeaders = server.headers ? { ...server.headers } : undefined;
      if (nextHeaders) {
        for (const [k, v] of Object.entries(nextHeaders)) {
          if (checkKeyValueSecret(k, v, true)) {
            nextHeaders[k] = maskSecretValue(v);
          } else {
            nextHeaders[k] = redactAnyEmbeddedUrl(v);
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
          if (checkKeyValueSecret(k, v, false)) {
            nextEnv[k] = maskSecretValue(v);
          } else {
            nextEnv[k] = redactAnyEmbeddedUrl(v);
          }
        }
      }

      const nextArgs = [...server.args];
      for (let i = 0; i < nextArgs.length; i += 1) {
        const arg = nextArgs[i] ?? '';
        const header = parseHeaderArg(arg, nextArgs[i - 1]);
        if (header && checkKeyValueSecret(header.name, header.value, true)) {
          nextArgs[i] = `${header.prefix}${maskSecretValue(header.value)}`;
          continue;
        }
        if (findSecretInJson(arg)) {
          nextArgs[i] = maskSecretValue(arg);
          continue;
        }
        const eqIdx = arg.indexOf('=');
        if (eqIdx > 0) {
          const rawKey = arg.slice(0, eqIdx).replace(/^--+/, '');
          const rawVal = arg.slice(eqIdx + 1);
          if (checkKeyValueSecret(rawKey, rawVal, false)) {
            nextArgs[i] = `${arg.slice(0, eqIdx)}=${maskSecretValue(rawVal)}`;
            continue;
          }
          nextArgs[i] = `${arg.slice(0, eqIdx)}=${redactAnyEmbeddedUrl(rawVal)}`;
          continue;
        }

        if (eqIdx === -1 && /^--?[A-Za-z0-9_.-]+$/.test(arg) && i + 1 < nextArgs.length) {
          const nextArg = nextArgs[i + 1] ?? '';
          if (nextArg && !looksLikeFlag(nextArg)) {
            const flagKey = arg.replace(/^-+/, '');
            if (checkKeyValueSecret(flagKey, nextArg, false)) {
              nextArgs[i + 1] = maskSecretValue(nextArg);
              i += 1;
              continue;
            }
          }
        }

        if (matchProviderRule(arg)) {
          nextArgs[i] = maskSecretValue(arg);
          continue;
        }
        nextArgs[i] = redactAnyEmbeddedUrl(arg);
      }

      const nextCommand = matchProviderRule(server.command)
        ? maskSecretValue(server.command)
        : redactAnyEmbeddedUrl(server.command);

      redactedServers[serverName] = {
        ...server,
        command: nextCommand,
        args: nextArgs,
        ...(nextEnv ? { env: nextEnv } : {}),
      };
    }
  }

  return { servers: redactedServers };
}

/** Masks secrets in any text dotai shows: diffs, errors and audit messages. */
export function redactSecretsInText(text: string): string {
  const escapedJson = redactKnownSecrets(text).replace(
    /(\\"([^"\\]{1,100})\\"\s{0,8}:\s{0,8}\\")([^"\\]+)/g,
    (full, prefix: string, key: string, value: string) =>
      checkKeyValueSecret(key, value, true) ? `${prefix}${maskSecretValue(value)}` : full,
  );
  const cookies = escapedJson.replace(
    /(\bcookie["']?[ \t]{0,8}[:=][ \t]{0,8}")((?:[^"\\\n]|\\.)+)/gi,
    (full, prefix: string, value: string) =>
      checkKeyValueSecret('cookie', value, true) ? `${prefix}${maskSecretValue(value)}` : full,
  );
  return redactHeaderText(cookies);
}

/** Masks `Name: value` headers inside a CLI argument or a server's error text. */
function redactHeaderText(text: string): string {
  const names = /\b([a-z][a-z0-9-]{0,60})[ \t]{0,8}:[ \t]{0,8}/gi;
  let out = '';
  let last = 0;
  for (let match = names.exec(text); match; match = names.exec(text)) {
    const name = match[1]!;
    const isHeaderName = /^(?:authorization|cookie)$/i.test(name) || (name.includes('-') && SENSITIVE_KEY_PATTERN.test(name));
    if (!isHeaderName && !SENSITIVE_KEY_PATTERN.test(name)) continue;
    // A header value runs to the closing quote, whatever its scheme. A plain word
    // ("token: ...") may be prose: there only one long word with a digit counts.
    const valueRe = isHeaderName ? /[^"'\\\r\n]+/y : /(?=[^\s"'\\]{0,200}\d)[^\s"'\\]{12,}/y;
    valueRe.lastIndex = names.lastIndex;
    const value = valueRe.exec(text)?.[0];
    if (!value) continue;
    const valueStart = names.lastIndex;
    // Always move past the value: scanning it again per name would be quadratic.
    names.lastIndex = valueRe.lastIndex;
    if (!checkKeyValueSecret(name, value, true)) continue;
    out += text.slice(last, valueStart) + maskSecretValue(value);
    last = names.lastIndex;
  }
  return out + text.slice(last);
}

/**
 * The high-confidence part of `redactSecretsInText`. `dotai add` uses it to reject
 * files, where the sample headers of ordinary documentation must not count.
 */
export function redactKnownSecrets(text: string): string {
  let out = text;

  // Mask PEM private key blocks (multiline raw or JSON-escaped)
  out = out.replace(
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----(?:\\n|\r?\n|[^"'\n])*(?:-----END [A-Z0-9 ]*PRIVATE KEY-----)?/g,
    '[REDACTED_PRIVATE_KEY]',
  );

  // Mask known provider token prefixes anywhere in diff text
  const tokenPatterns = [...GITHUB_TOKEN_PATTERNS, ...API_KEY_PREFIX_PATTERNS];
  for (const baseRe of tokenPatterns) {
    const globalRe = new RegExp(baseRe.source, 'g');
    out = out.replace(globalRe, (match) => maskSecretValue(match));
  }

  // Mask URL credentials / sensitive query parameters for any URI scheme
  out = out.replace(/\b[a-z][a-z0-9+.-]{0,30}:\/\/[^\s"'<>]+/gi, (rawUrl) => redactUrl(rawUrl));

  // Mask JSON key-value pairs with sensitive keys (supports escaped characters inside string values)
  out = out.replace(
    /"([^"\\]+)"(\s*:\s*)"((?:[^"\\]|\\.)*)"/g,
    (full, key: string, sep: string, val: string) => {
      if (checkKeyValueSecret(key, val, /^authorization$/i.test(key))) {
        return `"${key}"${sep}"${maskSecretValue(val)}"`;
      }
      return full;
    },
  );

  // Mask TOML key = "value" or key = 'value' pairs with sensitive keys
  out = out.replace(
    /^([ \t]*["']?([A-Za-z0-9_.-]+)["']?[ \t]*=[ \t]*)"((?:[^"\n\\]|\\.)*)"/gm,
    (full, prefix: string, key: string, val: string) => {
      if (checkKeyValueSecret(key, val, /^authorization$/i.test(key))) {
        return `${prefix}"${maskSecretValue(val)}"`;
      }
      return full;
    },
  );
  out = out.replace(
    /^([ \t]*["']?([A-Za-z0-9_.-]+)["']?[ \t]*=[ \t]*)'([^'\n]*)'/gm,
    (full, prefix: string, key: string, val: string) => {
      if (checkKeyValueSecret(key, val, /^authorization$/i.test(key))) {
        return `${prefix}'${maskSecretValue(val)}'`;
      }
      return full;
    },
  );

  // Mask two-arg CLI flags in arrays: ["--api-key", "<secret>"] and ['--api-key', '<secret>']
  out = out.replace(
    /("(--?[A-Za-z0-9_.-]+)"\s*,\s*)"((?!--|-[A-Za-z]{1,15}")(?:[^"\\]|\\.)+)"/g,
    (full, prefix: string, flag: string, val: string) => {
      const rawKey = flag.replace(/^-+/, '');
      if (checkKeyValueSecret(rawKey, val, false)) {
        return `${prefix}"${maskSecretValue(val)}"`;
      }
      return full;
    },
  );
  out = out.replace(
    /('(--?[A-Za-z0-9_.-]+)'\s*,\s*)'((?!--|-[A-Za-z]{1,15}')[^']+)'/g,
    (full, prefix: string, flag: string, val: string) => {
      const rawKey = flag.replace(/^-+/, '');
      if (checkKeyValueSecret(rawKey, val, false)) {
        return `${prefix}'${maskSecretValue(val)}'`;
      }
      return full;
    },
  );

  // Mask quoted inline CLI arguments that may contain spaces, e.g. "--api-key=super secret value" or '--api-key=...'
  out = out.replace(
    /"((?:--?)?[A-Za-z0-9_.-]+)=((?:[^"\\]|\\.)+)"/g,
    (full, flag: string, val: string) => {
      const rawKey = flag.replace(/^-+/, '');
      if (checkKeyValueSecret(rawKey, val, false)) {
        return `"${flag}=${maskSecretValue(val)}"`;
      }
      return full;
    },
  );
  out = out.replace(
    /'((?:--?)?[A-Za-z0-9_.-]+)=([^'\n]+)'/g,
    (full, flag: string, val: string) => {
      const rawKey = flag.replace(/^-+/, '');
      if (checkKeyValueSecret(rawKey, val, false)) {
        return `'${flag}=${maskSecretValue(val)}'`;
      }
      return full;
    },
  );

  // Mask inline CLI --sensitive-key=secret and bare ENV=secret arguments
  out = out.replace(
    /(^|[\s"'])((?:--?)?[A-Za-z0-9_.-]+)=([^\s"']+)/gm,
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
