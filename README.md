# dotai

**One source of truth for your AI coding rules and MCP servers.**

Stop copy-pasting instructions and MCP configurations across `CLAUDE.md`, `.cursor/rules/*.mdc`, `AGENTS.md`, `.github/copilot-instructions.md`, `.vscode/mcp.json`, and `.agent/`. Maintain everything in `.dotai/` and sync every tool in one command.

## Supported Tools

| Target | Rules Output | MCP Config Output |
| :--- | :--- | :--- |
| **`cursor`** | `.cursor/rules/<slug>.mdc` | `.cursor/mcp.json` |
| **`claude`** | `CLAUDE.md` | `.mcp.json` |
| **`copilot`** | `.github/copilot-instructions.md` | `.vscode/mcp.json` |
| **`codex`** | `AGENTS.md` | `.codex/config.toml` |
| **`antigravity`** | `.agent/rules/<slug>.md` | `.agent/mcp.json` |

## Quick Start

### 1. Initialize `.dotai/`

```bash
npx dotai init
```

Or import your existing configs (`CLAUDE.md`, `.cursorrules`, `.cursor/rules/*.mdc`, `.cursor/mcp.json`, `.vscode/mcp.json`, etc.) automatically:

```bash
npx dotai import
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

### 3. Sync all tools

```bash
npx dotai sync
```

## CLI Commands

| Command | Description |
| :--- | :--- |
| `dotai init [--force]` | Create a starter `.dotai/` directory |
| `dotai import [--force]` | Import existing rules and MCP servers from the repo into `.dotai/` |
| `dotai sync [--target cursor,claude] [--dry-run] [--check]` | Generate or update target files |
| `dotai status [--target ...]` | Check which target files are `synced`, `outdated`, or `missing` |

### CI Drift Check

Use `--check` in CI to ensure generated files never drift out of sync with `.dotai/`:

```bash
npx dotai sync --check
```

Exits with code `1` if any target file is missing or outdated.

## Local Development

```bash
npm install
npm run typecheck
npm test
npm run build
node dist/cli.js --help
```

## License

[MIT](./LICENSE)
