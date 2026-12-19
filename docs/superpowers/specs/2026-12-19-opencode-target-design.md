# Diseño: destino `opencode` (v0.12.0)

Fecha: 2026-12-19 · Estado: aprobado por Miguel en la conversación

## Por qué

Miguel quiere que dotai sirva a más gente; de las herramientas propuestas solo le parece relevante OpenCode. Es el primero de cuatro proyectos (OpenCode → autocompletado → GitHub Action → `dotai add`), cada uno con su diseño y su versión.

## Hechos verificados (docs V2 y V1, código de OpenCode v2.6.4)

- Reglas: `AGENTS.md` en el proyecto; global `~/.config/opencode/AGENTS.md`. Sin `AGENTS.md`, lee `CLAUDE.md`.
- Skills: `.opencode/skills/<name>/SKILL.md`; global `~/.config/opencode/skills/`. También lee `.claude/skills` y `.agents/skills`; duplicados por nombre → una sola entrada (mapa por id en `packages/core/src/skill.ts`).
- MCP: `opencode.json` (o `.jsonc`), clave `mcp`. Forma V1 (`mcp.<name>` con `type: local|remote`, `command` array, `environment`, `headers`, `enabled`) la aceptan V1 y V2 (V2 admite miembros V1 y V2 mezclados en `mcp`). Variables: `{env:VAR}`; `${VAR}` no se expande.

## Enfoques

- **Elegido:** adaptador `opencode` con MCP en forma V1 (funciona en las dos versiones).
- Descartado: forma V2 nativa (`mcp.servers`, `disabled`): rompe a quien siga en V1.
- Descartado: no generar skills porque OpenCode ya lee `.claude/skills`: depende de que `claude` esté activo y es menos explícito.

## Diseño

- Destino nuevo `opencode` (proyecto y `--global`), etiqueta «OpenCode».
- Reglas: `AGENTS.md` con el mismo render que Codex (`Agent Instructions`) para que el archivo se comparta sin choque; global `.config/opencode/AGENTS.md`.
- Skills: `.opencode/skills/<slug>/`; global `.config/opencode/skills/`.
- MCP: `opencode.json` (global `.config/opencode/opencode.json`), fusionando solo la clave `mcp` (`mergeJsonKey: 'mcp'`), así se conservan los demás ajustes. stdio → `{ type: 'local', command: [command, ...args], environment?, enabled: true }`; HTTP → `{ type: 'remote', url, headers?, enabled: true }`. `${VAR}` → `{env:VAR}` en `command`, `environment`, `url` y `headers`. Servidores desactivados: se omiten, como en el resto.
- Si `opencode.json` tiene comentarios (JSONC) o no es JSON válido: no se sobrescribe; se trata como conflicto (comportamiento actual de `tryMergeJsonKey`). Si existe `opencode.jsonc`, se trata igual: no se crea un `opencode.json` paralelo y se avisa.
- `import` / detección: leen `opencode.json` (`mcp`, traduciendo `{env:VAR}` → `${VAR}`, ignorando entradas con `enabled: false`), `.opencode/skills` y `AGENTS.md`.
- Documentación EN/ES (tabla de destinos, global), imágenes «9 → 10 herramientas», versión 0.12.0.

## Fuera de alcance

`instructions` de `opencode.json`, agentes y comandos de OpenCode, forma V2 nativa.
