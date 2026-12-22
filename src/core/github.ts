import fs from 'node:fs/promises';
import path from 'node:path';
import { printable } from './printable.js';
import type { AuditFinding, AuditResult, AuditSeverity } from '../commands/audit.js';

const ANNOTATION_LEVEL: Record<AuditSeverity, 'error' | 'warning' | 'notice'> = {
  error: 'error',
  warn: 'warning',
  info: 'notice',
};

/** Escapes the message part of a GitHub workflow command. */
export function escapeAnnotationData(value: string): string {
  return printable(value.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A'));
}

/** Escapes a property value (file, title) of a GitHub workflow command. */
export function escapeAnnotationProperty(value: string): string {
  return escapeAnnotationData(value).replace(/:/g, '%3A').replace(/,/g, '%2C');
}

function annotationPath(file: string, rootDir: string, workspace?: string): string {
  const absolute = path.resolve(rootDir, file);
  const base = workspace ? path.resolve(workspace) : path.resolve(rootDir);
  const relative = path.relative(base, absolute);
  return relative.split(path.sep).join('/');
}

/** One `::error|::warning|::notice` line per audit finding. */
export function formatGithubAnnotations(
  findings: AuditFinding[],
  opts: { rootDir: string; workspace?: string },
): string[] {
  return findings.map((finding) => {
    const file = escapeAnnotationProperty(
      annotationPath(finding.file, opts.rootDir, opts.workspace),
    );
    const title = escapeAnnotationProperty(`dotai audit (${finding.code})`);
    return `::${ANNOTATION_LEVEL[finding.severity]} file=${file},title=${title}::${escapeAnnotationData(finding.message)}`;
  });
}

function tableCell(value: string): string {
  // Backslashes first, so an input `\|` cannot cancel the escape of its pipe.
  // Angle brackets too: a name such as `<!--` would hide the rest of the report.
  return value
    .replace(/[\r\n]+/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/\|/g, '\\|')
    .replace(/</g, '&lt;');
}

/** Table cell inside a code span, where only backticks and pipes are special. */
function codeCell(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').replace(/`/g, "'").replace(/\\/g, '\\\\').replace(/\|/g, '\\|');
}

/** Markdown for the GitHub Actions job summary. */
export function renderAuditSummaryMarkdown(result: AuditResult): string {
  const { errors, warnings, infos } = result.summary;
  const lines = [
    '## dotai audit',
    '',
    `**Score:** ${result.score}/100 · ${errors} error(s), ${warnings} warning(s), ${infos} info(s)`,
    '',
  ];
  if (result.findings.length > 0) {
    lines.push('| Severity | Code | File | Message |', '| :--- | :--- | :--- | :--- |');
    for (const f of result.findings) {
      lines.push(
        `| ${f.severity} | \`${f.code}\` | \`${codeCell(f.file)}\` | ${tableCell(f.message)} |`,
      );
    }
    lines.push('');
  }
  return `${lines.join('\n')}\n`;
}

/** Prints annotations and appends the job summary (when GitHub provides one). */
export async function emitGithubAuditOutput(
  result: AuditResult,
  opts: {
    rootDir: string;
    env: Record<string, string | undefined>;
    log: (line: string) => void;
  },
): Promise<void> {
  for (const line of formatGithubAnnotations(result.findings, {
    rootDir: opts.rootDir,
    workspace: opts.env.GITHUB_WORKSPACE,
  })) {
    opts.log(line);
  }
  const summaryPath = opts.env.GITHUB_STEP_SUMMARY;
  if (summaryPath) {
    await fs.appendFile(summaryPath, renderAuditSummaryMarkdown(result), 'utf8');
  }
}
