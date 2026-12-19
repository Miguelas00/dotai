import { z } from 'zod';

export const SUPPORTED_TARGETS = [
  'cursor',
  'claude',
  'gemini',
  'copilot',
  'codex',
  'antigravity',
  'windsurf',
  'cline',
  'zed',
  'opencode',
] as const;

export type TargetName = (typeof SUPPORTED_TARGETS)[number];

export type SyncScope = 'project' | 'global';

export const GLOBAL_SUPPORTED_TARGETS = [
  'cursor',
  'claude',
  'gemini',
  'codex',
  'antigravity',
  'opencode',
] as const satisfies readonly TargetName[];

export const TargetNameSchema = z.enum(SUPPORTED_TARGETS);

export function parseTargetsOption(
  value?: string,
  scope: SyncScope = 'project',
): TargetName[] | undefined {
  if (!value) return undefined;
  const parts = value
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  const targets: TargetName[] = [];
  for (const part of parts) {
    const parsed = TargetNameSchema.safeParse(part);
    if (!parsed.success) {
      throw new Error(
        `Unknown target "${part}". Supported targets: ${SUPPORTED_TARGETS.join(', ')}`,
      );
    }
    if (
      scope === 'global' &&
      !(GLOBAL_SUPPORTED_TARGETS as readonly string[]).includes(parsed.data)
    ) {
      throw new Error(
        `Target "${parsed.data}" is not supported with --global. Supported global targets: ${GLOBAL_SUPPORTED_TARGETS.join(', ')}`,
      );
    }
    if (!targets.includes(parsed.data)) {
      targets.push(parsed.data);
    }
  }
  return targets;
}

export const DotaiConfigSchema = z.object({
  targets: z.array(TargetNameSchema).min(1).default([...SUPPORTED_TARGETS]),
  rulesDir: z.string().min(1).default('rules'),
  skillsDir: z.string().min(1).default('skills'),
  mcpFile: z.string().min(1).default('mcp.json'),
  ignoreFile: z.string().min(1).default('ignore'),
});

export type DotaiConfig = z.infer<typeof DotaiConfigSchema>;

export const McpStdioServerSchema = z.object({
  command: z.string().min(1),
  args: z.array(z.string()).default([]),
  env: z.record(z.string(), z.string()).optional(),
  disabled: z.boolean().optional(),
});

export const McpHttpServerSchema = z.object({
  url: z
    .string()
    .refine((u) => isValidHttpMcpUrl(u), {
      message: 'HTTP MCP server URL must be a valid http:// or https:// URL.',
    }),
  headers: z.record(z.string(), z.string()).optional(),
  disabled: z.boolean().optional(),
});

export const RESERVED_MCP_SERVER_NAMES = new Set([
  '__proto__',
  'constructor',
  'prototype',
  '.',
  '..',
]);

export function isValidHttpMcpUrl(raw: string): boolean {
  if (!/^https?:\/\//i.test(raw)) return false;
  const sanitized = raw.replace(/\$\{[A-Za-z0-9_.:-]+\}/g, '0');
  try {
    const parsed = new URL(sanitized);
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      parsed.hostname.length > 0
    );
  } catch {
    return false;
  }
}

export const McpServerConfigSchema = z.union([
  McpStdioServerSchema,
  McpHttpServerSchema,
]);

export type McpStdioServer = z.infer<typeof McpStdioServerSchema>;
export type McpHttpServer = z.infer<typeof McpHttpServerSchema>;
export type McpServerConfig = z.infer<typeof McpServerConfigSchema>;

export const McpConfigSchema = z
  .unknown()
  .superRefine((val, ctx) => {
    if (!val || typeof val !== 'object' || Array.isArray(val)) return;
    const rec = val as Record<string, unknown>;
    const rawMap = rec.servers ?? rec.mcpServers;
    if (rawMap && typeof rawMap === 'object' && !Array.isArray(rawMap)) {
      for (const key of Object.keys(rawMap as Record<string, unknown>)) {
        if (RESERVED_MCP_SERVER_NAMES.has(key)) {
          ctx.addIssue({
            code: 'custom',
            path: ['servers', key],
            message: `Reserved MCP server name "${key}" is not allowed.`,
          });
        }
      }
    }
  })
  .transform((val) => {
    if (
      val &&
      typeof val === 'object' &&
      !Array.isArray(val) &&
      !('servers' in val) &&
      'mcpServers' in val
    ) {
      return {
        ...(val as Record<string, unknown>),
        servers: (val as Record<string, unknown>).mcpServers,
      };
    }
    return val;
  })
  .pipe(
    z.object({
      servers: z.record(z.string(), McpServerConfigSchema).default({}),
    }),
  );

export type McpConfig = z.infer<typeof McpConfigSchema>;

export interface TargetFilter {
  /** Only generate for these targets */
  targets?: TargetName[];
  /** Generate for every target except these */
  exclude?: TargetName[];
}

/**
 * Validates raw `targets`/`exclude` frontmatter values. Throws a descriptive
 * error naming `sourceLabel` (path relative to .dotai/) when they are invalid.
 */
export function resolveTargetFilter(
  raw: { targets?: string[]; exclude?: string[] },
  sourceLabel: string,
): TargetFilter {
  if (raw.targets !== undefined && raw.exclude !== undefined) {
    throw new Error(
      `${sourceLabel}: use either "targets" or "exclude", not both "targets" and "exclude".`,
    );
  }
  if (raw.targets !== undefined && raw.targets.length === 0) {
    throw new Error(
      `${sourceLabel}: "targets" is empty, so this file would not be generated anywhere. Remove the key or list at least one target.`,
    );
  }

  const validate = (names: string[]): TargetName[] => {
    const result: TargetName[] = [];
    for (const name of names) {
      const parsed = TargetNameSchema.safeParse(name);
      if (!parsed.success) {
        throw new Error(
          `Unknown target "${name}" in ${sourceLabel}. Supported targets: ${SUPPORTED_TARGETS.join(', ')}`,
        );
      }
      if (!result.includes(parsed.data)) result.push(parsed.data);
    }
    return result;
  };

  const filter: TargetFilter = {};
  if (raw.targets !== undefined) filter.targets = validate(raw.targets);
  if (raw.exclude !== undefined) filter.exclude = validate(raw.exclude);
  return filter;
}

export function appliesToTarget(filter: TargetFilter, target: TargetName): boolean {
  if (filter.targets) return filter.targets.includes(target);
  if (filter.exclude) return !filter.exclude.includes(target);
  return true;
}

export interface RuleDocument extends TargetFilter {
  slug: string;
  filePath: string;
  description: string;
  globs: string[];
  alwaysApply: boolean;
  content: string;
}

export interface SkillFile {
  /** POSIX-style path relative to the skill directory (e.g. "SKILL.md" or "scripts/run.py") */
  relativePath: string;
  content: string;
  /** Raw bytes for binary skill assets (images, archives, etc.) */
  binaryContent?: Buffer;
}

export interface SkillDocument extends TargetFilter {
  slug: string;
  dirPath: string;
  files: SkillFile[];
}

export interface SourceBundle {
  rootDir: string;
  dotaiDir: string;
  config: DotaiConfig;
  rules: RuleDocument[];
  skills: SkillDocument[];
  mcp: McpConfig;
  ignorePatterns: string[];
}

export interface GeneratedFile {
  /** POSIX-style relative path from project root (e.g. ".cursor/mcp.json") */
  relativePath: string;
  content: string;
  /** Raw bytes when copying binary skill assets without UTF-8 re-encoding */
  binaryContent?: Buffer;
  target: TargetName;
  /** Additional targets that share this exact generated path in the same scope */
  sharedTargets?: TargetName[];
  kind: 'rule' | 'mcp' | 'skill' | 'ignore';
  /** Optional source path relative to .dotai/ (used when importing conflicts back) */
  sourceRelativePath?: string;
  /** Optional top-level JSON key to merge safely instead of replacing the entire file */
  mergeJsonKey?: string;
  /**
   * Paths (same root as relativePath) whose presence means the user keeps this
   * config elsewhere; sync then reports a conflict and never writes the file.
   */
  conflictsWith?: string[];
}

export interface TargetAdapter {
  name: TargetName;
  label: string;
  generate(bundle: SourceBundle, scope?: SyncScope): GeneratedFile[];
}

export function isHttpMcpServer(server: McpServerConfig): server is McpHttpServer {
  return 'url' in server;
}
