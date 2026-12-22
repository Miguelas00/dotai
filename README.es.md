# dotai

[![CI](https://github.com/Miguelas00/dotai/actions/workflows/ci.yml/badge.svg)](https://github.com/Miguelas00/dotai/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/@miguelass/dotai)](https://www.npmjs.com/package/@miguelass/dotai)
[![GitHub Marketplace](https://img.shields.io/badge/Marketplace-dotai%20Sync%20%26%20Audit-blue?logo=github)](https://github.com/marketplace/actions/dotai-sync-audit)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node.js >= 22.12](https://img.shields.io/badge/node-%3E%3D22.12.0-brightgreen.svg)](https://nodejs.org/)

🇪🇸 Español · 🇬🇧 [English](./README.md)

**Escribe tus instrucciones de IA una sola vez y repártelas a todas tus herramientas.**

Cada asistente de programación (Claude Code, Cursor, Gemini CLI, Antigravity, Copilot...) lee las reglas del proyecto en archivos y formatos distintos. En lugar de mantener 5 o 10 copias a mano, `dotai` las guarda en una sola carpeta (`.dotai/`) y genera automáticamente lo que necesita cada herramienta.

- **Sin `dotai`:** cambias una regla y tienes que editar a mano `CLAUDE.md`, `GEMINI.md`, `.cursor/rules/...`, `.agents/rules/...`, etc.
- **Con `dotai`:** editas una vez en `.dotai/`, ejecutas `dotai sync`, y todas tus IAs quedan sincronizadas al instante.

<p align="center">
  <img src="https://raw.githubusercontent.com/Miguelas00/dotai/main/assets/hero.svg?v=0.15.5" alt="Arquitectura de dotai: una carpeta .dotai sincronizada a 10 herramientas de IA con panel visual local, Safe Sync y auditoría de drift" width="100%">
</p>

## La forma más fácil (sin memorizar comandos): `dotai ui`

Si no quieres recordar subcomandos ni flags, abre el panel visual local en tu navegador:

```bash
npx @miguelass/dotai ui            # para el proyecto actual
npx @miguelass/dotai ui --global   # para tus herramientas en todo el PC (~/.dotai/)
```

- **Autodetecta** qué IAs tienes configuradas (`Antigravity`, `Claude Code`, `Cursor`, `Codex`, `Gemini`, `OpenCode`...).
- **Migra en 1 clic** de una IA a otra (reglas, skills y MCPs) con vista previa de cambios (`diff`).
- **Control interactivo:** activa/desactiva servidores MCP en 1 clic, **mide su coste real en tokens (`tools/list`)**, edita reglas al instante, bloquea hashes en `.dotai/lock.json` y aplica **Auto-Fix**.
- **Semáforo Safe Sync (`0–100`):** bloquea API keys expuestas e inyecciones de Unicode oculto, y señala MCPs sin versión fijada o rutas rotas antes de sincronizar.

<p align="center">
  <img src="https://raw.githubusercontent.com/Miguelas00/dotai/main/assets/ui-preview-es.png?v=0.14.0-dark-es" alt="Panel visual local de dotai ui mostrando puntuación Safe Sync, detección de secretos, migración en 1 clic y auditoría de drift" width="100%">
</p>

## Cómo funciona en 3 pasos (desde terminal)

1. **Crea o importa `.dotai/`** en la raíz de tu proyecto:
   ```bash
   npx @miguelass/dotai init      # proyecto nuevo (o `import` si ya tienes reglas/MCPs)
   ```
2. **Edita una sola vez** tus reglas (`.dotai/rules/`), skills (`.dotai/skills/`) y servidores MCP (`.dotai/mcp.json`).
3. **Sincroniza y audita** todas tus herramientas con Safe Sync:
   ```bash
   npx @miguelass/dotai sync      # genera archivos y bloquea si detecta secretos en MCPs
   npx @miguelass/dotai audit     # puntuación 0-100, tokens, secretos y rutas/scripts rotos
   ```

**Reutiliza lo que comparten otros:** `npx @miguelass/dotai add usuario/repo/ruta` trae una regla o skill de GitHub a `.dotai/`, con vista previa y controles de seguridad ([detalles](#añadir-reglas-y-skills-desde-github-dotai-add)).

### Migrar de una IA a otra (por proyecto o en todo tu PC con `--global`)

Si ya tienes configurada una IA (por ejemplo **Antigravity**) y quieres pasar tus reglas, skills y MCPs a otra (por ejemplo **Claude Code**):

```bash
# Desde un proyecto (puedes filtrar origen con --from):
npx @miguelass/dotai import --from antigravity
npx @miguelass/dotai sync --target claude

# O a nivel global de tu usuario (~/.dotai/ -> ~/...):
npx @miguelass/dotai import --global --from antigravity
npx @miguelass/dotai sync --global --target claude
```

> **¿Sirve para apps de escritorio además de terminal?** Sí: tú ejecutas `dotai` en la terminal, pero los archivos que genera los leen directamente tanto **apps de escritorio/IDEs** (Antigravity, Cursor, VS Code/Copilot, Windsurf, Cline, Zed) como **CLIs de terminal** (Claude Code, Gemini CLI, Codex, OpenCode).

## Demostración real: `dotai sync`

<p align="center">
  <img src="https://raw.githubusercontent.com/Miguelas00/dotai/main/assets/demo-sync.svg?v=0.15.5-dark" alt="Salida real de dotai sync creando reglas y skills en 10 herramientas de IA" width="100%">
</p>

## Herramientas soportadas (10 destinos)

| Destino | Reglas | Skills | Configuración MCP |
| :--- | :--- | :--- | :--- |
| **`cursor`** | `.cursor/rules/<slug>.mdc` | `.cursor/skills/<nombre>/` | `.cursor/mcp.json` |
| **`claude`** | `CLAUDE.md` | `.claude/skills/<nombre>/` | `.mcp.json` |
| **`gemini`** | `GEMINI.md` | `.gemini/skills/<nombre>/` | `.gemini/settings.json` |
| **`copilot`** | `.github/copilot-instructions.md` | `.github/skills/<nombre>/` | `.vscode/mcp.json` |
| **`codex`** | `AGENTS.md` | `.codex/skills/<nombre>/` | `.codex/config.toml` |
| **`antigravity`** | `.agents/rules/<slug>.md` | `.agents/skills/<nombre>/` | `.agent/mcp.json` |
| **`windsurf`** | `.windsurf/rules/<slug>.md` | — | `.windsurf/mcp.json` |
| **`cline`** | `.clinerules/<slug>.md` | — | `.cline/mcp.json` |
| **`zed`** | `.rules` | — | `.zed/settings.json` |
| **`opencode`** | `AGENTS.md` | `.opencode/skills/<nombre>/` | `opencode.json` (clave `mcp`) |

> Si existe `.dotai/ignore`, `dotai sync` también mantiene sincronizados `.cursorignore` (`cursor`), `.clineignore` (`cline`) y `.codeiumignore` (`windsurf`).

> **Las skills también son comandos `/`.** Claude Code, Cursor, GitHub Copilot y Antigravity permiten ejecutar cualquier skill como `/<nombre>`, así que una skill en `.dotai/skills/` es la forma portable de compartir un comando reutilizable, sin necesidad de `.cursor/commands/`. Para que una skill se ejecute **solo** cuando escribes `/<nombre>` (como un comando clásico, sin que el agente la elija por su cuenta), añade `disable-model-invocation: true` al frontmatter de su `SKILL.md`; dotai lo copia tal cual. Mantén `name` igual al nombre de la carpeta de la skill: Cursor y otras herramientas de Agent Skills lo exigen, y `dotai audit` avisa si no coinciden.

> **OpenCode** comparte `AGENTS.md` con Codex (mismo contenido). En `opencode.json`, dotai solo toca la clave `mcp`, así que tu modelo, tema y demás ajustes se quedan como están; las referencias `${VAR}` se convierten en `{env:VAR}`, que es lo que entiende OpenCode. Si guardas tu configuración en `opencode.jsonc`, dotai no lo toca y avisa de un conflicto en lugar de crear un segundo archivo: añade allí los servidores MCP a mano.

> **Antigravity pasa a `.agents/`** (v0.10.0). Antigravity sigue leyendo la carpeta antigua `.agent/`, así que nada se rompe. `dotai sync` y `dotai status` te avisan si quedan allí archivos generados por dotai; `dotai sync --clean` los borra (solo los que llevan el banner de dotai: tus archivos nunca se tocan).

## Detección inteligente de conflictos

Si una regla o skill ya existe en la carpeta de una herramienta (por ejemplo `.claude/skills/deploy/SKILL.md`) y **no** fue generada por `dotai`, `dotai sync` **te avisa en lugar de sobrescribirla en silencio** y te pregunta qué hacer:

<p align="center">
  <img src="https://raw.githubusercontent.com/Miguelas00/dotai/main/assets/demo-conflict.svg?v=0.9.1-dark" alt="Protección interactiva de conflictos en dotai sync" width="100%">
</p>

Al ejecutar `dotai import`, si una misma skill existe en dos herramientas distintas con contenido diferente (por ejemplo `.claude/skills/` y `.cursor/skills/`), `dotai` también te pregunta qué versión quieres conservar.

Para scripts no interactivos o CI, usa `--on-conflict overwrite|skip|fail`. Si dotai no puede interpretar un archivo de ajustes JSON (por ejemplo, `.zed/settings.json` con comentarios), siempre avisa de un conflicto y nunca lo reemplaza, ni siquiera con `overwrite`.

## Inicio rápido

### 1. Inicializa `.dotai/`

```bash
npx @miguelass/dotai init
```

O importa automáticamente tus reglas, skills y configuraciones MCP actuales (`CLAUDE.md`, `GEMINI.md`, `.gemini/settings.json`, `.cursor/rules/*.mdc`, `.vscode/mcp.json`, `opencode.json`, etc.):

```bash
npx @miguelass/dotai import
```

### 2. Edita tu fuente única de verdad

```text
.dotai/
├── config.json                 # Destinos habilitados y rutas
├── mcp.json                    # Servidores MCP canónicos (stdio y HTTP)
├── ignore                      # Exclusiones compartidas (opcional: .cursorignore/.clineignore/.codeiumignore)
├── lock.json                   # Hashes SHA-256 de integridad (opcional, generado con `dotai lock`)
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

### Reglas y skills solo para ciertas herramientas

Por defecto cada regla y cada skill va a todas las herramientas activas. Añade `targets` (solo estas) o `exclude` (todas menos estas) al frontmatter de la regla o del `SKILL.md`:

```markdown
---
description: "Solo Claude Code y Cursor"
targets: [claude, cursor]
---
```

```markdown
---
name: release-notes
exclude: [copilot]
---
```

Un nombre de herramienta desconocido da error (una errata nunca oculta una regla en silencio), y no se pueden usar `targets` y `exclude` a la vez. `dotai audit` muestra un aviso `info` si un filtro nombra una herramienta que no está activa en `config.json`.

> GitHub Copilot (VS Code y CLI) también lee skills de `.agents/skills/` y `.claude/skills/`, pero elimina las que tienen el mismo nombre (la CLI mira primero `.github/skills/`), así que una skill sincronizada a varias herramientas aparece una sola vez.

### Añadir reglas y skills desde GitHub (`dotai add`)

Reutiliza una regla o skill que alguien haya publicado en GitHub sin copiar archivos a mano:

```bash
npx @miguelass/dotai add anthropics/skills/skills/pdf          # una carpeta de skill
npx @miguelass/dotai add usuario/repo/reglas/react.md --as react  # una regla suelta
npx @miguelass/dotai add https://github.com/usuario/repo/tree/v1.2.0/skills/deploy
```

Antes de escribir nada, `dotai add` enseña una vista previa (origen, commit exacto, archivos, tamaños y scripts) y pide confirmación; en scripts usa `--yes`. Después, `dotai sync` como siempre.

- **Versión fijada:** la rama o etiqueta se convierte en un commit concreto, y `.dotai/sources.json` guarda el origen, el commit y un hash SHA-256 de cada archivo. Súbelo al repositorio junto con el resto de `.dotai/`.
- **Revisado:** cada archivo se comprueba contra su hash de git, y se rechaza si contiene Unicode oculto, algo que parezca un secreto, enlaces simbólicos, submódulos, rutas que salgan de la carpeta, más de 100 archivos o más de 2 MiB. Un `SKILL.md` necesita `name` y `description`.
- **Seguro por defecto:** nunca se ejecuta nada de lo descargado, una regla o skill existente solo se reemplaza con `--force`, y si usas `lock.json` se actualiza. Las skills que traen scripts muestran un aviso claro: léelos antes de fiarte.
- **Solo GitHub** por ahora. Define `GITHUB_TOKEN` (o `GH_TOKEN`) para repositorios privados o para no chocar con el límite de la API; nunca se guarda ni se muestra. Usa `--ref` para ramas con `/` en el nombre.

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

## Safe Sync y Auditoría (`dotai audit` y `dotai sync`)

Antes de propagar tus archivos, `dotai` audita salud, seguridad y coherencia sin usar LLMs ni enviar nada fuera de tu PC (calculando una **puntuación `0–100`**):

- **Lockfile de integridad anti-*MCPoison* (`error`):** `dotai lock` guarda hashes SHA-256 canónicos de tus MCPs y `SKILL.md` en `.dotai/lock.json`. Si algo cambia tras un `git pull` o actualización externa, `audit` avisa y `dotai sync` bloquea la escritura hasta que apruebes (`dotai lock` o `--update-lock`).
- **Medidor real de *MCP Token Tax* (`--mcp-tokens`, `warn`):** consulta de forma segura (`shell: false`, con timeout) el método `tools/list` de tus servidores MCP activos para medir cuántas herramientas y tokens exactos inyectan antes del primer prompt (avisa si superas 40 herramientas o 10.000 tokens).
- **Bloqueo automático de secretos en MCPs (`error`)**: escanea `.dotai/mcp.json` en busca de tokens (`ghp_...`, `sk-...`, `AIza...`, `AKIA...`), cabeceras `Authorization` y cookies (también dentro de argumentos `--header` y de valores JSON) o credenciales en URLs. Si hay un secreto real en un servidor activo, **`dotai sync` bloquea la escritura** para que no lo repliques en múltiples carpetas (usa `${ENV_VAR}` o `--allow-secrets` si es intencional).
- **Detección y bloqueo de Unicode oculto (`error`)**: detecta caracteres invisibles (zero-width, bidi overrides `U+202E` y Unicode Tags `U+E00xx`) usados en ataques *Rules File Backdoor* sobre reglas o `SKILL.md` (respeta emojis ZWJ legítimos) y bloquea `dotai sync` salvo `--allow-unsafe`. Límpialos en 1 clic con `dotai audit --fix`.
- **Protección de archivos privados:** en un proyecto, dotai se niega a leer enlaces simbólicos que salgan del repositorio o apunten a `.git/` o a archivos `.env`, para que un repositorio clonado no pueda copiar tus archivos privados en los generados.
- **Auditoría supply-chain en MCPs (`warn`)**: alerta sobre servidores activos con paquetes sin versión fijada (`npx -y pkg`, `@latest`, rangos como `^1.2.3`, `uvx`) o que ejecutan código en línea con una shell o un intérprete (`bash -c`, `bash -lc`, `cmd /c`, `node -e`, `python -c`).
- **Paridad de `.dotai/ignore` y protección `.env` (`warn`)**: sincroniza `.dotai/ignore` hacia `.cursorignore`, `.clineignore` y `.codeiumignore`, y avisa si existe `.env` sin excluir (añadible automáticamente con `--fix`). *Nota: los archivos ignore filtran contexto de IA y no sustituyen al sandbox del sistema operativo.*
- **Rutas y scripts rotos (`warn`)**: comprueba de forma determinista si las rutas de archivos (p. ej. `src/legacy/auth.ts`) o scripts (`npm run ...`) citados en tus reglas o `SKILL.md` realmente existen en el proyecto.
- **Límite de 32 KiB en Codex (`error`)**: avisa si `AGENTS.md` supera el tope por defecto de 32 KiB (`32.768` bytes) de `project_doc_max_bytes`.
- **Límite de líneas por destino (`warn`)**: avisa si los archivos combinados (`CLAUDE.md`, `GEMINI.md`, `AGENTS.md`, `.github/copilot-instructions.md`, `.rules`) superan las 200 líneas.
- **Límite de líneas en skills (`warn`)**: avisa si un `SKILL.md` supera las 500 líneas.
- **Frontmatter de skills y reglas vacías (`warn`)**: detecta archivos `SKILL.md` sin `name` o `description` en su frontmatter YAML, y archivos de reglas vacíos.
- **Nombre de skill distinto de su carpeta (`warn`)**: detecta archivos `SKILL.md` cuyo `name` no coincide con el nombre de su carpeta (Cursor y otras herramientas de Agent Skills exigen que coincidan).
- **Impuesto de contexto `alwaysApply` (`warn`)**: avisa si tienes 3 o más reglas y todas usan `alwaysApply: true` sin `globs`.
- **Avisos de sobre-énfasis (`info`)**: señala frases en mayúsculas (`CRITICAL:`, `IMPORTANT:`, `YOU MUST`, `MUST ALWAYS`, `NEVER EVER`) en prosa, ignorando bloques de código, código en línea, acrónimos y variables de entorno.

<p align="center">
  <img src="https://raw.githubusercontent.com/Miguelas00/dotai/main/assets/demo-audit.svg?v=0.9.1-dark" alt="Salida real de dotai audit con tabla de presupuesto de contexto y avisos" width="100%">
</p>

Usa `--target <destinos>` para filtrar herramientas concretas, `--json` para salida legible por máquinas o `--strict` en CI para salir con código `1` tanto en errores como en warnings (`info` nunca falla `--strict`).

## Modo global (`-g` / `--global`) y merge seguro

Usa `--global` en cualquier comando para gestionar tus reglas, skills y servidores MCP personales desde **`~/.dotai/`** hacia las carpetas globales de tu usuario:

| Destino global | Reglas | Skills | Configuración MCP (merge seguro) |
| :--- | :--- | :--- | :--- |
| **`antigravity`** | `~/.gemini/GEMINI.md` | `~/.gemini/config/skills/<nombre>/` | `~/.gemini/antigravity/mcp_config.json` |
| **`claude`** | `~/.claude/CLAUDE.md` | `~/.claude/skills/<nombre>/` | `~/.claude.json` |
| **`gemini`** | `~/.gemini/GEMINI.md` | `~/.gemini/skills/<nombre>/` | `~/.gemini/settings.json` |
| **`codex`** | `~/.codex/AGENTS.md` | `~/.codex/skills/<nombre>/` | `~/.codex/config.toml` |
| **`cursor`** | `~/.cursor/rules/<slug>.mdc` | `~/.cursor/skills/<nombre>/` | `~/.cursor/mcp.json` |
| **`opencode`** | `~/.config/opencode/AGENTS.md` | `~/.config/opencode/skills/<nombre>/` | `~/.config/opencode/opencode.json` |

> **Merge seguro en JSON:** en archivos globales compartidos (como `~/.claude.json`, `~/.gemini/settings.json` o `~/.config/opencode/opencode.json`), `dotai` **conserva intactos** tu cuenta, tema y preferencias personales, y solo fusiona la sección de MCP (`mcpServers`, o `mcp` en OpenCode). Si un archivo `.toml` (como `~/.codex/config.toml`) no fue creado por `dotai`, te avisa antes de tocarlo.

## Comandos de la CLI

| Comando | Descripción |
| :--- | :--- |
| `dotai ui [-g/--global] [--port <n>] [--no-open]` | Abre el panel visual local (`Safe Sync UI`) para auditar, medir MCPs, aprobar lockfile, migrar y sincronizar |
| `dotai lock [-g/--global] [--check]` | Genera o verifica los hashes SHA-256 de `.dotai/lock.json` (anti-*MCPoison*) |
| `dotai init [-g/--global] [--force]` | Crea un directorio `.dotai/` (o `~/.dotai/`) inicial |
| `dotai add <origen> [-g/--global] [--ref <ref>] [--as <nombre>] [--yes] [--force]` | Añade una regla o skill de GitHub a `.dotai/`, con vista previa, commit fijado y controles de seguridad |
| `dotai import [-g/--global] [--from <orígenes>] [--force]` | Importa reglas, skills y servidores MCP existentes (todos o filtrados por origen) |
| `dotai sync [-g/--global] [--target ...] [--dry-run] [--check] [--clean] [--on-conflict ...] [--allow-secrets] [--allow-unsafe] [--update-lock]` | Genera o actualiza los archivos de cada herramienta (bloquea secretos MCP, Unicode oculto y drift de lockfile) |
| `dotai diff [-g/--global] [--target ...] [--clean]` | Muestra un diff línea a línea de los cambios pendientes |
| `dotai status [-g/--global] [--target ...] [--clean]` | Comprueba qué archivos están `synced`, `outdated`, `missing`, `conflict` u `orphan` |
| `dotai audit [-g/--global] [--target ...] [--mcp-tokens] [--probe-timeout <ms>] [--fix] [--strict] [--json \| --github]` | Audita puntuación `0-100`, secretos, Unicode, lockfile, coste MCP (`tools/list`), rutas/scripts e higiene |
| `dotai watch [-g/--global] [--target ...] [--clean]` | Vigila `.dotai/` (o `~/.dotai/`) y resincroniza al guardar |

### GitHub Action

La Action oficial ([**dotai Sync & Audit** en el GitHub Marketplace](https://github.com/marketplace/actions/dotai-sync-audit)) ejecuta las dos comprobaciones en cualquier repositorio que use dotai, y marca cada problema de la auditoría sobre el archivo afectado en la pull request:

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

Falla si los archivos generados no están al día con `.dotai/` (`dotai sync --check --clean`) o si `dotai audit` encuentra errores (secretos escritos en claro, Unicode oculto, lockfile alterado), y escribe la puntuación en el resumen de la ejecución. Usa la versión de dotai de la etiqueta que pongas, y solo instala Node.js 22 si el Node del runner es anterior a 22.12. dotai se instala fuera de tu repositorio, así que el repositorio auditado no puede sustituirlo. Usa `v0.15.4` o posterior: las etiquetas anteriores no tienen esta protección.

| Entrada | Por defecto | Qué hace |
| :--- | :--- | :--- |
| `check-sync` | `true` | Falla si los archivos generados no están al día |
| `audit` | `true` | Ejecuta `dotai audit` (falla con errores) |
| `strict` | `false` | Hace que la auditoría falle también con avisos |
| `targets` | — | Destinos a comprobar, separados por comas; vacío usa `.dotai/config.json` |
| `working-directory` | `.` | Carpeta que contiene `.dotai/` |
| `version` | la de la etiqueta | Versión de dotai, p. ej. `0.15.5` o `latest` |

Fuera de GitHub Actions, haz las mismas comprobaciones con `npx @miguelass/dotai sync --check --clean` y `npx @miguelass/dotai audit`; `dotai audit --github` añade por sí solo las marcas y el resumen.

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

## Seguridad

¿Has encontrado una vulnerabilidad? Avisa en privado como se explica en [SECURITY.md](./SECURITY.md). Las contribuciones son bienvenidas: consulta [CONTRIBUTING.md](./CONTRIBUTING.md).

## Licencia

[MIT](./LICENSE)
