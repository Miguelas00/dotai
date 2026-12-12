# dotai

[![CI](https://github.com/Miguelas00/dotai/actions/workflows/ci.yml/badge.svg)](https://github.com/Miguelas00/dotai/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/@miguelass/dotai)](https://www.npmjs.com/package/@miguelass/dotai)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node.js >= 20](https://img.shields.io/badge/node-%3E%3D20.0.0-brightgreen.svg)](https://nodejs.org/)

**One source of truth for your AI coding rules and MCP servers.**

Stop copy-pasting instructions and MCP configurations across `CLAUDE.md`, `.cursor/rules/*.mdc`, `AGENTS.md`, `.github/copilot-instructions.md`, `.vscode/mcp.json`, `.windsurf/`, `.clinerules/`, `.rules`, and `.agent/`. Maintain everything in `.dotai/` and sync every tool in one command.

> This repository dogfoods `dotai` itself — see [`.dotai/`](./.dotai) and the CI drift check in [`.github/workflows/ci.yml`](./.github/workflows/ci.yml).

## Supported Tools (8 Targets)

| Target | Rules Output | MCP Config Output |
| :--- | :--- | :--- |
| **`cursor`** | `.cursor/rules/<slug>.mdc` | `.cursor/mcp.json` |
| **`claude`** | `CLAUDE.md` | `.mcp.json` |
| **`copilot`** | `.github/copilot-instructions.md` | `.vscode/mcp.json` |
| **`codex`** | `AGENTS.md` | `.codex/config.toml` |
| **`antigravity`** | `.agent/rules/<slug>.md` | `.agent/mcp.json` |
| **`windsurf`** | `.windsurf/rules/<slug>.md` | `.windsurf/mcp.json` |
| **`cline`** | `.clinerules/<slug>.md` | `.cline/mcp.json` |
| **`zed`** | `.rules` | `.zed/settings.json` |

## Example Output

```text
$ dotai sync
+ create  .cursor/rules/typescript.mdc [cursor]
+ create  CLAUDE.md [claude]
+ create  .github/copilot-instructions.md [copilot]
+ create  AGENTS.md [codex]
+ create  .agent/rules/typescript.md [antigravity]

Done: 5 file(s) changed, 0 unchanged.

$ dotai status
synced    .cursor/rules/typescript.mdc (cursor)
synced    CLAUDE.md (claude)
synced    .github/copilot-instructions.md (copilot)
synced    AGENTS.md (codex)
synced    .agent/rules/typescript.md (antigravity)

Everything is in sync.
```

## Quick Start

### 1. Initialize `.dotai/`

```bash
npx @miguelass/dotai init
```

Or import existing configs (`CLAUDE.md`, `.cursorrules`, `.cursor/rules/*.mdc`, `.cursor/mcp.json`, `.vscode/mcp.json`, `.windsurf/`, `.clinerules/`, `.rules`, etc.) automatically:

```bash
npx @miguelass/dotai import
```

### 2. Edit your single source of truth

```text
.dotai/
├── config.json          # Enabled targets and paths
├── mcp.json             # Canonical MCP servers (stdio & HTTP)
└── rules/
    └── general.md       # Markdown rules with optional frontmatter
```

Example rule (`.dotai/rules/typescript.md`):

```markdown
---
description: "TypeScript coding conventions"
globs: "src/**/*.ts"
alwaysApply: false
---

# TypeScript Rules

- Enable strict mode and avoid `any`.
- Validate external inputs with Zod.
```

Example MCP config (`.dotai/mcp.json`):

```json
{
  "servers": {
    "filesystem": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "."]
    },
    "docs": {
      "url": "https://mcp.example.com/sse",
      "headers": {
        "Authorization": "Bearer ${DOCS_TOKEN}"
      }
    }
  }
}
```

### 3. Sync, Diff, and Watch

```bash
# Generate / update all configured targets
npx @miguelass/dotai sync

# Preview exact line-by-line changes first
npx @miguelass/dotai diff

# Remove orphaned dotai-generated rule files safely (preserves hand-written files)
npx @miguelass/dotai sync --clean

# Auto-sync on every save inside .dotai/
npx @miguelass/dotai watch
```

## CLI Commands

| Command | Description |
| :--- | :--- |
| `dotai init [--force]` | Create a starter `.dotai/` directory |
| `dotai import [--force]` | Import existing rules and MCP servers from the repo into `.dotai/` |
| `dotai sync [--target ...] [--dry-run] [--check] [--clean]` | Generate or update target files |
| `dotai diff [--target ...] [--clean]` | Show line-by-line diff of pending changes |
| `dotai status [--target ...] [--clean]` | Check which target files are `synced`, `outdated`, `missing`, or `orphan` |
| `dotai watch [--target ...] [--clean]` | Watch `.dotai/` and automatically re-sync on save |

### CI Drift Check

Add `--check` to your CI workflow so generated tool configs never drift out of sync with `.dotai/`:

```bash
npx @miguelass/dotai sync --check --clean
```

Exits with code `1` if any target file is missing, outdated, or orphaned.

## Local Development

```bash
git clone https://github.com/Miguelas00/dotai.git
cd dotai
npm install
npm run typecheck
npm test
npm run build
node dist/cli.js --help
```

## License

[MIT](./LICENSE)
