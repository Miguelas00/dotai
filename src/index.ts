export * from './types.js';
export { parseRuleMarkdown, formatFrontmatter, stripBom } from './core/frontmatter.js';
export { loadSourceBundle, DOTAI_DIR_NAME } from './core/loader.js';
export {
  computeLineDiff,
  compactDiffLines,
  type DiffLine,
} from './core/diff.js';
export {
  promptSyncConflict,
  promptImportConflict,
  type ConflictDecision,
  type SyncConflictInfo,
  type ImportConflictDecision,
  type ImportSkillConflictInfo,
} from './core/prompt.js';
export {
  ADAPTERS,
  MULTI_RULE_DIRS,
  LEGACY_PROJECT_DIRS,
  SKILL_TARGET_DIRS,
  GLOBAL_MULTI_RULE_DIRS,
  GLOBAL_SKILL_TARGET_DIRS,
  generateFilesForTargets,
} from './adapters/index.js';
export { runInit, type InitOptions, type InitResult } from './commands/init.js';
export {
  runSync,
  type SyncOptions,
  type SyncResult,
  type SyncFileResult,
  type FileSyncStatus,
  type ConflictPolicy,
} from './commands/sync.js';
export {
  runImport,
  type ImportOptions,
  type ImportResult,
} from './commands/import.js';
export {
  startWatch,
  type WatchOptions,
  type WatchHandle,
} from './commands/watch.js';
export {
  runAudit,
  type AuditSeverity,
  type AuditFindingCode,
  type AuditFinding,
  type TargetBudget,
  type AuditOptions,
  type AuditResult,
} from './commands/audit.js';
export {
  startUiServer,
  type UiServerOptions,
  type UiServerHandle,
} from './commands/ui.js';
export {
  scanMcpSecrets,
  redactMcpConfig,
  redactSecretsInText,
  maskSecretValue,
  isEnvReference,
  type SecretFinding,
} from './core/secrets.js';
export {
  checkMarkdownDrift,
  loadPackageScripts,
  extractInlineCodeSpans,
  type DriftIssue,
} from './core/drift.js';
export {
  detectInstalledTools,
  inspectDotaiState,
  runMigration,
  type DetectedTool,
  type DotaiDashboardState,
  type MigrationOptions,
  type MigrationResult,
} from './core/detect.js';
export {
  scanHiddenUnicode,
  stripHiddenUnicode,
  type HiddenUnicodeCategory,
  type HiddenUnicodeFinding,
} from './core/unicode.js';
export {
  scanMcpSupplyChain,
  type SupplyChainFinding,
} from './core/supply-chain.js';
export {
  runLock,
  type LockOptions,
  type LockResult,
} from './commands/lock.js';
export {
  LOCKFILE_NAME,
  DotaiLockfileSchema,
  computeCanonicalHash,
  computeTextHash,
  buildLockfile,
  readLockfile,
  writeLockfile,
  verifyLockfile,
  type DotaiLockfile,
  type LockDriftItem,
} from './core/lockfile.js';
export {
  probeMcpServers,
  type McpProbeOptions,
  type McpProbeServerResult,
  type McpTokenTaxWarning,
  type McpTokenTaxReport,
} from './core/mcp-probe.js';
