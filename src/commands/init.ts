import fs from 'node:fs/promises';
import path from 'node:path';
import { CONFIG_FILE_NAME, DOTAI_DIR_NAME } from '../core/loader.js';
import {
  GLOBAL_SUPPORTED_TARGETS,
  SUPPORTED_TARGETS,
  type SyncScope,
} from '../types.js';
import { guardWrite } from '../core/safe-path.js';

export interface InitOptions {
  rootDir: string;
  force?: boolean;
  scope?: SyncScope;
}

export interface InitResult {
  created: string[];
  skipped: string[];
}

function buildDefaultConfig(scope: SyncScope): string {
  const targets =
    scope === 'global' ? [...GLOBAL_SUPPORTED_TARGETS] : [...SUPPORTED_TARGETS];
  return `${JSON.stringify(
    {
      targets,
      rulesDir: 'rules',
      skillsDir: 'skills',
      mcpFile: 'mcp.json',
    },
    null,
    2,
  )}\n`;
}

const DEFAULT_RULE = `---
description: "Project coding standards"
alwaysApply: true
---

# Coding Standards

- Keep functions small, cohesive, and well-typed.
- Prefer explicit error handling over silent failures.
- Write tests for new behavior and bug fixes.
`;

const DEFAULT_MCP = `${JSON.stringify(
  {
    servers: {
      filesystem: {
        command: 'npx',
        args: ['-y', '@modelcontextprotocol/server-filesystem', '.'],
        disabled: true,
      },
    },
  },
  null,
  2,
)}\n`;

async function writeIfNeeded(
  rootDir: string,
  relPath: string,
  content: string,
  force: boolean,
  result: InitResult,
  scope: SyncScope,
): Promise<void> {
  const fullPath = path.join(rootDir, relPath);
  try {
    await fs.access(fullPath);
    if (!force) {
      result.skipped.push(relPath);
      return;
    }
  } catch {
    // File does not exist yet
  }

  await guardWrite(rootDir, fullPath, scope);
  await fs.mkdir(path.dirname(fullPath), { recursive: true });
  await fs.writeFile(fullPath, content, 'utf8');
  result.created.push(relPath);
}

export async function runInit(options: InitOptions): Promise<InitResult> {
  const rootDir = path.resolve(options.rootDir);
  const force = Boolean(options.force);
  const scope: SyncScope = options.scope ?? 'project';
  const result: InitResult = { created: [], skipped: [] };

  await writeIfNeeded(
    rootDir,
    `${DOTAI_DIR_NAME}/${CONFIG_FILE_NAME}`,
    buildDefaultConfig(scope),
    force,
    result,
    scope,
  );
  await writeIfNeeded(
    rootDir,
    `${DOTAI_DIR_NAME}/rules/general.md`,
    DEFAULT_RULE,
    force,
    result,
    scope,
  );
  await writeIfNeeded(
    rootDir,
    `${DOTAI_DIR_NAME}/mcp.json`,
    DEFAULT_MCP,
    force,
    result,
    scope,
  );

  return result;
}
