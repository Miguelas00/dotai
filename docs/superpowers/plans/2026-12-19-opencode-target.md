# Destino `opencode` — Plan de implementación

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Añadir OpenCode como décimo destino (reglas, skills y MCP; proyecto y global) y su importación.

**Architecture:** Nuevo `src/adapters/opencode.ts` que reutiliza `renderCombinedMarkdown('Agent Instructions')` (comparte `AGENTS.md` con Codex) y `generateSkillFiles`, más un renderizador MCP propio en `shared.ts`. Las tablas de rutas de `adapters/index.ts`, `sync.ts`, `detect.ts` e `import.ts` ganan la entrada `opencode`.

**Tech Stack:** TypeScript 7 estricto (ESM, `.js` en imports), Zod v4, Vitest, Node ≥ 22.12.

**Spec:** `docs/superpowers/specs/2026-12-19-opencode-target-design.md`

## Global Constraints

- Sin dependencias nuevas. Imports ESM con `.js`. LF.
- Nunca sobrescribir JSON del usuario que no se pueda fusionar con seguridad; solo se toca la clave `mcp`.
- Forma MCP V1: `type`, `command` (array), `environment`, `url`, `headers`, `enabled: true`.
- `${VAR}` ↔ `{env:VAR}` en las dos direcciones.
- Versión final `0.12.0`.

## Review Focus

1. `opencode.json` existente con otros ajustes (`model`, `theme`) → tras `sync` siguen intactos y solo cambia `mcp`. Test en Task 2.
2. `opencode.json` con comentarios (JSONC) → no se toca y se informa conflicto. Test en Task 2.
3. Existe `opencode.jsonc` y no `opencode.json` → no se crea `opencode.json`; conflicto. Test en Task 2.
4. `codex` y `opencode` activos → un solo `AGENTS.md` compartido, sin error de choque. Test en Task 1.
5. Import de una entrada `enabled: false` → no se importa como activa (se importa con `disabled: true`). Test en Task 3.

---

### Task 1: Adaptador y renderizador MCP

**Files:** Create `src/adapters/opencode.ts`; Modify `src/types.ts` (`SUPPORTED_TARGETS`, `GLOBAL_SUPPORTED_TARGETS`), `src/adapters/shared.ts` (`renderOpenCodeMcpJson`), `src/adapters/index.ts` (`ADAPTERS`, `SKILL_TARGET_DIRS`, `GLOBAL_SKILL_TARGET_DIRS`), `src/commands/sync.ts` (`PROJECT_TARGET_MCP_SPECS`, `GLOBAL_TARGET_MCP_SPECS`, `PROJECT_SINGLE_RULE_FILES`, `GLOBAL_SINGLE_RULE_FILES`); Test `tests/opencode.test.ts`.

**Interfaces:**
- Produces: `opencodeAdapter: TargetAdapter` (`name: 'opencode'`, `label: 'OpenCode'`); `renderOpenCodeMcpJson(mcp: McpConfig): string` → `{"mcp": {...}}` con salto final; `toOpenCodeEnvRefs(value: string): string` (`${VAR}` → `{env:VAR}`).
- Rutas: proyecto `AGENTS.md`, `.opencode/skills/<slug>/`, `opencode.json` (`mergeJsonKey: 'mcp'`); global `.config/opencode/AGENTS.md`, `.config/opencode/skills/`, `.config/opencode/opencode.json` (`mergeJsonKey: 'mcp'`).

- [ ] Tests que fallan: stdio `{command:'npx', args:['-y','srv'], env:{K:'${TOKEN}'}}` → `{type:'local', command:['npx','-y','srv'], environment:{K:'{env:TOKEN}'}, enabled:true}`; http `{url:'https://x/${P}', headers:{A:'Bearer ${T}'}}` → `{type:'remote', url:'https://x/{env:P}', headers:{A:'Bearer {env:T}'}, enabled:true}`; servidor `disabled` omitido; rutas de proyecto y global como arriba; `codex`+`opencode` → `AGENTS.md` con `sharedTargets: ['opencode']` y sin error; `parseTargetsOption('opencode', 'global')` válido.
- [ ] Implementar y `npx vitest run` + `npx tsc --noEmit` en verde (ajustar recuentos de «9 targets» en tests existentes a 10).
- [ ] Commit `feat(opencode): add OpenCode target`.

### Task 2: Seguridad al escribir `opencode.json`

**Files:** Modify `src/types.ts` (`GeneratedFile.conflictsWith?: string[]`), `src/adapters/opencode.ts` (marca `conflictsWith: ['opencode.jsonc']` o `.config/opencode/opencode.jsonc`), `src/commands/sync.ts` (si alguna ruta de `conflictsWith` existe → estado `conflict` con el flujo actual de conflictos); Test `tests/opencode.test.ts`.

- [ ] Tests que fallan (con `runSync` en directorio temporal): `opencode.json` con `{"model":"x","theme":"y"}` → tras sync conserva `model` y `theme` y añade `mcp`; `opencode.json` con un comentario `//` → sin cambios y `status: 'conflict'`; sólo `opencode.jsonc` → no se crea `opencode.json` y `status: 'conflict'`.
- [ ] Implementar, suite en verde, commit `feat(opencode): never overwrite JSONC or unmergeable opencode config`.

### Task 3: Importación y detección

**Files:** Modify `src/commands/import.ts` (fuentes MCP `opencode.json` / global `.config/opencode/opencode.json`, skills `.opencode/skills` / `.config/opencode/skills`, regla global `.config/opencode/AGENTS.md`), `src/core/detect.ts` (`TOOL_PATHS.opencode`, `GLOBAL_TOOL_PATHS.opencode`, conteo de `mcp` y `opencode.json` solo cuenta si tiene servidores); Test `tests/opencode.test.ts`.

**Interfaces:** `extractOpenCodeMcpServers(raw: string): Record<string, McpServerConfig>` — `local` → `{command: command[0], args: command.slice(1), env?}`, `remote` → `{url, headers?}`, `{env:VAR}` → `${VAR}`, `enabled: false` → `disabled: true`; entradas sin `type` o inválidas se ignoran.

- [ ] Tests que fallan: import de `opencode.json` con un local, un remoto y uno `enabled:false` → `.dotai/mcp.json` con los tres en forma canónica (el tercero `disabled: true`); import de `.opencode/skills/foo/SKILL.md`; `detectTools` marca `opencode` detectado con `opencode.json` que tiene `mcp`, y no detectado con `opencode.json` sin `mcp`.
- [ ] Implementar, suite en verde, commit `feat(opencode): import and detect OpenCode configs`.

### Task 4: Documentación, imágenes y versión

**Files:** `README.md`, `README.es.md` (tabla de destinos y global, «9 → 10»), `package.json` description/keywords, `assets/hero.svg` y `assets/demo-sync.svg` («9 AI tools» → 10; tarjeta OpenCode si cabe, si no solo el número), versión `0.12.0` (package.json, lock líneas 3 y 9, `src/cli.ts` ×2, `?v=` del README, insignia del hero).

- [ ] Actualizar, renderizar las SVG con `rsvg-convert` y revisarlas, `npm test`, `npm run build`, `node dist/cli.js sync --check --clean`, commit `docs: document OpenCode target and release v0.12.0`.

### Cierre

- [ ] Prueba manual con el CLI compilado en un directorio temporal (proyecto y `--global` con `HOME` temporal).
- [ ] Segunda opinión de Codex en solo lectura; contrastar.
