# dotai

[![CI](https://github.com/Miguelas00/dotai/actions/workflows/ci.yml/badge.svg)](https://github.com/Miguelas00/dotai/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/@miguelass/dotai)](https://www.npmjs.com/package/@miguelass/dotai)
[![GitHub Marketplace](https://img.shields.io/badge/Marketplace-dotai%20Sync%20%26%20Audit-blue?logo=github)](https://github.com/marketplace/actions/dotai-sync-audit)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node.js >= 22.12](https://img.shields.io/badge/node-%3E%3D22.12.0-brightgreen.svg)](https://nodejs.org/)

🇬🇧 English · 🇪🇸 [Español](./README.es.md)

**Write your AI project instructions once and sync them to every tool you use.**

Every AI coding assistant (Claude Code, Cursor, Gemini CLI, Antigravity, Copilot...) looks for project rules in different files and formats. Instead of maintaining 5–10 copies by hand, `dotai` keeps everything in one `.dotai/` folder and generates the exact files each tool expects.

- **Without `dotai`:** whenever you update a rule, you manually edit `CLAUDE.md`, `GEMINI.md`, `.cursor/rules/...`, `.agents/rules/...`, etc.
- **With `dotai`:** edit once inside `.dotai/`, run `dotai sync`, and every AI tool stays in sync automatically.

<p align="center">
  <img src="https://raw.githubusercontent.com/Miguelas00/dotai/main/assets/hero.svg?v=0.15.5" alt="dotai architecture: one .dotai folder synced to 10 AI tools with local UI, Safe Sync, and drift audit" width="100%">
</p>

## Easiest way (zero commands to memorize): `dotai ui`

Skip memorizing flags and open the local visual dashboard in your browser:

```bash
npx @miguelass/dotai ui            # current project workspace
npx @miguelass/dotai ui --global   # global user configs across your PC (~/.dotai/)
```

- **Auto-detects** which AI tools are configured on your machine (`Antigravity`, `Claude Code`, `Cursor`, `Codex`, `Gemini`, `OpenCode`...).
- **1-Click Migration** from one AI tool to another (rules, skills, and MCP servers) with live diff preview.
- **Interactive controls:** toggle MCP servers ON/OFF in 1 click, **measure live MCP token tax (`tools/list`)**, quick-edit rules, lock integrity hashes in `.dotai/lock.json`, and run **Auto-Fix**.
- **Safe Sync Health Score (`0–100`):** blocks exposed MCP API keys and hidden Unicode prompt injections, and flags unpinned MCP packages or broken paths before syncing.

<p align="center">
  <img src="https://raw.githubusercontent.com/Miguelas00/dotai/main/assets/ui-preview.png?v=0.14.0-dark-en" alt="dotai ui local web dashboard showing Safe Sync health score, secret blocking, 1-click migration, and drift audit" width="100%">
</p>

## How it works in 3 steps (CLI)

1. **Create or import `.dotai/`** at the root of your project:
   ```bash
   npx @miguelass/dotai init      # new project (or `import` if you already have rules/MCPs)
   ```
2. **Edit once** inside `.dotai/rules/`, `.dotai/skills/`, and `.dotai/mcp.json`.
3. **Sync and audit** all your AI tools with Safe Sync:
   ```bash
   npx @miguelass/dotai sync      # generates tool files and blocks accidental MCP secret leaks
   npx @miguelass/dotai audit     # 0-100 health score, token budgets, secrets & broken paths
   ```

**Reuse what others share:** `npx @miguelass/dotai add owner/repo/path` brings a rule or skill from GitHub into `.dotai/`, with a preview and safety checks ([details](#add-rules-and-skills-from-github-dotai-add)).

### Migrate from one AI tool to another (per-project or user-wide with `--global`)

If you already configured one AI tool (for example **Antigravity**) and want to copy its rules, skills, and MCPs to another (for example **Claude Code**):

```bash
# Inside a project (optionally filter source tools with --from):
npx @miguelass/dotai import --from antigravity
npx @miguelass/dotai sync --target claude

# Or across your global user configs (~/.dotai/ -> ~/...):
npx @miguelass/dotai import --global --from antigravity
npx @miguelass/dotai sync --global --target claude
```

> **Works for both desktop apps and terminal CLIs:** you run `dotai` in the terminal, and the files it generates are read directly by **desktop IDEs/apps** (Antigravity, Cursor, VS Code/Copilot, Windsurf, Cline, Zed) as well as **terminal CLIs** (Claude Code, Gemini CLI, Codex, OpenCode).

## Live Demo: `dotai sync`

<p align="center">
  <img src="https://raw.githubusercontent.com/Miguelas00/dotai/main/assets/demo-sync.svg?v=0.15.5-dark" alt="dotai sync terminal output across 10 AI tools" width="100%">
</p>

## Supported Tools (10 Targets)

| Target | Rules Output | Skills Output | MCP Config Output |
| :--- | :--- | :--- | :--- |
| **`cursor`** | `.cursor/rules/<slug>.mdc` | `.cursor/skills/<name>/` | `.cursor/mcp.json` |
| **`claude`** | `CLAUDE.md` | `.claude/skills/<name>/` | `.mcp.json` |
| **`gemini`** | `GEMINI.md` | `.gemini/skills/<name>/` | `.gemini/settings.json` |
| **`copilot`** | `.github/copilot-instructions.md` | `.github/skills/<name>/` | `.vscode/mcp.json` |
| **`codex`** | `AGENTS.md` | `.codex/skills/<name>/` | `.codex/config.toml` |
| **`antigravity`** | `.agents/rules/<slug>.md` | `.agents/skills/<name>/` | `.agent/mcp.json` |
| **`windsurf`** | `.windsurf/rules/<slug>.md` | — | `.windsurf/mcp.json` |
| **`cline`** | `.clinerules/<slug>.md` | — | `.cline/mcp.json` |
| **`zed`** | `.rules` | — | `.zed/settings.json` |
| **`opencode`** | `AGENTS.md` | `.opencode/skills/<name>/` | `opencode.json` (`mcp` key) |

> When `.dotai/ignore` exists, `dotai sync` also keeps `.cursorignore` (`cursor`), `.clineignore` (`cline`), and `.codeiumignore` (`windsurf`) in sync.

> **Skills are also slash commands.** Claude Code, Cursor, GitHub Copilot, and Antigravity let you run any skill as `/<name>`, so a skill in `.dotai/skills/` is the portable way to share a reusable command — no separate `.cursor/commands/` needed. To make a skill run **only** when you type `/<name>` (like a classic command, never picked automatically by the agent), add `disable-model-invocation: true` to its `SKILL.md` frontmatter; dotai copies it as-is. Keep `name` equal to the skill's folder name: Cursor and other Agent Skills tools require it, and `dotai audit` warns when they differ.

> **OpenCode** shares `AGENTS.md` with Codex (same content). In `opencode.json`, dotai only touches the `mcp` key, so your model, theme and other settings stay as they are; `${VAR}` references become OpenCode's `{env:VAR}`. If you keep your settings in `opencode.jsonc`, dotai leaves it alone and reports a conflict instead of creating a second file: add the MCP servers there yourself.

> **Antigravity moved to `.agents/`** (v0.10.0). Antigravity still reads the old `.agent/` folder, so nothing breaks. `dotai sync` and `dotai status` tell you when old dotai-generated files are left there; `dotai sync --clean` removes them (only files carrying the dotai banner — your own files are never touched).

## Smart Conflict Detection

If a rule or skill already exists in a tool directory (for example, `.claude/skills/deploy/SKILL.md`) and was **not** generated by `dotai`, `dotai sync` will **warn you instead of silently overwriting it** and ask what you want to do:

<p align="center">
  <img src="https://raw.githubusercontent.com/Miguelas00/dotai/main/assets/demo-conflict.svg?v=0.9.1-dark" alt="dotai sync interactive conflict protection terminal output" width="100%">
</p>

During `dotai import`, if the same skill exists in two different tools with different content (e.g. `.claude/skills/` and `.cursor/skills/`), `dotai` also prompts you to pick which version to keep.

For non-interactive scripts or CI, use `--on-conflict overwrite|skip|fail`. A JSON settings file that dotai can't parse (for example, `.zed/settings.json` with comments) is always reported as a conflict and never replaced, even with `overwrite`.

## Quick Start

### 1. Initialize `.dotai/`

```bash
npx @miguelass/dotai init
```

Or import existing rules, skills, and MCP configs (`CLAUDE.md`, `GEMINI.md`, `.gemini/settings.json`, `.cursor/rules/*.mdc`, `.vscode/mcp.json`, `opencode.json`, etc.) automatically:

```bash
npx @miguelass/dotai import
```

### 2. Edit your single source of truth

```text
.dotai/
├── config.json                 # Enabled targets and paths
├── mcp.json                    # Canonical MCP servers (stdio & HTTP)
├── ignore                      # Shared context exclusions (optional: .cursorignore/.clineignore/.codeiumignore)
├── lock.json                   # SHA-256 integrity hashes (optional, created by `dotai lock`)
├── rules/
│   └── general.md              # Markdown rules with optional frontmatter
└── skills/
    └── code-review/
        └── SKILL.md            # Portable agent skills (frontmatter preserved)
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

Example skill (`.dotai/skills/code-review/SKILL.md`):

```markdown
---
name: code-review
description: Review pull requests for correctness, edge cases, and tests
---

# Code Review Checklist

- Verify error handling and input validation.
- Ensure new behavior is covered by automated tests.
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

### Per-target rules and skills

By default every rule and skill goes to every enabled tool. Add `targets` (only these) or `exclude` (all except these) to the frontmatter of a rule or `SKILL.md`:

```markdown
---
description: "Claude Code and Cursor only"
targets: [claude, cursor]
---
```

```markdown
---
name: release-notes
exclude: [copilot]
---
```

Unknown tool names are an error (a typo never hides a rule silently), and you can't use `targets` and `exclude` together. `dotai audit` gives an `info` hint when a filter names a tool that isn't enabled in `config.json`.

> GitHub Copilot (VS Code and CLI) also reads skills from `.agents/skills/` and `.claude/skills/`, but skills with the same name are deduplicated (the CLI checks `.github/skills/` first), so a skill synced to several tools appears only once.

### Add rules and skills from GitHub (`dotai add`)

Reuse a rule or skill that someone published on GitHub without copying files by hand:

```bash
npx @miguelass/dotai add anthropics/skills/skills/pdf          # a skill folder
npx @miguelass/dotai add owner/repo/rules/react.md --as react  # a single rule
npx @miguelass/dotai add https://github.com/owner/repo/tree/v1.2.0/skills/deploy
```

Before writing anything, `dotai add` shows a preview (source, exact commit, files, sizes, and any scripts) and asks for confirmation; use `--yes` in scripts. Then run `dotai sync` as usual.

- **Pinned:** the branch or tag is resolved to a commit, and `.dotai/sources.json` records the source, commit, and a SHA-256 hash of every file. Commit it with the rest of `.dotai/`.
- **Checked:** every file is verified against its git hash, and the add is refused if it contains hidden Unicode, something that looks like a secret, symbolic links, submodules, paths that leave the folder, more than 100 files or more than 2 MiB. A `SKILL.md` needs `name` and `description`.
- **Safe by default:** nothing downloaded is ever run, an existing rule or skill is only replaced with `--force`, and `lock.json` is refreshed if you use it. Skills that ship scripts get a clear warning: read them before you trust them.
- **GitHub only** for now. Set `GITHUB_TOKEN` (or `GH_TOKEN`) for private repositories or to avoid the API rate limit; it is never stored or printed. Use `--ref` for branches with `/` in their name.

### 3. Sync, Diff, Watch, and Audit

```bash
# Generate / update all configured targets (prompts on conflicts)
npx @miguelass/dotai sync

# Preview exact line-by-line changes first
npx @miguelass/dotai diff

# Audit context budgets, platform limits, and rule hygiene
npx @miguelass/dotai audit

# Remove orphaned dotai-generated rule/skill files safely (preserves manual files)
npx @miguelass/dotai sync --clean

# Auto-sync on every save inside .dotai/
npx @miguelass/dotai watch
```

## Safe Sync & Context Audit (`dotai audit` and `dotai sync`)

Before propagating files, `dotai` deterministically checks security, drift, and context health locally with zero LLM calls (producing a **`0–100` Health Score**):

- **Anti-*MCPoison* integrity lockfile (`error`):** `dotai lock` stores canonical SHA-256 hashes of MCP configs and `SKILL.md` files in `.dotai/lock.json`. If anything changes upstream (e.g. after `git pull`), `audit` flags it and `dotai sync` blocks writing until approved (`dotai lock` or `--update-lock`).
- **Live MCP Token Tax measurer (`--mcp-tokens`, `warn`):** safely probes active stdio/HTTP MCP servers (`shell: false`, strict timeout) via `tools/list` to count exposed tools and pre-prompt schema tokens (warns past >40 tools or >10,000 tokens).
- **Hardcoded MCP secret guard (`error`)**: scans `.dotai/mcp.json` for API tokens (`ghp_...`, `sk-...`, `AIza...`, `AKIA...`), `Authorization` and cookie headers (also inside `--header` arguments and JSON values), and URL credentials. If an active server contains a hardcoded secret, **`dotai sync` blocks writing** so credentials aren't replicated across targets (use `${ENV_VAR}` or `--allow-secrets` to override).
- **Hidden Unicode injection guard (`error`)**: detects invisible characters (zero-width, bidi overrides `U+202E`, and Unicode Tags `U+E00xx`) used in *Rules File Backdoor* attacks across rules and `SKILL.md` (preserving legitimate ZWJ emojis) and blocks `dotai sync` unless `--allow-unsafe` is passed. Clean safely in 1 click via `dotai audit --fix`.
- **Private file guard:** in a project, dotai refuses to read symbolic links that leave the repository or point to `.git/` or `.env` files, so a cloned repo can't copy your private files into generated ones.
- **MCP supply-chain audit (`warn`)**: flags active `stdio` servers running unpinned packages (`npx -y pkg`, `@latest`, ranges such as `^1.2.3`, `uvx`) or inline code through a shell or interpreter (`bash -c`, `bash -lc`, `cmd /c`, `node -e`, `python -c`).
- **`.dotai/ignore` parity & `.env` protection (`warn`)**: syncs `.dotai/ignore` to `.cursorignore`, `.clineignore`, and `.codeiumignore`, and warns when `.env` exists without exclusion (auto-fixable with `--fix`). *Note: ignore files filter AI context and do not replace OS sandboxing.*
- **Broken repo paths & scripts (`warn`)**: verifies that backticked project paths (e.g. `src/legacy/auth.ts`) and `npm/pnpm/yarn run <script>` commands referenced in rules or `SKILL.md` files actually exist.
- **Codex 32 KiB limit (`error`)**: flags `AGENTS.md` when it exceeds Codex's 32 KiB (`32,768` bytes) `project_doc_max_bytes` default.
- **Target line limit (`warn`)**: flags combined rule files (`CLAUDE.md`, `GEMINI.md`, `AGENTS.md`, `.github/copilot-instructions.md`, `.rules`) exceeding 200 lines.
- **Skill line limit (`warn`)**: flags source `SKILL.md` files exceeding 500 lines.
- **Skill frontmatter & empty rules (`warn`)**: flags `SKILL.md` files missing `name` or `description` YAML frontmatter, as well as empty rule files.
- **Skill name mismatch (`warn`)**: flags `SKILL.md` files whose `name` differs from their folder name (Cursor and other Agent Skills tools require them to match).
- **`alwaysApply` context tax (`warn`)**: flags projects with 3 or more rules that all set `alwaysApply: true` without `globs` scoping.
- **Over-emphasis hints (`info`)**: notes shouting phrases (`CRITICAL:`, `IMPORTANT:`, `YOU MUST`, `MUST ALWAYS`, `NEVER EVER`) in prose while ignoring code blocks, inline code, acronyms, and environment variables.

<p align="center">
  <img src="https://raw.githubusercontent.com/Miguelas00/dotai/main/assets/demo-audit.svg?v=0.9.1-dark" alt="dotai audit context budget table and hygiene findings" width="100%">
</p>

Use `--target <targets>` to check specific targets, `--json` for machine-readable output, or `--strict` in CI to exit with code `1` on warnings as well as errors (`info` hints never fail `--strict`).

## Global Mode (`-g` / `--global`) & Safe JSON Merge

Pass `--global` to any command to manage personal rules, skills, and MCP servers from **`~/.dotai/`** into your global user directories:

| Global Target | Rules | Skills | MCP Config (safe merge) |
| :--- | :--- | :--- | :--- |
| **`antigravity`** | `~/.gemini/GEMINI.md` | `~/.gemini/config/skills/<name>/` | `~/.gemini/antigravity/mcp_config.json` |
| **`claude`** | `~/.claude/CLAUDE.md` | `~/.claude/skills/<name>/` | `~/.claude.json` |
| **`gemini`** | `~/.gemini/GEMINI.md` | `~/.gemini/skills/<name>/` | `~/.gemini/settings.json` |
| **`codex`** | `~/.codex/AGENTS.md` | `~/.codex/skills/<name>/` | `~/.codex/config.toml` |
| **`cursor`** | `~/.cursor/rules/<slug>.mdc` | `~/.cursor/skills/<name>/` | `~/.cursor/mcp.json` |
| **`opencode`** | `~/.config/opencode/AGENTS.md` | `~/.config/opencode/skills/<name>/` | `~/.config/opencode/opencode.json` |

> **Safe JSON Merge:** on shared global settings files (such as `~/.claude.json`, `~/.gemini/settings.json` or `~/.config/opencode/opencode.json`), `dotai` **preserves** your existing account, theme, and personal preferences untouched and only merges the MCP section (`mcpServers`, or `mcp` for OpenCode). Unmanaged `.toml` files (such as `~/.codex/config.toml`) trigger conflict protection rather than being overwritten.

## CLI Commands

| Command | Description |
| :--- | :--- |
| `dotai ui [-g/--global] [--port <n>] [--no-open]` | Launch the local visual dashboard (`Safe Sync UI`) to audit, probe MCPs, lock, migrate, and sync |
| `dotai lock [-g/--global] [--check]` | Write or verify SHA-256 hashes in `.dotai/lock.json` (anti-*MCPoison* guard) |
| `dotai init [-g/--global] [--force]` | Create a starter `.dotai/` (or `~/.dotai/`) directory |
| `dotai add <source> [-g/--global] [--ref <ref>] [--as <name>] [--yes] [--force]` | Add a rule or skill from GitHub to `.dotai/`, with a preview, pinned commit, and safety checks |
| `dotai import [-g/--global] [--from <sources>] [--force]` | Import existing rules, skills, and MCP servers (optionally filtered by source tool) |
| `dotai sync [-g/--global] [--target ...] [--dry-run] [--check] [--clean] [--on-conflict ...] [--allow-secrets] [--allow-unsafe] [--update-lock]` | Generate or update target files (blocks secrets, hidden Unicode & lockfile drift by default) |
| `dotai diff [-g/--global] [--target ...] [--clean]` | Show line-by-line diff of pending changes |
| `dotai status [-g/--global] [--target ...] [--clean]` | Check which target files are `synced`, `outdated`, `missing`, `conflict`, or `orphan` |
| `dotai audit [-g/--global] [--target ...] [--mcp-tokens] [--probe-timeout <ms>] [--fix] [--strict] [--json \| --github]` | Audit `0-100` score, secrets, Unicode, lockfile, MCP `tools/list` token tax, drift & hygiene |
| `dotai watch [-g/--global] [--target ...] [--clean]` | Watch `.dotai/` (or `~/.dotai/`) and automatically re-sync on save |

### GitHub Action

The official action ([**dotai Sync & Audit** on the GitHub Marketplace](https://github.com/marketplace/actions/dotai-sync-audit)) runs both checks in any repository that uses dotai, and marks each audit problem on the affected file in the pull request:

```yaml
# .github/workflows/dotai.yml
name: dotai
on: [pull_request]
jobs:
  dotai:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: Miguelas00/dotai@v0.15.5
```

It fails when generated files are out of sync with `.dotai/` (`dotai sync --check --clean`) or when `dotai audit` finds errors (hardcoded secrets, hidden Unicode, lockfile drift), and writes the audit score to the job summary. It runs the dotai version in the tag you use, and only installs Node.js 22 if the runner's Node is older than 22.12. dotai is installed outside your checkout, so the audited repository can't replace it. Use `v0.15.4` or later: earlier tags don't have this protection.

| Input | Default | Meaning |
| :--- | :--- | :--- |
| `check-sync` | `true` | Fail when generated files are out of sync |
| `audit` | `true` | Run `dotai audit` (fails on errors) |
| `strict` | `false` | Make the audit fail on warnings too |
| `targets` | — | Comma-separated targets to check; empty uses `.dotai/config.json` |
| `working-directory` | `.` | Folder that contains `.dotai/` |
| `version` | tag version | dotai version to run, e.g. `0.15.5` or `latest` |

Outside GitHub Actions, run the same checks with `npx @miguelass/dotai sync --check --clean` and `npx @miguelass/dotai audit`; `dotai audit --github` adds the annotations and job summary by itself.

### CI Drift Check

Add `--check` to your CI workflow so generated tool configs never drift out of sync with `.dotai/`:

```bash
npx @miguelass/dotai sync --check --clean
```

Exits with code `1` if any target file is missing, outdated, conflicted, or orphaned.

## Automated npm Publishing

This repository includes [`.github/workflows/publish.yml`](./.github/workflows/publish.yml), which automatically runs typecheck, tests, build, `sync --check --clean`, and `npm publish --provenance --access public` via OIDC Trusted Publishing whenever a GitHub Release is published.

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

## Security

Found a vulnerability? Please report it privately as described in [SECURITY.md](./SECURITY.md). Contributions are welcome: see [CONTRIBUTING.md](./CONTRIBUTING.md).

## License

[MIT](./LICENSE)
