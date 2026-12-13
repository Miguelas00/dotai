# dotai

[![CI](https://github.com/Miguelas00/dotai/actions/workflows/ci.yml/badge.svg)](https://github.com/Miguelas00/dotai/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/@miguelass/dotai)](https://www.npmjs.com/package/@miguelass/dotai)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node.js >= 20](https://img.shields.io/badge/node-%3E%3D20.0.0-brightgreen.svg)](https://nodejs.org/)

🇪🇸 Español · 🇬🇧 [English](./README.en.md)

**Escribe tus instrucciones de IA una sola vez y repártelas a todas tus herramientas.**

Cada asistente de programación (Claude Code, Cursor, Gemini CLI, Antigravity, Copilot...) lee las reglas del proyecto en archivos y formatos distintos. En lugar de mantener 5 o 9 copias a mano, `dotai` las guarda en una sola carpeta (`.dotai/`) y genera automáticamente lo que necesita cada herramienta.

- **Sin `dotai`:** cambias una regla y tienes que editar a mano `CLAUDE.md`, `GEMINI.md`, `.cursor/rules/...`, `.agent/rules/...`, etc.
- **Con `dotai`:** editas una vez en `.dotai/`, ejecutas `dotai sync`, y todas tus IAs quedan sincronizadas al instante.

<p align="center">
  <img src="https://raw.githubusercontent.com/Miguelas00/dotai/main/assets/hero.svg" alt="Arquitectura de dotai: una carpeta .dotai sincronizada a 9 herramientas de IA con protección de conflictos y auditoría de contexto" width="100%">
</p>

## Cómo funciona en 3 pasos

1. **Crea o importa `.dotai/`** en la raíz de tu proyecto:
   ```bash
   npx @miguelass/dotai init      # proyecto nuevo (o `import` si ya tienes reglas/MCPs)
   ```
2. **Edita una sola vez** tus reglas (`.dotai/rules/`), skills (`.dotai/skills/`) y servidores MCP (`.dotai/mcp.json`).
3. **Sincroniza y audita** todas tus herramientas desde la terminal:
   ```bash
   npx @miguelass/dotai sync      # genera los archivos exactos para cada herramienta
   npx @miguelass/dotai audit     # mide tokens y detecta reglas rotas o demasiado largas
   ```

### Migrar de una IA a otra en un proyecto (ej. Antigravity → Claude Code)

Si ya tienes tu proyecto configurado para una herramienta (por ejemplo `.agent/` de Antigravity o `.cursor/` de Cursor) y quieres pasarlo a otra:

```bash
npx @miguelass/dotai import                 # recoge tus reglas, skills y MCPs actuales en .dotai/
npx @miguelass/dotai sync --target claude   # genera CLAUDE.md, .claude/skills/ y .mcp.json
```

*(Nota: `dotai` trabaja por proyecto dentro de la carpeta del repositorio; no modifica configuraciones globales del sistema.)*

## Demostración real: `dotai sync`

<p align="center">
  <img src="https://raw.githubusercontent.com/Miguelas00/dotai/main/assets/demo-sync.svg" alt="Salida real de dotai sync creando reglas y skills en 9 herramientas de IA" width="100%">
</p>

## Herramientas soportadas (9 destinos)

| Destino | Reglas | Skills | Configuración MCP |
| :--- | :--- | :--- | :--- |
| **`cursor`** | `.cursor/rules/<slug>.mdc` | `.cursor/skills/<nombre>/` | `.cursor/mcp.json` |
| **`claude`** | `CLAUDE.md` | `.claude/skills/<nombre>/` | `.mcp.json` |
| **`gemini`** | `GEMINI.md` | `.gemini/skills/<nombre>/` | `.gemini/settings.json` |
| **`copilot`** | `.github/copilot-instructions.md` | — | `.vscode/mcp.json` |
| **`codex`** | `AGENTS.md` | `.codex/skills/<nombre>/` | `.codex/config.toml` |
| **`antigravity`** | `.agent/rules/<slug>.md` | `.agent/skills/<nombre>/` | `.agent/mcp.json` |
| **`windsurf`** | `.windsurf/rules/<slug>.md` | — | `.windsurf/mcp.json` |
| **`cline`** | `.clinerules/<slug>.md` | — | `.cline/mcp.json` |
| **`zed`** | `.rules` | — | `.zed/settings.json` |

## Detección inteligente de conflictos

Si una regla o skill ya existe en la carpeta de una herramienta (por ejemplo `.claude/skills/deploy/SKILL.md`) y **no** fue generada por `dotai`, `dotai sync` **te avisa en lugar de sobrescribirla en silencio** y te pregunta qué hacer:

<p align="center">
  <img src="https://raw.githubusercontent.com/Miguelas00/dotai/main/assets/demo-conflict.svg" alt="Protección interactiva de conflictos en dotai sync" width="100%">
</p>

Al ejecutar `dotai import`, si una misma skill existe en dos herramientas distintas con contenido diferente (por ejemplo `.claude/skills/` y `.cursor/skills/`), `dotai` también te pregunta qué versión quieres conservar.

Para scripts no interactivos o CI, usa `--on-conflict overwrite|skip|fail`.

## Inicio rápido

### 1. Inicializa `.dotai/`

```bash
npx @miguelass/dotai init
```

O importa automáticamente tus reglas, skills y configuraciones MCP actuales (`CLAUDE.md`, `GEMINI.md`, `.gemini/settings.json`, `.cursor/rules/*.mdc`, `.vscode/mcp.json`, etc.):

```bash
npx @miguelass/dotai import
```

### 2. Edita tu fuente única de verdad

```text
.dotai/
├── config.json                 # Destinos habilitados y rutas
├── mcp.json                    # Servidores MCP canónicos (stdio y HTTP)
├── rules/
│   └── general.md              # Reglas en Markdown con frontmatter opcional
└── skills/
    └── code-review/
        └── SKILL.md            # Skills portables (preserva el frontmatter)
```

Ejemplo de regla (`.dotai/rules/typescript.md`):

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

Ejemplo de skill (`.dotai/skills/code-review/SKILL.md`):

```markdown
---
name: code-review
description: Review pull requests for correctness, edge cases, and tests
---

# Code Review Checklist

- Verify error handling and input validation.
- Ensure new behavior is covered by automated tests.
```

Ejemplo de configuración MCP (`.dotai/mcp.json`):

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

### 3. Sincroniza, compara, vigila y audita

```bash
# Genera o actualiza todos los destinos configurados (pregunta si hay conflictos)
npx @miguelass/dotai sync

# Previsualiza cambios línea a línea antes de escribir
npx @miguelass/dotai diff

# Audita presupuesto de contexto, límites de plataforma e higiene de reglas
npx @miguelass/dotai audit

# Elimina archivos huérfanos generados por dotai sin tocar archivos manuales
npx @miguelass/dotai sync --clean

# Sincroniza automáticamente cada vez que guardas dentro de .dotai/
npx @miguelass/dotai watch
```

## Auditoría de contexto (`dotai audit`)

Ejecuta `dotai audit` para medir el tamaño y los tokens estimados de tus configuraciones generadas y detectar problemas antes de que degraden el rendimiento de los agentes:

- **Límite de 32 KiB en Codex (`error`)**: avisa si `AGENTS.md` supera el tope por defecto de 32 KiB (`32.768` bytes) de `project_doc_max_bytes`.
- **Límite de líneas por destino (`warn`)**: avisa si los archivos combinados (`CLAUDE.md`, `GEMINI.md`, `AGENTS.md`, `.github/copilot-instructions.md`, `.rules`) superan las 200 líneas.
- **Límite de líneas en skills (`warn`)**: avisa si un `SKILL.md` supera las 500 líneas.
- **Frontmatter de skills y reglas vacías (`warn`)**: detecta archivos `SKILL.md` sin `name` o `description` en su frontmatter YAML, y archivos de reglas vacíos.
- **Impuesto de contexto `alwaysApply` (`warn`)**: avisa si tienes 3 o más reglas y todas usan `alwaysApply: true` sin `globs`.
- **Avisos de sobre-énfasis (`info`)**: señala frases en mayúsculas (`CRITICAL:`, `IMPORTANT:`, `YOU MUST`, `MUST ALWAYS`, `NEVER EVER`) en prosa, ignorando bloques de código, código en línea, acrónimos y variables de entorno.

<p align="center">
  <img src="https://raw.githubusercontent.com/Miguelas00/dotai/main/assets/demo-audit.svg" alt="Salida real de dotai audit con tabla de presupuesto de contexto y avisos" width="100%">
</p>

Usa `--target <destinos>` para filtrar herramientas concretas, `--json` para salida legible por máquinas o `--strict` en CI para salir con código `1` tanto en errores como en warnings (`info` nunca falla `--strict`).

## Comandos de la CLI

| Comando | Descripción |
| :--- | :--- |
| `dotai init [--force]` | Crea un directorio `.dotai/` inicial |
| `dotai import [--force]` | Importa reglas, skills y servidores MCP existentes al directorio `.dotai/` |
| `dotai sync [--target ...] [--dry-run] [--check] [--clean] [--on-conflict ...]` | Genera o actualiza los archivos de cada herramienta |
| `dotai diff [--target ...] [--clean]` | Muestra un diff línea a línea de los cambios pendientes |
| `dotai status [--target ...] [--clean]` | Comprueba qué archivos están `synced`, `outdated`, `missing`, `conflict` u `orphan` |
| `dotai audit [--target ...] [--strict] [--json]` | Audita presupuesto de contexto, límites de plataforma e higiene de reglas/skills |
| `dotai watch [--target ...] [--clean]` | Vigila `.dotai/` y resincroniza automáticamente al guardar |

### Verificación en CI

Añade `--check` a tu workflow de CI para asegurarte de que los archivos generados nunca queden desactualizados respecto a `.dotai/`:

```bash
npx @miguelass/dotai sync --check --clean
```

Sale con código `1` si falta algún archivo, está desactualizado, tiene conflictos o queda huérfano.

## Publicación automática en npm

Este repositorio incluye [`.github/workflows/publish.yml`](./.github/workflows/publish.yml), que ejecuta `typecheck`, tests, compilación, `sync --check --clean` y `npm publish --provenance --access public` mediante **OIDC Trusted Publishing** cada vez que se publica una Release en GitHub.

## Desarrollo local

```bash
git clone https://github.com/Miguelas00/dotai.git
cd dotai
npm install
npm run typecheck
npm test
npm run build
node dist/cli.js --help
```

## Licencia

[MIT](./LICENSE)
