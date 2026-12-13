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
] as const;

export type TargetName = (typeof SUPPORTED_TARGETS)[number];

export type SyncScope = 'project' | 'global';

export const GLOBAL_SUPPORTED_TARGETS = [
  'cursor',
  'claude',
  'gemini',
  'codex',
  'antigravity',
] as const satisfies readonly TargetName[];

export const TargetNameSchema = z.enum(SUPPORTED_TARGETS);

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
  env: z.record(z.string()).optional(),
  disabled: z.boolean().optional(),
});

export const McpHttpServerSchema = z.object({
  url: z.string().url(),
  headers: z.record(z.string()).optional(),
  disabled: z.boolean().optional(),
});

export const McpServerConfigSchema = z.union([
  McpStdioServerSchema,
  McpHttpServerSchema,
]);

export type McpStdioServer = z.infer<typeof McpStdioServerSchema>;
export type McpHttpServer = z.infer<typeof McpHttpServerSchema>;
export type McpServerConfig = z.infer<typeof McpServerConfigSchema>;

export const McpConfigSchema = z.preprocess(
  (val) => {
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
  },
  z.object({
    servers: z.record(McpServerConfigSchema).default({}),
  }),
);

export type McpConfig = z.infer<typeof McpConfigSchema>;

export interface RuleDocument {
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
}

export interface SkillDocument {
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
  target: TargetName;
  kind: 'rule' | 'mcp' | 'skill' | 'ignore';
  /** Optional source path relative to .dotai/ (used when importing conflicts back) */
  sourceRelativePath?: string;
  /** Optional top-level JSON key to merge safely instead of replacing the entire file */
  mergeJsonKey?: string;
}

export interface TargetAdapter {
  name: TargetName;
  label: string;
  generate(bundle: SourceBundle, scope?: SyncScope): GeneratedFile[];
}

export function isHttpMcpServer(server: McpServerConfig): server is McpHttpServer {
  return 'url' in server;
}
